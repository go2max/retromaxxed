import { createHash } from 'node:crypto'
import { join, posix } from 'node:path'
import { applyEdits, type TextEdit } from '../../core/changes'
import { GAMELIST, hideInList, playlistPath, readGameList, scanDiscSets, type DiscSet, type GameListRead } from '../../core/disc-playlists'
import { gamesPartitions } from '../../core/scan'
import type { MainTool, ToolContext } from '../../core/tool-types'
import type { ApplyOutcome, Drive } from '../../core/types'

/** The sets from the last scan, by the id the window was given. Ids mean nothing outside this process. */
let remembered: { driveId: string; sets: Map<string, DiscSet> } | null = null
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

export const tool: MainTool = {
  id: 'disc-playlists',
  actions: {
    /** Looks at the card and lists every disc set. Changes nothing. */
    async scan(context: ToolContext) {
      const found = await scanDiscSets(context.drive)
      const sets = new Map<string, DiscSet>()
      const views = found.sets.map((set, index) => {
        const id = `s${index + 1}`
        sets.set(id, set)
        return view(set, id)
      })
      remembered = { driveId: context.drive.id, sets }
      return { sets: views, notes: found.notes }
    },

    /**
     * Writes the playlists the person picked from the last scan, after checking the card still matches the preview.
     * With hide set, the same change also hides the single-disc entries in gamelist.xml, so one Undo reverses both.
     */
    async apply(context: ToolContext, args: unknown) {
      const { ids, hide } = chosenIds(args)
      if (!remembered || remembered.driveId !== context.drive.id) throw new Error('No preview')
      const picked = ids.map((id) => {
        const set = remembered!.sets.get(id)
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
    remembered = null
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
