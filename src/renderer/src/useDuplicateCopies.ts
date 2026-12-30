import { useCallback, useEffect, useMemo, useState } from 'react'
import { findDuplicates } from '../../core/duplicates'
import type { DuplicateGroup, Game } from '../../core/types'

/*
 * The duplicates page's extra work: the checksum list the person picks, which copies it matches, and the save line
 * for each group. Everything is computed by the duplicate-copies tool in the main process. The window sends ids only.
 */

const TOOL = 'duplicate-copies'

export type SaveLine =
  | { kind: 'move'; token: string; moves: { from: string; to: string }[]; skipped: string[] }
  | { kind: 'both'; items: { name: string; modifiedMs: number | null; copy: 'kept' | 'set-aside' }[] }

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

export function useDuplicateCopies(driveId: string, games: Game[], region: string, enabled: boolean) {
  const [listName, setListName] = useState<string | null>(null)
  const [matched, setMatched] = useState<Set<string>>(() => new Set())
  const [notCompared, setNotCompared] = useState<Map<string, string>>(() => new Map())
  const [message, setMessage] = useState<string | null>(null)
  const [lines, setLines] = useState<Map<string, SaveLine>>(() => new Map())

  // Groups without a checksum list: the ids to check and the base for the first list pick.
  const plainGroups = useMemo(() => (enabled ? findDuplicates(games, region) : []), [enabled, games, region])
  const groups = useMemo(() => (enabled ? findDuplicates(games, region, matched) : []), [enabled, games, region, matched])

  // Save lines: only for groups with a suggested copy to keep and a set-aside copy that has a save.
  useEffect(() => {
    if (!enabled) return
    let live = true
    const asked = groups
      .filter((g) => g.copies.some((c) => c.suggestedKeep) && g.copies.some((c) => !c.suggestedKeep && c.game.hasSave))
      .slice(0, 500)
      .map((g) => {
        const kept = g.copies.find((c) => c.suggestedKeep)!.game.id
        return { keptId: kept, setAsideIds: g.copies.filter((c) => !c.suggestedKeep).map((c) => c.game.id) }
      })
    if (asked.length === 0) {
      setLines(new Map())
      return
    }
    call(driveId, 'saveLines', { groups: asked }).then((reply) => {
      if (!live || !reply.ok) return
      const value = reply.value as { groups: ({ kind: 'none' } | (SaveLine & { keptId?: string }))[] }
      const next = new Map<string, SaveLine>()
      value.groups.forEach((line, i) => {
        if (line.kind === 'none') return
        next.set(asked[i]!.keptId, line)
      })
      setLines(next)
    })
    return () => {
      live = false
    }
  }, [driveId, groups, enabled])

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

  /** Sets the group's copies aside with their save, through the preview token the line gave. Returns a message if it failed. */
  const applyMove = useCallback(
    async (token: string): Promise<string | null> => {
      const reply = await call(driveId, 'applySet', { token })
      if (!reply.ok) return reply.message ?? "That didn't work."
      setLines(new Map())
      return null
    },
    [driveId]
  )

  return { groups, listName, matched, notCompared, message, setMessage, lines, pick, applyMove }
}
