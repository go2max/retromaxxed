import { app, ipcMain } from 'electron'
import {
  applySnapshot,
  cleanName,
  cleanNote,
  forgetCard,
  identify,
  kindLabel,
  loadCards,
  mayBeRemembered,
  newRecord,
  saveCard,
  saveClashes,
  searchGames,
  setMergedAside,
  takeSnapshot,
  type RememberedCard
} from '../../core/my-cards'
import { checkDrive } from '../../core/safety'
import { ToolBusyError, type MainTool, type ToolContext } from '../../core/tool-types'
import type { Drive } from '../../core/types'

/*
 * My cards (issue #139). Card actions run through the Tools channel, so the card is looked up and checked first.
 * The start screen also needs actions with no card in the reader (list, search, rename, merge, forget). Those go
 * through 'my-cards:run'. Neither kind ever takes a path from the window: records are found by their id only.
 */

export const DIR = (): string => `${app.getPath('userData')}/my-cards`
const ID = /^[0-9a-f]{16}$/
/** Drive ids the window has been shown, with the record each one matched on its last read. Memory only. */
const pluggedBy = new Map<string, string>()

type Refusal = { ok: false; reason: string; text: string }
const refuse = (text: string, reason = 'refused'): Refusal => ({ ok: false, reason, text })

function idArg(value: unknown): string | null {
  return typeof value === 'string' && ID.test(value) ? value : null
}

function ok<T>(value: T): { ok: true; value: T } {
  return { ok: true, value }
}

function summary(card: RememberedCard, plugged: boolean) {
  const s = card.snapshot
  return {
    id: card.id,
    name: card.name,
    note: card.note,
    kind: kindLabel(s.kind),
    consoles: s.consoles.map((c) => c.folder),
    kindCode: s.kind,
    games: s.games.length,
    saves: s.saves.length,
    sizeBytes: s.sizeBytes,
    lastSeen: card.lastSeen,
    rememberedAt: card.rememberedAt,
    lastUpdate: card.lastUpdate,
    problems: s.problems,
    plugged
  }
}

/** Reads the card, then decides. No write happens here. */
async function readCard(drive: Drive) {
  const refusal = checkDrive(drive)
  if (!refusal.ok) return { refused: refuse(refusal.reason, 'refused') as Refusal }
  const snap = await takeSnapshot(drive)
  const dir = DIR()
  const loaded = await loadCards(dir)
  return { snap, dir, identity: identify(loaded.cards, snap) }
}

export async function remember(context: ToolContext, args: unknown) {
  const a = (args ?? {}) as Record<string, unknown>
  const name = cleanName(a.name)
  const note = cleanNote(a.note ?? null)
  if (!name) return refuse('Give the card a name of up to 60 letters or numbers.', 'refused')
  if (a.note != null && note === null && String(a.note).trim() !== '') return refuse('That note is too long, or has odd characters.', 'refused')
  const read = await readCard(context.drive)
  if ('refused' in read) return read.refused
  const { snap, dir, identity } = read
  if (!snap.complete) return refuse(`The card couldn't be read in full, so nothing was remembered. ${snap.problems[0] ?? ''} Plug it in again and try.`, 'incomplete')
  if (identity.kind === 'same') {
    pluggedBy.set(context.drive.id, identity.card.id)
    return ok({ status: 'already', name: identity.card.name })
  }
  if (identity.kind === 'ask') return ok({ status: 'ask', reason: identity.reason, candidates: identity.candidates.map((c) => summary(c, false)) })
  const card = newRecord(snap, name, note, new Date())
  await saveCard(dir, card)
  pluggedBy.set(context.drive.id, card.id)
  return ok({ status: 'remembered', card: summary(card, true) })
}

/** The background step on each plug-in. Reads only. Waits (returns busy) while a change or tool is running. */
async function refresh(context: ToolContext) {
  // Taking the busy flag just to check it: the read below does not hold it, so a long read never blocks the app.
  await context.change(async () => undefined)
  // A card nobody asked to remember is not read at all: a long read could get in the way of ejecting or writing it.
  if (!mayBeRemembered((await loadCards(DIR())).cards, context.drive)) {
    pluggedBy.delete(context.drive.id)
    return ok({ status: 'not-remembered' })
  }
  const read = await readCard(context.drive)
  if ('refused' in read) return ok({ status: 'not-remembered' })
  const { snap, dir, identity } = read
  if (identity.kind === 'new') {
    pluggedBy.delete(context.drive.id)
    return ok({ status: 'not-remembered' })
  }
  if (identity.kind === 'ask') {
    pluggedBy.delete(context.drive.id)
    return ok({ status: 'ask', reason: identity.reason, candidates: identity.candidates.map((c) => summary(c, false)) })
  }
  const now = new Date()
  const next = applySnapshot(identity.card, snap, now)
  await saveCard(dir, next)
  pluggedBy.set(context.drive.id, next.id)
  return ok({ status: snap.complete ? 'updated' : 'unfinished', card: summary(next, true), problems: snap.problems })
}

/** The person's answer to an "ask". "same": this card is that record. "different": remember this card as a new one. */
async function resolve(context: ToolContext, args: unknown) {
  const a = (args ?? {}) as Record<string, unknown>
  const read = await readCard(context.drive)
  if ('refused' in read) return read.refused
  const { snap, dir } = read
  if (!snap.complete) return refuse("The card couldn't be read in full. Plug it in again and try.", 'incomplete')
  const now = new Date()
  if (a.answer === 'same') {
    const id = idArg(a.recordId)
    const loaded = await loadCards(dir)
    const card = loaded.cards.find((c) => c.id === id)
    if (!card) return refuse('That card is no longer remembered.', 'refused')
    const next = applySnapshot(card, snap, now)
    await saveCard(dir, next)
    pluggedBy.set(context.drive.id, next.id)
    return ok({ status: 'updated', card: summary(next, true), problems: [] as string[] })
  }
  if (a.answer === 'different') {
    const name = cleanName(a.name)
    if (!name) return refuse('Give the new card a name of up to 60 letters or numbers.', 'refused')
    const card = newRecord(snap, name, null, now)
    await saveCard(dir, card)
    pluggedBy.set(context.drive.id, card.id)
    return ok({ status: 'remembered', card: summary(card, true) })
  }
  return refuse('Choose "same card" or "different card".', 'refused')
}

// ----- actions with no card in the reader -----

/** Records matched on a card that the window says is in the reader now. */
function pluggedSet(pluggedIds: unknown): Set<string> {
  const ids = Array.isArray(pluggedIds) ? pluggedIds.filter((x): x is string => typeof x === 'string').slice(0, 32) : []
  return new Set(ids.map((id) => pluggedBy.get(id)).filter((x): x is string => typeof x === 'string'))
}

async function list(pluggedIds: unknown) {
  const plugged = pluggedSet(pluggedIds)
  const loaded = await loadCards(DIR())
  // The name of each card in the reader that is remembered (matched on its last read). Only the window's own drive ids.
  const byRecord = new Map(loaded.cards.map((c) => [c.id, c]))
  const pluggedNames = (Array.isArray(pluggedIds) ? pluggedIds.filter((x): x is string => typeof x === 'string').slice(0, 32) : []).flatMap((driveId) => {
    const card = byRecord.get(pluggedBy.get(driveId) ?? '')
    return card ? [{ driveId, name: card.name, since: card.rememberedAt.slice(0, 10) }] : []
  })
  return ok({
    plugged: pluggedNames,
    cards: loaded.cards.map((c) => summary(c, plugged.has(c.id))).sort((a, b) => a.name.localeCompare(b.name)),
    clashes: saveClashes(loaded.cards).map((c) => ({
      console: c.console,
      save: c.save,
      a: { ...c.a, modifiedAt: new Date(c.a.modifiedMs).toISOString() },
      b: { ...c.b, modifiedAt: new Date(c.b.modifiedMs).toISOString() }
    })),
    setAside: loaded.setAside,
    unreadable: loaded.unreadable
  })
}

async function search(args: unknown) {
  const a = (args ?? {}) as { query?: unknown; pluggedIds?: unknown }
  const query = typeof a.query === 'string' ? a.query : ''
  if (query.length > 200) return refuse('Search for fewer letters.', 'refused')
  const loaded = await loadCards(DIR())
  const { hits, total } = searchGames(loaded.cards, query)
  const pluggedNow = pluggedSet(a.pluggedIds)
  return ok({
    total,
    hits: hits.map((h) => {
      const card = loaded.cards.find((c) => c.id === h.cardId)
      return { ...h, plugged: pluggedNow.has(h.cardId), lastSeen: card?.lastSeen ?? null, lastUpdate: card?.lastUpdate ?? 'complete' }
    })
  })
}

export async function rename(args: unknown) {
  const a = (args ?? {}) as Record<string, unknown>
  const id = idArg(a.recordId)
  const name = cleanName(a.name)
  if (!id || !name) return refuse('Choose a card and give it a name of up to 60 letters or numbers.', 'refused')
  const dir = DIR()
  const card = (await loadCards(dir)).cards.find((c) => c.id === id)
  if (!card) return refuse('That card is no longer remembered.', 'refused')
  await saveCard(dir, { ...card, name })
  return ok({ id, name })
}

async function merge(args: unknown) {
  const a = (args ?? {}) as Record<string, unknown>
  const from = idArg(a.fromId)
  const into = idArg(a.intoId)
  if (!from || !into || from === into) return refuse('Choose two different cards.', 'refused')
  const dir = DIR()
  const loaded = await loadCards(dir)
  const f = loaded.cards.find((c) => c.id === from)
  const t = loaded.cards.find((c) => c.id === into)
  if (!f || !t) return refuse('One of those cards is no longer remembered.', 'refused')
  // The newer read wins. The name, and the earliest "remembered" date, are kept from the target.
  const newer = (f.lastSeen ?? '') > (t.lastSeen ?? '') ? f : t
  const merged: RememberedCard = {
    ...t,
    rememberedAt: [t.rememberedAt, f.rememberedAt].sort()[0]!,
    lastSeen: newer.lastSeen,
    lastUpdate: newer.lastUpdate,
    snapshot: newer.snapshot
  }
  await saveCard(dir, merged)
  await setMergedAside(dir, from)
  for (const [driveId, recordId] of pluggedBy) if (recordId === from) pluggedBy.set(driveId, into)
  return ok({ id: into, name: merged.name })
}

async function forget(args: unknown) {
  const id = idArg((args as { recordId?: unknown } | null)?.recordId)
  if (!id) return refuse('Choose a card to forget.', 'refused')
  await forgetCard(DIR(), id)
  for (const [driveId, recordId] of [...pluggedBy]) if (recordId === id) pluggedBy.delete(driveId)
  return ok({ id })
}

export const tool: MainTool = {
  id: 'my-cards',
  actions: {
    remember: (context, args) => remember(context, args),
    refresh: (context) => refresh(context),
    resolve: (context, args) => resolve(context, args)
  }
}

const NO_CARD_ACTIONS: Record<string, (args: unknown) => Promise<unknown>> = {
  list: (args) => list((args as { pluggedIds?: unknown } | null)?.pluggedIds),
  search: (args) => search(args),
  rename: (args) => rename(args),
  merge: (args) => merge(args),
  forget: (args) => forget(args)
}

ipcMain.handle('my-cards:run', async (_event, action: unknown, args: unknown) => {
  const run = typeof action === 'string' && Object.hasOwn(NO_CARD_ACTIONS, action) ? NO_CARD_ACTIONS[action] : undefined
  if (!run) throw new Error('Unknown action')
  try {
    // Same shape as tools:run: { ok, value }. The value is the action's own answer, which may say ok: false.
    return { ok: true, value: await run(args) }
  } catch (error) {
    if (error instanceof ToolBusyError) return { ok: false, reason: 'busy' }
    return { ok: false, reason: 'failed' }
  }
})
