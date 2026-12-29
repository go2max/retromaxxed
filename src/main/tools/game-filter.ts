import { stat } from 'node:fs/promises'
import { locate } from '../../core/edit-details'
import { cleanSpec, criteriaOf, loosenHint, matchIds, optionCounts } from '../../core/game-filter'
import { readFacts, type FactsResult } from '../../core/game-facts'
import { readLibrary } from '../../core/library'
import type { MainTool, ToolContext } from '../../core/tool-types'
import type { Drive, Game } from '../../core/types'

/*
 * Advanced filters for the Games list (issue #168). Two actions do the work:
 *   read  - reads every game's details once (gamelist.xml, own tags). Slow for a big card, so it is cancellable and
 *           reports progress. Nothing is changed on the card.
 *   match - applies a filter to what `read` found and returns the matching ids. Fast, no card access.
 * They are one tool, so a `match` started while `read` runs would cancel it. The window only calls `match` after
 * `read` has answered. Saved filters are a separate tool for the same reason.
 *
 * The window never receives a path, and never receives details: only ids, counts and short values. The reading is
 * kept in memory per card and dropped when the card's list or any gamelist.xml changes.
 */

interface Cached {
  signature: string
  games: Game[]
  facts: FactsResult
}

const cache = new Map<string, Cached>()
const MAX_CHOICES = 50

/** A fingerprint of the things the details depend on: the games and each console's gamelist.xml (size and time). */
async function signatureOf(drive: Drive, games: Game[]): Promise<string> {
  const parts = [`games:${games.length}:${games.reduce((sum, g) => sum + g.bytes, 0)}`]
  const folders = [...new Set(games.map((g) => g.consoleFolder))].sort()
  for (const folder of folders) {
    const found = await locate(drive, folder)
    if (!found) {
      parts.push(`${folder}:none`)
      continue
    }
    const info = await stat(found.listPath).catch(() => null)
    parts.push(info ? `${folder}:${info.size}:${info.mtimeMs}` : `${folder}:unreadable`)
  }
  return parts.join('|')
}

function countsOf(values: string[]): { value: string; count: number }[] {
  const map = new Map<string, number>()
  for (const v of values) map.set(v, (map.get(v) ?? 0) + 1)
  return [...map]
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value, 'en', { sensitivity: 'base' }))
    .slice(0, MAX_CHOICES)
}

function summary({ facts, games }: Cached) {
  const consoles = new Map<string, { folder: string; name: string; games: number }>()
  for (const g of games) {
    const entry = consoles.get(g.consoleFolder) ?? { folder: g.consoleFolder, name: g.consoleName, games: 0 }
    entry.games++
    consoles.set(g.consoleFolder, entry)
  }
  const genres = optionCounts(facts.facts, 'genre')
  const developers = optionCounts(facts.facts, 'developer')
  const publishers = optionCounts(facts.facts, 'publisher')
  return {
    status: 'ready' as const,
    total: games.length,
    damaged: facts.damaged,
    tagsKnown: facts.tagsKnown,
    tags: facts.tags.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)).slice(0, MAX_CHOICES),
    consoles: [...consoles.values()].sort((a, b) => a.name.localeCompare(b.name)),
    genres,
    developers,
    publishers,
    regions: countsOf(facts.facts.flatMap((f) => f.regions)),
    fileTypes: countsOf(facts.facts.map((f) => f.ext).filter((e) => e !== '')),
  }
}

async function read(context: ToolContext) {
  const library = await readLibrary(context.drive)
  const games = library.games
  if (context.signal.aborted) return { status: 'cancelled' as const }
  const signature = await signatureOf(context.drive, games)
  const have = cache.get(context.drive.id)
  if (have && have.signature === signature) return summary(have)

  cache.delete(context.drive.id)
  const facts = await readFacts(context.drive, games, { signal: context.signal, progress: (done, total) => context.progress(done, total) })
  if (!facts || context.signal.aborted) return { status: 'cancelled' as const }
  const cached: Cached = { signature, games, facts }
  cache.set(context.drive.id, cached)
  return summary(cached)
}

async function match(context: ToolContext, args: unknown) {
  const raw = typeof args === 'object' && args !== null ? (args as Record<string, unknown>).spec : undefined
  const checked = cleanSpec(raw)
  if (!checked.ok) return { status: 'refused' as const, reason: checked.reason }
  const have = cache.get(context.drive.id)
  if (!have) return { status: 'needs-read' as const }
  const now = Math.floor(Date.now() / 1000)
  const signature = await signatureOf(context.drive, have.games)
  if (signature !== have.signature) {
    cache.delete(context.drive.id)
    return { status: 'stale' as const }
  }
  const names = new Map(have.games.map((g) => [g.consoleFolder, g.consoleName]))
  const nameOf = (folder: string) => names.get(folder) ?? folder
  const ids = matchIds(have.facts.facts, checked.spec, now)
  const hint = ids.length === 0 ? loosenHint(have.facts.facts, checked.spec, now, { console: nameOf }) : null
  return {
    status: 'ready' as const,
    ids,
    total: have.games.length,
    criteria: criteriaOf(checked.spec, { console: nameOf }).map((c) => ({ key: c.key, label: c.label })),
    hint: hint && hint.key !== null ? { key: hint.key, label: hint.label, count: hint.count } : null
  }
}

export const tool: MainTool = {
  id: 'game-filter',
  actions: {
    read,
    match
  }
}
