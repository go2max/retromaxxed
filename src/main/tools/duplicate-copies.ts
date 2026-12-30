import { randomUUID } from 'node:crypto'
import { lstat, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { ListError, readChecksumList, type ChecksumList } from '../../core/checksum-lists'
import { applyPlan, newChangeGroup, planSetAsideWithSaves, type SaveFollowIn } from '../../core/changes'
import { listCheck } from '../../core/copy-list-match'
import { candidatesOnCard } from '../../core/duplicate-content'
import { CLOCK_EARLIEST_MS, CLOCK_FUTURE_SLACK_MS } from '../../core/save-fill'
import { gamesPartitions } from '../../core/scan'
import { ownerOf } from '../../core/changes'
import type { ChangePlan } from '../../core/types'
import type { MainTool, ToolAction, ToolContext } from '../../core/tool-types'

/*
 * The duplicates page's helpers: the checksum list the person picks (kept for this card only), the match of copies
 * against it, the save line for each group, and the one set-aside with its save as one Undo group. Every change goes
 * through the existing preview and apply, and the change is recorded. The window sends ids, never paths.
 */

const MAX_GROUPS = 500
const MAX_IDS = 5000
const MAX_PLANS = 20

const lists = new Map<string, { list: ChecksumList; fileName: string }>()
const plans = new Map<string, { drive: ContextDrive; setAside: ChangePlan; saves: ChangePlan | null; title: string; count: number; ids: string[] }>()
type ContextDrive = ToolContext['drive']

function idList(raw: unknown): string[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_IDS) return null
  if (!raw.every((id) => typeof id === 'string' && id.length > 0 && id.length <= 1000)) return null
  return raw as string[]
}

/** The battery saves beside one copy: name and date, the date only when a clock could have written it. */
async function savesOf(drive: ContextDrive, gameId: string, now = Date.now()): Promise<{ name: string; modifiedMs: number | null }[]> {
  const partitions = gamesPartitions(drive)
  const owner = ownerOf(partitions, gameId)
  if (!owner || !owner.partition.mountPath) return []
  const slash = owner.localId.lastIndexOf('/')
  const folder = slash < 0 ? '' : owner.localId.slice(0, slash)
  const file = owner.localId.slice(slash + 1)
  const stem = file.replace(/\.[^.]+$/, '').toLowerCase()
  let names: string[]
  try {
    names = await readdir(join(owner.partition.mountPath, ...(folder === '' ? [] : folder.split('/'))))
  } catch {
    return []
  }
  const out: { name: string; modifiedMs: number | null }[] = []
  for (const n of names) {
    const lower = n.toLowerCase()
    if (!(lower.endsWith('.sav') || lower.endsWith('.srm'))) continue
    if (!(lower.startsWith(stem + '.') || lower.startsWith(stem + '_'))) continue
    let modifiedMs: number | null = null
    try {
      const info = await lstat(join(owner.partition.mountPath, ...(folder === '' ? [] : folder.split('/')), n))
      const when = info.mtimeMs
      modifiedMs = when >= CLOCK_EARLIEST_MS && when <= now + CLOCK_FUTURE_SLACK_MS ? when : null
    } catch {
      modifiedMs = null
    }
    out.push({ name: n, modifiedMs })
  }
  return out
}

const pickList: ToolAction = async (context) => {
  const [picked] = await context.askOpen(['dat', 'xml', 'txt'])
  if (!picked) return { ok: true, cancelled: true }
  try {
    const list = await readChecksumList(picked, context.signal)
    const fileName = picked.split(/[\\/]/).pop() ?? 'list'
    lists.set(context.drive.id, { list, fileName })
    return { ok: true, cancelled: false, fileName, entries: list.entries.length }
  } catch (error) {
    if (error instanceof ListError) return { ok: false, message: error.message }
    return { ok: false, message: 'That file could not be read.' }
  }
}

/** Which copies match the list the person picked. Copies that were not compared come with the reason. */
const match: ToolAction = async (context, args) => {
  const ids = idList((args as { gameIds?: unknown } | null)?.gameIds)
  if (!ids) return { ok: false, message: 'The copies could not be read.' }
  const picked = lists.get(context.drive.id)
  if (!picked) return { ok: false, message: 'Pick a checksum list first.' }
  const { candidates, unreadable } = await candidatesOnCard(context.drive, ids)
  const result = await listCheck(picked.list, candidates, context.signal)
  return {
    ok: true,
    fileName: picked.fileName,
    matched: [...result.matched],
    notCompared: [...result.notCompared.entries()].map(([id, reason]) => ({ id, reason })),
    unreadable
  }
}

/**
 * For each group: the copies the person ticked to set aside, checked against the kept copy. Only ticked copies are
 * planned; an unticked copy never moves. A group where a ticked copy has a save gets one move (preview with a token),
 * or the question when both copies have a save, or nothing when the save cannot move along.
 */
const saveLines: ToolAction = async (context, args) => {
  const groups = (args as { groups?: unknown } | null)?.groups
  if (!Array.isArray(groups) || groups.length > MAX_GROUPS) return { ok: false, message: 'Too many groups at once.' }
  const out: unknown[] = []
  for (const g of groups) {
    const keptId = (g as { keptId?: unknown }).keptId
    const setAsideIds = idList((g as { setAsideIds?: unknown }).setAsideIds)
    if (typeof keptId !== 'string' || !setAsideIds || setAsideIds.length === 0 || setAsideIds.includes(keptId) || new Set(setAsideIds).size !== setAsideIds.length) {
      out.push({ kind: 'none', reason: 'The copies to set aside could not be read.' })
      continue
    }
    const setAsideSaves: { id: string; saves: { name: string; modifiedMs: number | null }[] }[] = []
    for (const id of setAsideIds) {
      const saves = await savesOf(context.drive, id)
      if (saves.length > 0) setAsideSaves.push({ id, saves })
    }
    if (setAsideSaves.length === 0) {
      out.push({ kind: 'none' })
      continue
    }
    const keptSaves = await savesOf(context.drive, keptId)
    if (keptSaves.length > 0) {
      out.push({
        kind: 'both',
        keptId,
        items: [
          ...keptSaves.map((s) => ({ name: s.name, modifiedMs: s.modifiedMs, copy: 'kept' })),
          ...setAsideSaves.flatMap((x) => x.saves.map((s) => ({ name: s.name, modifiedMs: s.modifiedMs, copy: 'set-aside' })))
        ]
      })
      continue
    }
    const follows: SaveFollowIn[] = setAsideSaves.map((x) => ({ setAsideId: x.id, keptId, saveName: x.saves[0]!.name }))
    const planned = await planSetAsideWithSaves(context.drive, setAsideIds, follows)
    if (!planned.saves || planned.setAside.steps.length === 0) {
      out.push({ kind: 'none', reason: planned.skipped.join(' ') })
      continue
    }
    const token = randomUUID()
    plans.set(token, { drive: context.drive, setAside: planned.setAside, saves: planned.saves, title: planned.setAside.title, count: 2, ids: setAsideIds })
    if (plans.size > MAX_PLANS) plans.delete(plans.keys().next().value!)
    out.push({
      kind: 'move',
      token,
      moves: planned.saves.steps.map((s) => ({ from: s.from.split('/').pop(), to: s.to.split('/').pop() })),
      skipped: planned.skipped
    })
  }
  return { ok: true, groups: out }
}

/** Applies the set-aside and the save move as one Undo group, each under the busy flag, then records them. */
const applySet: ToolAction = async (context: ToolContext, args) => {
  const { token, setAsideIds } = (args ?? {}) as { token?: unknown; setAsideIds?: unknown }
  if (typeof token !== 'string') return { ok: false, message: 'Preview the change first.' }
  const entry = plans.get(token)
  plans.delete(token)
  if (!entry || entry.drive.id !== context.drive.id) return { ok: false, message: 'Preview the change again: it is out of date.' }
  // The list the window sends must be the list previewed: the same copies, no more and no fewer.
  const sent = idList(setAsideIds)
  const same = sent !== null && sent.length === entry.ids.length && sent.every((id) => entry.ids.includes(id))
  if (!same) return { ok: false, message: 'Preview the change again: the copies ticked have changed.' }
  const group = newChangeGroup(entry.title, entry.saves ? 2 : 1)
  const a = await context.change(() => applyPlan(context.drive, entry.setAside, undefined, group.tag(0)))
  if (a.status !== 'done') return { ok: false, message: 'The copies could not be set aside. The card was left as it was.' }
  if (entry.saves) {
    const b = await context.change(() => applyPlan(context.drive, entry.saves!, undefined, group.tag(1)))
    if (b.status !== 'done') return { ok: false, message: 'The save could not be moved. The copies were set aside: undo the group in History.' }
  }
  await context.record({
    action: 'repair',
    result: 'done',
    title: entry.title,
    items: entry.setAside.steps.slice(0, 50).map((s) => ({ name: s.from.split('/').pop() ?? s.from, console: '' }))
  })
  return { ok: true, groupId: group.id }
}

export const tool: MainTool = {
  id: 'duplicate-copies',
  actions: { pickList, match, saveLines, applySet }
}
