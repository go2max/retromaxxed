import { useCallback, useEffect, useMemo, useState } from 'react'
import { findDuplicates, ticksFor } from '../../core/duplicates'
import { languageForLocale } from '../../core/game-release'
import type { DuplicateGroup, Game } from '../../core/types'

/*
 * The duplicates page's extra work: the checksum list the person picks, which copies it matches, and the save line
 * for each group. Everything is computed by the duplicate-copies tool in the main process. The window sends ids only.
 */

const TOOL = 'duplicate-copies'

export type SaveLine =
  | { kind: 'move'; token: string; moves: { from: string; to: string }[]; skipped: string[] }
  | { kind: 'both'; items: { name: string; modifiedMs: number | null; copy: 'kept' | 'set-aside' }[] }

/** A line as shown: the copies it was asked for, so the change can only move those. */
export interface ShownLine {
  line: SaveLine
  setAsideIds: string[]
}

/** Same copies, whatever order: one group has one key, whichever copy is kept. */
export function groupKey(group: DuplicateGroup): string {
  return group.copies.map((c) => c.game.id).sort().join('\u0001')
}

interface ToolReply {
  ok: boolean
  value?: unknown
  message?: string
}

async function call(driveId: string, action: string, args?: unknown): Promise<ToolReply> {
  try {
    const result = await window.studio.runTool(driveId, TOOL, action, args)
    if (!result.ok) return { ok: false, message: result.message ?? "That didn't work." }
    return { ok: true, value: result.value }
  } catch {
    return { ok: false, message: "That didn't work." }
  }
}

/** Every copy id in the groups: the ids the checksum list is checked against. */
function allCopyIds(groups: DuplicateGroup[]): string[] {
  return groups.flatMap((g) => g.copies.map((c) => c.game.id))
}

export function useDuplicateCopies(driveId: string, games: Game[], region: string, enabled: boolean, selected: ReadonlySet<string>) {
  const [listName, setListName] = useState<string | null>(null)
  const [matched, setMatched] = useState<Set<string>>(() => new Set())
  const [notCompared, setNotCompared] = useState<Map<string, string>>(() => new Map())
  const [message, setMessage] = useState<string | null>(null)
  const [lines, setLines] = useState<Map<string, ShownLine>>(() => new Map())
  /** The copy the person chose to keep, per group. Groups without a choice use the app's suggestion, if it has one. */
  const [chosen, setChosen] = useState<Map<string, string>>(() => new Map())

  // Groups without a checksum list: the ids to check and the base for the first list pick.
  // This computer's language, as the rules name it (the same the handheld gets from the settings file).
  const language = useMemo(() => languageForLocale(window.navigator.language) ?? '', [])
  const plainGroups = useMemo(() => (enabled ? findDuplicates(games, region, undefined, language) : []), [enabled, games, region, language])
  const groups = useMemo(() => (enabled ? findDuplicates(games, region, matched, language) : []), [enabled, games, region, matched, language])

  /** The kept copy of a group: the person's choice, else the app's suggestion, else none (nothing is preselected). */
  const keptIdOf = useCallback(
    (group: DuplicateGroup): string | null => chosen.get(groupKey(group)) ?? group.copies.find((c) => c.suggestedKeep)?.game.id ?? null,
    [chosen]
  )

  const chooseKeep = useCallback((group: DuplicateGroup, keptId: string) => {
    setChosen((current) => new Map(current).set(groupKey(group), keptId))
  }, [])

  // The ticked copies of each group, against the kept copy. Only groups with a kept copy and a ticked extra are asked.
  const asks = useMemo(() => {
    if (!enabled) return []
    const out: { keptId: string; setAsideIds: string[] }[] = []
    for (const g of groups) {
      const keptId = keptIdOf(g)
      if (keptId === null) continue
      const ticked = g.copies.map((c) => c.game.id).filter((id) => id !== keptId && selected.has(id))
      const setAsideIds = ticksFor(g, keptId, ticked)
      if (setAsideIds) out.push({ keptId, setAsideIds })
    }
    return out.slice(0, 500)
  }, [enabled, groups, keptIdOf, selected])
  const askKey = JSON.stringify(asks)

  // Save lines: only for ticked copies, and only where the save of a set-aside copy can move along.
  useEffect(() => {
    let live = true
    const asked = JSON.parse(askKey) as { keptId: string; setAsideIds: string[] }[]
    if (asked.length === 0) {
      setLines(new Map())
      return
    }
    call(driveId, 'saveLines', { groups: asked }).then((reply) => {
      if (!live || !reply.ok) return
      const value = reply.value as { groups: ({ kind: 'none' } | (SaveLine & { keptId?: string }))[] }
      const next = new Map<string, ShownLine>()
      value.groups.forEach((line, i) => {
        if (line.kind === 'none') return
        next.set(asked[i]!.keptId, { line, setAsideIds: asked[i]!.setAsideIds })
      })
      setLines(next)
    })
    return () => {
      live = false
    }
  }, [driveId, askKey])

  const pick = useCallback(async () => {
    const reply = await call(driveId, 'pickList')
    if (!reply.ok) return setMessage(reply.message ?? null)
    const value = reply.value as { cancelled?: boolean; fileName?: string }
    if (value.cancelled || !value.fileName) return
    const check = await call(driveId, 'match', { gameIds: allCopyIds(plainGroups) })
    if (!check.ok) return setMessage(check.message ?? null)
    const result = check.value as { matched: string[]; notCompared: { id: string; reason: string }[] }
    setListName(value.fileName)
    setMatched(new Set(result.matched))
    setNotCompared(new Map(result.notCompared.map((n) => [n.id, n.reason])))
    setMessage(null)
  }, [driveId, plainGroups])

  /** Sets the ticked copies aside with their save, through the preview the line gave. Returns a message if it failed. */
  const applyMove = useCallback(
    async (keptId: string): Promise<string | null> => {
      const shown = lines.get(keptId)
      if (!shown || shown.line.kind !== 'move') return "That didn't work."
      const reply = await call(driveId, 'applySet', { token: shown.line.token, setAsideIds: shown.setAsideIds })
      if (!reply.ok) return reply.message ?? "That didn't work."
      setLines(new Map())
      return null
    },
    [driveId, lines]
  )

  return { groups, listName, matched, notCompared, message, setMessage, lines, pick, applyMove, keptIdOf, chooseKeep }
}
