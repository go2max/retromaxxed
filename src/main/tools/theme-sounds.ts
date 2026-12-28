import { randomUUID } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { basename } from 'node:path'
import { applyEdits, listChanges, undoChange } from '../../core/changes'
import type { LedgerItem } from '../../core/ledger'
import {
  checkWav,
  listThemeSounds,
  MAX_SOUND_BYTES,
  readSoundForPlay,
  sha256,
  silentWav,
  themesLocation,
  type SoundEntry
} from '../../core/theme-sounds'
import type { MainTool, ToolAction, ToolContext } from '../../core/tool-types'

/*
 * Menu sounds of the themes. The window sends sound numbers from the last list, preview ids and a file the person
 * chose. Card paths and computer paths stay in this process. A replacement is one edit that History can undo;
 * the original bytes are kept under .rk3326-studio before anything is written.
 */

/** The start of every History title this tool writes. Restore looks for it. */
const TITLE_START = 'Replace theme sound: '
const MAX_PENDING = 10

interface Listed {
  driveId: string
  sounds: SoundEntry[]
}

interface Pending {
  driveId: string
  theme: string
  path: string
  label: string
  next: Uint8Array
  expectSha: string
  name: string
}

const lastList = new Map<string, Listed>()
const pending = new Map<string, Pending>()

const list: ToolAction = async (context) => {
  const result = await listThemeSounds(context.drive)
  // Numbers run across every theme, so one number names one sound.
  let next = 0
  const themes = result.themes.map((t) => ({ ...t, sounds: t.sounds.map((s) => ({ ...s, id: next++ })) }))
  lastList.set(context.drive.id, { driveId: context.drive.id, sounds: themes.flatMap((t) => t.sounds) })
  for (const [id, p] of pending) if (p.driveId === context.drive.id) pending.delete(id)
  return { ...result, themes }
}

const play: ToolAction = async (context, args) => {
  const sound = soundOf(context, args)
  if (sound.status !== 'ok' || sound.path === null) return { ok: false, reason: sound.reason ?? "This sound can't be played." }
  const got = await readSoundForPlay(context.drive, sound.theme, sound.path)
  if ('reason' in got) return { ok: false, reason: got.reason }
  return { ok: true, dataUrl: `data:audio/wav;base64,${Buffer.from(got.bytes).toString('base64')}` }
}

/** The person picks a .wav. Its header is checked here; the window gets the name and the size only. */
const chooseFile: ToolAction = async (context, args) => {
  const sound = soundOf(context, args)
  if (sound.status !== 'ok' || sound.path === null) return { ok: false, reason: sound.reason ?? 'This sound is not on the card, so there is nothing to replace.' }
  const picked = await context.askOpen(['wav'], { many: false })
  if (picked.length === 0) return { ok: false, reason: 'cancelled' }
  const path = picked[0]!
  let data: Uint8Array
  try {
    const info = await stat(path)
    if (info.size > MAX_SOUND_BYTES) return { ok: false, reason: 'This file is too large for a menu sound. Choose a shorter one.' }
    data = await readFile(path)
  } catch {
    return { ok: false, reason: "The file couldn't be read. Nothing was changed." }
  }
  return prepare(context, sound, data, basename(path))
}

/** Silences one sound by replacing it with a short silent .wav. */
const silence: ToolAction = async (context, args) => {
  const sound = soundOf(context, args)
  if (sound.status !== 'ok' || sound.path === null) return { ok: false, reason: sound.reason ?? 'This sound is not on the card, so there is nothing to silence.' }
  return prepare(context, sound, silentWav(), 'silence')
}

async function prepare(context: ToolContext, sound: SoundEntry, next: Uint8Array, name: string) {
  const problem = checkWav(next)
  if (problem !== null) return { ok: false, reason: problem }
  const where = themesLocation(context.drive)
  if ('refused' in where) return { ok: false, reason: where.refused }
  // The current file must still be what the list showed: its hash is kept for the apply to check.
  let current: Uint8Array
  try {
    current = await readFile(`${where.root}/themes/${sound.theme}/${sound.path!}`)
  } catch {
    return { ok: false, reason: "The sound couldn't be read. Look at the list again." }
  }
  const planId = randomUUID()
  while (pending.size >= MAX_PENDING) pending.delete(pending.keys().next().value!)
  pending.set(planId, {
    driveId: context.drive.id,
    theme: sound.theme,
    path: sound.path!,
    label: sound.label,
    next,
    expectSha: sha256(current),
    name
  })
  return { ok: true, planId, theme: sound.theme, label: sound.label, name, bytes: next.byteLength, currentBytes: current.byteLength }
}

const replace: ToolAction = async (context, args) => {
  const planId = planIdOf(args)
  const stored = pending.get(planId)
  if (!stored || stored.driveId !== context.drive.id) throw new Error('Choose the file again first')
  pending.delete(planId)
  const where = themesLocation(context.drive)
  if ('refused' in where) return { status: 'failed', reason: 'other' }
  const title = `${TITLE_START}${stored.theme}/${stored.path}`
  const outcome = await context.change(() =>
    applyEdits(
      context.drive,
      { label: where.label, title, edits: [{ path: `themes/${stored.theme}/${stored.path}`, next: Buffer.from(stored.next), expectSha: stored.expectSha }] },
      (p) => context.progress(p.done, p.total)
    )
  )
  if (outcome.status === 'done' || outcome.status === 'interrupted') {
    const items: LedgerItem[] = [{ name: stored.label, to: `themes/${stored.theme}/${stored.path}` }]
    await context.record({
      action: 'replace-sound',
      title,
      items,
      result: outcome.status === 'done' ? 'done' : 'partly',
      undo: 'use Restore theme sounds, or open History and press Undo on this change'
    })
  }
  lastList.delete(context.drive.id)
  return outcome
}

/** Puts back every sound this tool replaced, newest first. Anything that can't be put back is named. */
const restore: ToolAction = async (context) => {
  const changes = (await listChanges(context.drive)).filter((c) => c.state === 'done' && c.title.startsWith(TITLE_START))
  const left: string[] = []
  let undone = 0
  for (const change of changes) {
    const outcome = await context.change(() => undoChange(context.drive, change.id))
    if (outcome.status === 'done') undone++
    else left.push(change.title.slice(TITLE_START.length))
  }
  lastList.delete(context.drive.id)
  return { undone, left, nothing: changes.length === 0 }
}

export const tool: MainTool = {
  id: 'theme-sounds',
  actions: { list, play, chooseFile, silence, replace, restore }
}

function planIdOf(args: unknown): string {
  const id = (args as { planId?: unknown } | null)?.planId
  if (typeof id !== 'string' || id.length === 0 || id.length > 64) throw new Error('Bad choice')
  return id
}

/** One sound from the last list, by number. Anything else is refused. */
function soundOf(context: ToolContext, args: unknown): SoundEntry {
  const listed = lastList.get(context.drive.id)
  if (!listed) throw new Error('Look at the list first')
  const id = (args as { id?: unknown } | null)?.id
  if (typeof id !== 'number' || !Number.isInteger(id)) throw new Error('Bad choice')
  const sound = listed.sounds.find((s) => s.id === id)
  if (!sound) throw new Error('Bad choice')
  return sound
}

