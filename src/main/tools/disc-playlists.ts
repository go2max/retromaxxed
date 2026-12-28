import { applyEdits, type TextEdit } from '../../core/changes'
import { playlistPath, scanDiscSets, type DiscSet } from '../../core/disc-playlists'
import type { MainTool, ToolContext } from '../../core/tool-types'
import type { ApplyOutcome } from '../../core/types'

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
    saves: set.saves
  }
}

function chosenIds(args: unknown): string[] {
  if (typeof args !== 'object' || args === null) throw new Error('Bad request')
  const ids = (args as { ids?: unknown }).ids
  if (!Array.isArray(ids) || ids.length > MAX_CHOICES) throw new Error('Bad request')
  for (const id of ids) if (typeof id !== 'string' || !/^s\d{1,5}$/.test(id)) throw new Error('Bad request')
  return [...new Set(ids as string[])]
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

    /** Writes the playlists the person picked from the last scan, after checking the card still matches the preview. */
    async apply(context: ToolContext, args: unknown) {
      const ids = chosenIds(args)
      if (!remembered || remembered.driveId !== context.drive.id) throw new Error('No preview')
      const picked = ids.map((id) => {
        const set = remembered!.sets.get(id)
        if (!set) throw new Error('Unknown choice')
        return set
      })
      const runs = picked.filter((set) => set.state === 'ready' && set.content !== null)
      if (runs.length === 0) return { made: [], skipped: [] as string[], result: 'none' as const }

      return context.change(() => writePlaylists(context, runs))
    }
  }
}

/** Re-scans, keeps only the sets that still match the preview, and writes them in one change per games partition. */
async function writePlaylists(context: ToolContext, runs: DiscSet[]) {
  const fresh = await scanDiscSets(context.drive)
  const now = new Map(fresh.sets.filter((s) => s.state === 'ready').map((s) => [`${s.partition}|${playlistPath(s)}`, s]))
  const skipped: string[] = []
  const byPartition = new Map<string | null, { set: DiscSet; edit: TextEdit }[]>()
  for (const set of runs) {
    const key = `${set.partition}|${playlistPath(set)}`
    const match = now.get(key)
    if (!match || match.content !== set.content) {
      skipped.push(`${set.playlist}: the card changed after the preview. Not made.`)
      continue
    }
    const edit: TextEdit = { path: playlistPath(set), next: Buffer.from(set.content!, 'utf8'), expectSha: null }
    byPartition.set(set.partition, [...(byPartition.get(set.partition) ?? []), { set, edit }])
  }

  const made: DiscSet[] = []
  let partly = false
  for (const [label, items] of byPartition) {
    const outcome: ApplyOutcome = await applyEdits(context.drive, {
      label,
      title: `Made ${items.length} disc ${items.length === 1 ? 'playlist' : 'playlists'}`,
      edits: items.map((i) => i.edit)
    })
    if (outcome.status === 'done') made.push(...items.map((i) => i.set))
    else {
      if (outcome.status === 'interrupted') partly = true
      skipped.push(...items.map((i) => `${i.set.playlist}: couldn't be written. Nothing was changed for it.`))
    }
  }

  if (made.length > 0) {
    await context.record({
      action: 'repair',
      title: `Made ${made.length} disc ${made.length === 1 ? 'playlist' : 'playlists'} for multi-disc games`,
      items: made.map((set) => ({ name: set.playlist, console: set.consoleName })),
      reason: 'Games on several discs were joined into one playlist each, so they show as one game.',
      result: partly || skipped.length > 0 ? 'partly' : 'done',
      undo: 'In History, undo this change. The disc files are never moved or changed.'
    })
  }
  if (made.length > 0) remembered = null
  return {
    made: made.map((set) => set.playlist),
    skipped,
    result: partly ? ('partly' as const) : made.length > 0 ? ('done' as const) : ('none' as const),
    notes: fresh.notes
  }
}
