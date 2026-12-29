import { createHash, randomBytes } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, rm } from 'node:fs/promises'
import { join, posix } from 'node:path'
import { applyEdits, applyPlan, applyStreamedFiles, newChangeGroup, planFiles, undoChange, type TextEdit } from '../../core/changes'
import { repointPaths } from '../../core/gamelist-edit'
import { GAMELIST, hideInList, playlistPath, readGameList, scanDiscSets, type DiscSet, type GameListRead } from '../../core/disc-playlists'
import { convertDisc, freeBytes, gamelistRel, makeWorkFolder, recheckDisc, scanShrink, type ShrinkDisc, type ShrinkGame } from '../../core/disc-shrink'
import { gamesPartitions } from '../../core/scan'
import type { MainTool, ToolContext } from '../../core/tool-types'
import type { ApplyOutcome, Drive, UndoOutcome } from '../../core/types'

/** The sets from the last scan, by the id the window was given. Ids mean nothing outside this process. */
/** The last preview per card. Each card keeps its own, so a second card's preview doesn't replace the first. */
const remembered = new Map<string, { driveId: string; sets: Map<string, DiscSet> }>()
const MAX_CHOICES = 500

/** What the window is sent: names and states only, never a computer path. */
function view(set: DiscSet, id: string) {
  return {
    id,
    state: set.state,
    consoleName: set.consoleName,
    title: set.title,
    playlist: set.playlist,
    discs: set.discs,
    note: set.note,
    saves: set.saves,
    hideNote: set.hideNote
  }
}

function chosenIds(args: unknown): { ids: string[]; hide: boolean } {
  if (typeof args !== 'object' || args === null) throw new Error('Bad request')
  const { ids: rawIds, hide: rawHide } = args as { ids?: unknown; hide?: unknown }
  if (!Array.isArray(rawIds) || rawIds.length > MAX_CHOICES) throw new Error('Bad request')
  if (rawHide !== undefined && typeof rawHide !== 'boolean') throw new Error('Bad request')
  for (const id of rawIds) if (typeof id !== 'string' || !/^s\d{1,5}$/.test(id)) throw new Error('Bad request')
  return { ids: [...new Set(rawIds as string[])], hide: rawHide === true }
}

/** Free space on a path. The real check by default; tests replace it to simulate a full computer or card. */
let freeSpaceOf: (path: string) => Promise<number> = freeBytes
export function setFreeSpaceForTests(fn: ((path: string) => Promise<number>) | null): void {
  freeSpaceOf = fn ?? freeBytes
}

/** The shrink games from the last shrink scan, by the id the window was given. */
const shrinkRemembered = new Map<string, { driveId: string; games: Map<string, ShrinkGame> }>()
const MAX_SHRINK_CHOICES = 200

/** What the window is sent for a shrink game: names, sizes and states. Never a computer path. */
function shrinkView(game: ShrinkGame, id: string) {
  const saved = game.estimateBytes === null || game.bytes === 0 ? null : Math.round((1 - game.estimateBytes / game.bytes) * 100)
  const canShrink = game.ok && (game.kind === 'single' || game.playlist === null || game.joinOk)
  return {
    id,
    kind: game.kind,
    title: game.title,
    consoleName: game.consoleName,
    discs: game.discs.map((d) => d.name),
    chdNames: game.discs.map((d) => d.chdName),
    bytes: game.bytes,
    estimateBytes: game.estimateBytes,
    aboutPercent: saved,
    ok: game.ok,
    reason: game.reason,
    notes: [...game.notes, ...(game.gamelist.status === 'missing' ? ['There is no gamelist.xml here, so there are no menu entries to change.'] : [])],
    canShrink,
    shrinkNote: canShrink ? '' : game.kind === 'set' && game.playlist !== null && !game.joinOk ? `${game.playlist} is already here, so these discs are not shrunk here.` : game.reason,
    canJoin: game.kind === 'set' && game.joinOk && game.ok,
    joinNote: game.joinNote,
    playlist: game.playlist
  }
}

function shrinkChoices(args: unknown): { id: string; choice: 'shrink' | 'both' }[] {
  if (typeof args !== 'object' || args === null) throw new Error('Bad request')
  const raw = (args as { choices?: unknown }).choices
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_SHRINK_CHOICES) throw new Error('Bad request')
  const seen = new Set<string>()
  return raw.map((item) => {
    if (typeof item !== 'object' || item === null) throw new Error('Bad request')
    const { id, choice } = item as { id?: unknown; choice?: unknown }
    if (typeof id !== 'string' || !/^k\d{1,5}$/.test(id)) throw new Error('Bad request')
    if (choice !== 'shrink' && choice !== 'both') throw new Error('Bad request')
    if (seen.has(id)) throw new Error('Bad request')
    seen.add(id)
    return { id, choice }
  })
}

export const tool: MainTool = {
  id: 'disc-playlists',
  actions: {
    /** Lists the discs that can be shrunk, with about how much smaller each would be. Changes nothing. */
    async scanShrink(context: ToolContext) {
      const found = await scanShrink(context.drive)
      const games = new Map<string, ShrinkGame>()
      const views = found.games.map((game, index) => {
        const id = `k${index + 1}`
        games.set(id, game)
        return shrinkView(game, id)
      })
      shrinkRemembered.set(context.drive.id, { driveId: context.drive.id, games })
      return { games: views, notes: found.notes }
    },

    /**
     * Converts the chosen games to .chd and makes the card match, one game at a time. Each game is three History
     * entries, in this order: the .chd copies, then the menu and playlist, then the old discs set aside. A failure
     * or a cancel undoes the entries already made, so the card is left as it was.
     */
    async shrink(context: ToolContext, args: unknown) {
      const choices = shrinkChoices(args)
      const kept = shrinkRemembered.get(context.drive.id)
      if (!kept || kept.driveId !== context.drive.id) throw new Error('No preview')
      const results: { id: string; title: string; result: 'done' | 'refused' | 'cancelled'; reason: string }[] = []
      for (const { id, choice } of choices) {
        const game = kept.games.get(id)
        if (!game) throw new Error('Unknown choice')
        if (context.signal.aborted) {
          results.push({ id, title: game.title, result: 'cancelled', reason: 'Cancelled before it started. The card was not changed.' })
          continue
        }
        const outcome = await shrinkOneGame(context, game, choice)
        results.push({ id, title: game.title, ...outcome })
      }
      shrinkRemembered.delete(context.drive.id)
      const free = await freeBytes(context.drive.partitions.find((p) => p.mountPath)?.mountPath ?? '/').catch(() => null)
      return { results, freeBytes: free }
    },


    /** Looks at the card and lists every disc set. Changes nothing. */
    async scan(context: ToolContext) {
      const found = await scanDiscSets(context.drive)
      const sets = new Map<string, DiscSet>()
      const views = found.sets.map((set, index) => {
        const id = `s${index + 1}`
        sets.set(id, set)
        return view(set, id)
      })
      remembered.set(context.drive.id, { driveId: context.drive.id, sets })
      return { sets: views, notes: found.notes }
    },

    /**
     * Writes the playlists the person picked from the last scan, after checking the card still matches the preview.
     * With hide set, the same change also hides the single-disc entries in gamelist.xml, so one Undo reverses both.
     */
    async apply(context: ToolContext, args: unknown) {
      const { ids, hide } = chosenIds(args)
      const kept = remembered.get(context.drive.id)
      if (!kept || kept.driveId !== context.drive.id) throw new Error('No preview')
      const picked = ids.map((id) => {
        const set = kept.sets.get(id)
        if (!set) throw new Error('Unknown choice')
        return set
      })
      const runs = picked.filter((set) => set.state === 'ready' && set.content !== null)
      if (runs.length === 0) return { made: [], skipped: [] as string[], hidden: [] as string[], hideNotes: [] as string[], result: 'none' as const }

      return context.change(() => writePlaylists(context, runs, hide))
    }
  }
}

/** The partition a change label means, the same way applyEdits finds it. */
function partitionFor(drive: Drive, label: string | null) {
  const partitions = gamesPartitions(drive)
  return partitions.length === 1 && label === null ? partitions[0] : partitions.find((p) => p.label === label)
}

/** Re-scans, keeps only the sets that still match the preview, and writes them in one change per games partition. */
async function writePlaylists(context: ToolContext, runs: DiscSet[], hide: boolean) {
  const fresh = await scanDiscSets(context.drive)
  const now = new Map(fresh.sets.filter((s) => s.state === 'ready').map((s) => [`${s.partition}|${playlistPath(s)}`, s]))
  const skipped: string[] = []
  const byPartition = new Map<string | null, DiscSet[]>()
  for (const set of runs) {
    const key = `${set.partition}|${playlistPath(set)}`
    const match = now.get(key)
    if (!match || match.content !== set.content) {
      skipped.push(`${set.playlist}: the card changed after the preview. Not made.`)
      continue
    }
    byPartition.set(set.partition, [...(byPartition.get(set.partition) ?? []), match])
  }

  const made: DiscSet[] = []
  const hidden: string[] = []
  const hideNotes: string[] = []
  let partly = false
  for (const [label, sets] of byPartition) {
    const partition = partitionFor(context.drive, label)
    const edits: TextEdit[] = sets.map((set) => ({ path: playlistPath(set), next: Buffer.from(set.content!, 'utf8'), expectSha: null }))
    const hideResult = hide && partition?.mountPath ? await hideEntries(partition.mountPath, sets) : { edits: [], hidden: [], notes: [] }
    edits.push(...hideResult.edits)

    const outcome: ApplyOutcome = await applyEdits(context.drive, {
      label,
      title: `Made ${sets.length} disc ${sets.length === 1 ? 'playlist' : 'playlists'}`,
      edits
    })
    if (outcome.status === 'done') {
      made.push(...sets)
      hidden.push(...hideResult.hidden)
      hideNotes.push(...hideResult.notes)
    } else {
      if (outcome.status === 'interrupted') partly = true
      skipped.push(...sets.map((set) => `${set.playlist}: couldn't be written. Nothing was changed for it.`))
    }
  }

  if (made.length > 0) {
    const hiddenText = hidden.length > 0 ? ` and hid ${hidden.length} single-disc ${hidden.length === 1 ? 'entry' : 'entries'} in the menu` : ''
    await context.record({
      action: 'repair',
      title: `Made ${made.length} disc ${made.length === 1 ? 'playlist' : 'playlists'} for multi-disc games${hiddenText}`,
      items: made.map((set) => ({ name: set.playlist, console: set.consoleName })),
      reason: 'Games on several discs were joined into one playlist each, so they show as one game.',
      result: partly || skipped.length > 0 ? 'partly' : 'done',
      undo: 'In History, undo this change. The disc files are never moved or changed.'
    })
    remembered.delete(context.drive.id)
  }
  return {
    made: made.map((set) => set.playlist),
    skipped,
    hidden,
    hideNotes,
    result: partly ? ('partly' as const) : made.length > 0 ? ('done' as const) : ('none' as const),
    notes: fresh.notes
  }
}

/**
 * Builds the gamelist.xml edits that hide the single-disc entries of these sets, read fresh from the card. A
 * game list that can't be read is reported, never guessed at. Returns the edits and the names hidden.
 */
async function hideEntries(mountPath: string, sets: DiscSet[]): Promise<{ edits: TextEdit[]; hidden: string[]; notes: string[] }> {
  const edits: TextEdit[] = []
  const hidden: string[] = []
  const notes: string[] = []
  const lists = new Map<string, { read: GameListRead; text: string; changed: boolean }>()
  for (const set of sets) {
    const folderPath = posix.join(set.folder, GAMELIST)
    if (!lists.has(folderPath)) {
      const read = await readGameList(join(mountPath, set.folder, GAMELIST))
      lists.set(folderPath, { read, text: read.status === 'ok' ? read.text : '', changed: false })
    }
    const entry = lists.get(folderPath)!
    if (entry.read.status !== 'ok') {
      const why = entry.read.status === 'missing' ? 'There is no gamelist.xml here' : "gamelist.xml couldn't be read"
      notes.push(`${set.playlist}: ${why}, so the discs will still show in the menu. Not changed.`)
      continue
    }
    const paths = set.discs.map((name) => (set.dir ? `${set.dir}/${name}` : name))
    const result = hideInList(entry.text, paths)
    if (result.text !== entry.text) entry.changed = true
    entry.text = result.text
    for (const path of result.hidden) hidden.push(path.split('/').pop()!)
    for (const path of result.failed) notes.push(`${path.split('/').pop()}: couldn't be hidden in gamelist.xml. It will still show in the menu.`)
  }
  for (const [path, entry] of lists) {
    if (!entry.changed || entry.read.status !== 'ok') continue
    edits.push({ path, next: Buffer.from(entry.text, 'utf8'), expectSha: sha256(entry.read.raw) })
  }
  return { edits, hidden, notes }
}

function sha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex')
}

/** The card path of a disc's .chd: the disc's own folder, with the new name. */
function chdRelOf(disc: { rel: string; chdName: string }): string {
  return posix.join(posix.dirname(disc.rel), disc.chdName)
}

/** Path of a disc inside its console folder, with "/" (the form the game list uses). */
function inConsole(folderName: string, rel: string): string {
  return rel.startsWith(folderName + '/') ? rel.slice(folderName.length + 1) : rel
}

type Outcome = { result: 'done' | 'refused' | 'cancelled'; reason: string }

/**
 * One game, start to finish. Reads and converts first (nothing on the card changes); then three entries in order.
 * Each entry is one History record. If a later entry fails, the earlier ones are undone, newest first.
 */
async function shrinkOneGame(context: ToolContext, previewed: ShrinkGame, choice: 'shrink' | 'both'): Promise<Outcome> {
  const drive = context.drive
  const partitions = gamesPartitions(drive)
  if (partitions.length !== 1 || !partitions[0]!.mountPath) return { result: 'refused', reason: 'Shrinking works on a card with one games partition. Not changed.' }
  const root = partitions[0]!.mountPath!
  // The preview is the plan. Each disc's files are checked again just before it is converted (convertDisc), and the
  // menu file is read again below. Here: the game must still be shrinkable, and the names must still be free.
  // Games the list did not measure are checked in full here, before anything is converted.
  const checked: ShrinkDisc[] = []
  for (const disc of previewed.discs) {
    const next = disc.estimateBytes === null && disc.ok ? await recheckDisc(root, disc) : disc
    if (!next.ok) return { result: 'refused', reason: `${next.name}: ${next.reason}` }
    checked.push(next)
  }
  const game: ShrinkGame = { ...previewed, discs: checked, estimateBytes: checked.every((d) => d.estimateBytes !== null) ? checked.reduce((n, d) => n + (d.estimateBytes ?? 0), 0) : null }
  if (!game.ok) return { result: 'refused', reason: game.reason || 'Not converted.' }
  if (choice === 'both' && (!game.joinOk || game.kind !== 'set' || game.playlistRel === null)) {
    return { result: 'refused', reason: "These discs can't be joined here. Not changed." }
  }
  if (choice === 'shrink' && game.kind === 'set' && game.playlist !== null && !game.joinOk) {
    return { result: 'refused', reason: `${game.playlist} is already here, so these discs are not shrunk here. Not changed.` }
  }
  if (choice === 'both' && game.playlistRel !== null && (await lstatExists(join(root, ...game.playlistRel.split('/'))))) {
    return { result: 'refused', reason: `${game.playlist} is already here. Not changed.` }
  }
  for (const disc of game.discs) {
    if (await lstatExists(join(root, ...chdRelOf(disc).split('/')))) {
      return { result: 'refused', reason: `A .chd named ${disc.chdName} is already here. Not converted.` }
    }
  }

  const folderRel = game.folderName
  const gamelist = await readGameList(join(root, folderRel, GAMELIST))
  if (gamelist.status === 'unreadable') return { result: 'refused', reason: `${folderRel}/gamelist.xml couldn't be read. Not changed.` }

  const need = (game.estimateBytes ?? game.bytes) * 1.25 + 64 * 1024 * 1024
  const tag = `${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`
  const work = await makeWorkFolder(context.vault, tag)
  const done: string[] = []
  const title = game.title
  // A join is three records made by one job: they show as one History entry with one Undo. A shrink alone is not grouped.
  const group = choice === 'both' ? newChangeGroup(`Joined and shrunk ${title}`, 3) : null
  try {
    if ((await freeSpaceOf(work)) < need) return { result: 'refused', reason: 'There is not enough room on this computer for the copies. Not changed.' }
    const totalFrames = game.discs.reduce((n, d) => n + (d.plan?.logicalFrames ?? 0), 0)
    let frameBase = 0
    const locals: { disc: (typeof game.discs)[number]; local: string; bytes: number; crc: number }[] = []
    for (const disc of game.discs) {
      const local = join(work, disc.chdName)
      const base = frameBase
      const res = await convertDisc(root, disc, local, {
        signal: context.signal,
        onProgress: (done2, total) => context.progress(base + done2, totalFrames || total)
      })
      if (!res.ok) {
        if (context.signal.aborted) return { result: 'cancelled', reason: 'Cancelled. The card was not changed.' }
        return { result: 'refused', reason: `${disc.name}: ${res.reason}` }
      }
      frameBase += disc.plan?.logicalFrames ?? 0
      locals.push({ disc, local, bytes: res.bytes, crc: res.crc32 })
    }
    const sum = locals.reduce((n, l) => n + l.bytes, 0)
    if ((await freeSpaceOf(root)) < sum + 2 * 1024 * 1024) return { result: 'refused', reason: 'There is not enough room on the card for the copies. Not changed.' }
    if (context.signal.aborted) return { result: 'cancelled', reason: 'Cancelled. The card was not changed.' }

    // 1: the .chd copies. The engine writes each through a temporary name, reads it back and checks size, CRC and SHA-256.
    const files = locals.map((l) => ({
      path: chdRelOf(l.disc),
      bytes: l.bytes,
      crc32: l.crc,
      open: async () => createReadStream(l.local)
    }))
    const a = await context.change(() =>
      applyStreamedFiles(drive, files, `Shrink ${title}: add the .chd copies`, () => {}, context.signal, [], group?.tag(0))
    )
    if (a.status !== 'done') return refuseAfter(drive, done, 'The copies could not be added to the card.')
    done.push(a.changeId)

    // 2: the menu entries and, for a join, the playlist. One change, so one Undo.
    const edits: TextEdit[] = []
    if (gamelist.status === 'ok') {
      const changes = new Map<string, string>()
      for (const d of game.discs) changes.set(inConsole(folderRel, d.rel), inConsole(folderRel, chdRelOf(d)))
      const repointed = repointPaths(gamelist.text, changes)
      if (repointed === null) return refuseAfter(drive, done, 'The menu entries could not be changed safely. Nothing else was changed.')
      let text = repointed.text
      if (choice === 'both') text = hideInList(text, [...changes.values()]).text
      if (text !== gamelist.text) edits.push({ path: gamelistRel(folderRel), next: Buffer.from(text, 'utf8'), expectSha: sha256(gamelist.raw) })
    }
    if (choice === 'both' && game.playlistRel) {
      const names = game.discs.map((d) => d.chdName)
      edits.push({ path: game.playlistRel, next: Buffer.from(names.join('\n') + '\n', 'utf8'), expectSha: null })
    }
    if (edits.length > 0) {
      const b = await context.change(() =>
        applyEdits(drive, { label: null, title: `Shrink ${title}: menu and playlist`, edits, group: group?.tag(1) })
      )
      if (b.status !== 'done') return refuseAfter(drive, done, 'The menu or playlist could not be changed. The copies were taken back.')
      done.push(b.changeId)
    }

    // 3: the old discs are set aside (never deleted). Saves and the game list stay where they are.
    if (context.signal.aborted) return refuseAfter(drive, done, 'Cancelled. The card was put back as it was.', 'cancelled')
    const oldFiles = game.discs.flatMap((d) => d.guards.map((g) => g.rel))
    const plan = await planFiles(drive, oldFiles, `Set aside the old discs of ${title}`)
    if (plan.steps.length !== oldFiles.length) return refuseAfter(drive, done, `The old discs could not all be set aside: ${plan.skipped.join(' ')}`)
    const c = await context.change(() => applyPlan(drive, plan, undefined, group?.tag(2)))
    if (c.status !== 'done') return refuseAfter(drive, done, 'The old discs could not be set aside. The card was put back as it was.')
    done.push(c.changeId)

    await context.record({
      action: 'repair',
      title: choice === 'both' ? `Joined and shrunk ${title}` : `Shrank ${title} to .chd`,
      items: game.discs.map((d) => ({ name: d.chdName, console: game.consoleName })),
      reason: 'The disc images were converted to a smaller format the handheld plays. The old discs were set aside, not deleted.',
      result: 'done',
      undo: 'In History, undo this game with its one Undo. The old discs come back.'
    })
    return { result: 'done', reason: `Made ${game.discs.length} .chd ${game.discs.length === 1 ? 'copy' : 'copies'}. The old discs are set aside.` }
  } catch {
    return refuseAfter(drive, done, "The game couldn't be shrunk. The card was put back as it was.")
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => {})
  }
}

/** Puts back every entry made so far (newest first), then says why. */
async function refuseAfter(drive: Drive, done: string[], reason: string, result: 'refused' | 'cancelled' = 'refused'): Promise<Outcome> {
  for (const id of [...done].reverse()) {
    const undone: UndoOutcome = await undoChange(drive, id)
    if (undone.status !== 'done') return { result, reason: `${reason} Some changes could not be put back; open History to finish them.` }
  }
  return { result, reason }
}

async function lstatExists(abs: string): Promise<boolean> {
  try {
    await lstat(abs)
    return true
  } catch {
    return false
  }
}
