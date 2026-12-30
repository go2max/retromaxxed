import { app } from 'electron'
import { lstat, readFile, rename, writeFile } from 'node:fs/promises'
import { ownerOf } from '../../core/changes'
import { locate } from '../../core/edit-details'
import { readInnerHeaders, type InnerCounts, type InnerGame } from '../../core/game-inner'
import { readFacts, type FactsResult } from '../../core/game-facts'
import { gamesPartitions } from '../../core/scan'
import type { InnerResult } from '../../core/rom-header'
import { cleanSpec, criteriaOf, loosenHint, matchIds, optionCounts } from '../../core/game-filter'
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
  inside: boolean
  inner: InnerCounts | null
  innerResults: Map<string, InnerResult> | null
}

const cache = new Map<string, Cached>()
const MAX_CHOICES = 50
const MAX_SAVED_HEADERS = 50_000
/** Header results by path, size and time, kept on this computer. Read once, then reused until the file changes. */
let headerCache: Map<string, InnerResult> | null = null
const HEADER_FILE = 'inner-titles.json'

function headerFile(): string {
  return `${app.getPath('userData')}/${HEADER_FILE}`
}

const RESULT_STATES = new Set(['read', 'no-title', 'bad', 'skipped'])

/** Loads the saved header results. A damaged file is set aside, never deleted, and the cache starts empty. */
async function loadHeaders(): Promise<Map<string, InnerResult>> {
  if (headerCache) return headerCache
  headerCache = new Map()
  let text: string
  try {
    text = await readFile(headerFile(), 'utf8')
  } catch {
    return headerCache
  }
  try {
    const data = JSON.parse(text) as { format?: unknown; entries?: unknown }
    if (data.format !== 1 || typeof data.entries !== 'object' || data.entries === null) throw new Error('shape')
    for (const [key, value] of Object.entries(data.entries as Record<string, unknown>)) {
      const r = value as { state?: unknown }
      if (typeof r?.state === 'string' && RESULT_STATES.has(r.state)) headerCache.set(key, value as InnerResult)
    }
  } catch {
    headerCache = new Map()
    await rename(headerFile(), `${app.getPath('userData')}/inner-titles-set-aside-${Date.now()}.json`).catch((error) => console.error('game-filter: the damaged title list could not be set aside', error))
  }
  return headerCache
}

async function saveHeaders(map: Map<string, InnerResult>): Promise<void> {
  const keep = [...map].slice(-MAX_SAVED_HEADERS)
  const temp = `${headerFile()}.tmp`
  await writeFile(temp, JSON.stringify({ format: 1, entries: Object.fromEntries(keep) }), 'utf8')
  await rename(temp, headerFile())
}

/** A fingerprint of the things the details depend on: the games and each console's gamelist.xml (size and time). */
async function signatureOf(drive: Drive, games: Game[], inside: boolean): Promise<string> {
  const parts = [`games:${games.length}:${games.reduce((sum, g) => sum + g.bytes, 0)}`, `inside:${inside ? 1 : 0}`]
  const folders = [...new Set(games.map((g) => g.consoleFolder))].sort()
  for (const folder of folders) {
    const found = await locate(drive, folder)
    if (!found) {
      parts.push(`${folder}:none`)
      continue
    }
    const info = await lstat(found.listPath).catch(() => null)
    parts.push(info ? `${folder}:${info.size}:${info.mtimeMs}` : `${folder}:unreadable`)
  }
  return parts.join('|')
}

/** The games' file paths on the card, with "/" between parts, and each file's size and time. */
async function innerGamesOf(drive: Drive, games: Game[]): Promise<InnerGame[]> {
  const partitions = gamesPartitions(drive)
  const out: InnerGame[] = []
  for (const game of games) {
    const owner = ownerOf(partitions, game.id)
    const info = owner ? await lstat(`${owner.partition.mountPath}/${owner.localId}`).catch(() => null) : null
    if (!owner || !info) continue
    out.push({
      id: game.id,
      consoleFolder: game.consoleFolder,
      bytes: info.size,
      modified: info.mtimeMs,
      path: `${owner.partition.mountPath}/${owner.localId}`
    })
  }
  return out
}

function countsOf(values: string[]): { value: string; count: number }[] {
  const map = new Map<string, number>()
  for (const v of values) map.set(v, (map.get(v) ?? 0) + 1)
  return [...map]
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value, 'en', { sensitivity: 'base' }))
    .slice(0, MAX_CHOICES)
}

function summary({ facts, games, inside, inner }: Cached) {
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
    inside,
    inner: inside ? inner : null,
  }
}

async function read(context: ToolContext, args: unknown) {
  const inside = typeof args === 'object' && args !== null && (args as Record<string, unknown>).inside === true
  const library = await readLibrary(context.drive)
  const games = library.games
  if (context.signal.aborted) return { status: 'cancelled' as const }
  const signature = await signatureOf(context.drive, games, inside)
  const have = cache.get(context.drive.id)
  if (have && have.signature === signature) return summary(have)

  cache.delete(context.drive.id)
  const progress = (done: number, total: number) => context.progress(done, total)
  let innerResults: Map<string, InnerResult> | null = null
  let inner: InnerCounts | null = null
  if (inside) {
    const saved = await loadHeaders()
    const run = await readInnerHeaders(await innerGamesOf(context.drive, games), { signal: context.signal, cache: saved, progress })
    if (!run || context.signal.aborted) return { status: 'cancelled' as const }
    innerResults = run.results
    inner = run.counts
    await saveHeaders(saved).catch(() => {})
  }
  const facts = await readFacts(context.drive, games, { signal: context.signal, progress, inner: innerResults ?? undefined })
  if (!facts || context.signal.aborted) return { status: 'cancelled' as const }
  const cached: Cached = { signature, games, facts, inside, inner, innerResults }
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
  const signature = await signatureOf(context.drive, have.games, have.inside)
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
