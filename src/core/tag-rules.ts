import { randomBytes } from 'node:crypto'
import type { Drive, Game } from './types'
import { consoleInfo } from './consoles'
import { readConsoleDetails, knownConsoleFolders, type ConsoleDetail } from './edit-details'
import {
  MAX_GAMES,
  MAX_RULE_VALUE,
  MAX_RULES,
  RULE_FIELDS,
  itemsFor,
  matchKey,
  type Ledger,
  type MutationResult,
  type RuleField,
  type TagStore
} from './game-tags'

/*
 * Tag rules: "games where <field> is <value> get <tag>". A rule only ever ADDS its tag. It remembers which games
 * got the tag from it (fromRule), and never adds a tag back to a game the owner took it off by hand (off). A rule
 * that matches a game whose details are missing is not matched, and is counted, so the screen can say so.
 *
 * Details come from each console's gamelist.xml (read only). Region comes from the file name, such as "(USA)".
 */

/** Names a region can have in a file name. Matched without case. */
export const REGIONS = [
  'USA',
  'Europe',
  'Japan',
  'World',
  'Korea',
  'China',
  'Asia',
  'Brazil',
  'Australia',
  'Taiwan',
  'Hong Kong',
  'Germany',
  'France',
  'Spain',
  'Italy',
  'Canada',
  'UK',
  'Sweden',
  'Russia',
  'Netherlands'
] as const

const REGION_BY_KEY = new Map(REGIONS.map((name) => [name.toLowerCase(), name]))
const MAX_OPTIONS = 200

export interface RuleInput {
  tagId: string
  field: RuleField
  value: string
}

/** Details for every game on the card, keyed by game id. A console in `unreadable` must not be read as "missing". */
export interface DetailIndex {
  byId: Map<string, ConsoleDetail>
  unreadable: Set<string>
}

export interface RuleStats {
  matched: number
  alreadyTagged: number
  skippedByHand: number
  /** Games the rule could not decide because the field is not in their details. */
  lacking: number
  /** Games in a console whose gamelist.xml could not be read. */
  unreadable: number
}

export interface RunReport {
  changed: string[]
  stats: RuleStats
}

const EMPTY_STATS: RuleStats = { matched: 0, alreadyTagged: 0, skippedByHand: 0, lacking: 0, unreadable: 0 }

export function regionsOf(fileName: string): string[] {
  const found = new Set<string>()
  for (const group of fileName.matchAll(/\(([^()]*)\)/g)) {
    for (const part of group[1]!.split(/[,/]/)) {
      const region = REGION_BY_KEY.get(part.trim().toLowerCase())
      if (region) found.add(region)
    }
  }
  return [...found].sort()
}

/** Reads every console's gamelist.xml once, before any lock is taken. Reads only. */
export async function readDetailIndex(drive: Drive): Promise<DetailIndex> {
  const byId = new Map<string, ConsoleDetail>()
  const unreadable = new Set<string>()
  for (const folder of knownConsoleFolders()) {
    const read = await readConsoleDetails(drive, folder)
    if (read.status === 'unreadable') unreadable.add(folder)
    else if (read.status === 'ok') for (const [rel, detail] of read.entries) byId.set(`${folder}/${rel}`, detail)
  }
  return { byId, unreadable }
}

type Seen = Pick<Game, 'id' | 'fileName' | 'consoleFolder'>

/** What a game has for a field: its value(s), or why there is none. */
type Reading = { kind: 'values'; values: string[] } | { kind: 'lacking' } | { kind: 'unreadable' }

function readingOf(field: RuleField, game: Seen, details: DetailIndex): Reading {
  if (field === 'console') return { kind: 'values', values: [game.consoleFolder] }
  if (field === 'region') {
    const values = regionsOf(game.fileName)
    return values.length > 0 ? { kind: 'values', values } : { kind: 'lacking' }
  }
  if (details.unreadable.has(game.consoleFolder)) return { kind: 'unreadable' }
  const detail = details.byId.get(game.id)
  const value = detail ? detail[field] : ''
  return value ? { kind: 'values', values: [value] } : { kind: 'lacking' }
}

/** yes, no, or why the rule cannot decide for this game. */
export function checkRule(rule: RuleInput, game: Seen, details: DetailIndex): 'yes' | 'no' | 'lacking' | 'unreadable' {
  const reading = readingOf(rule.field, game, details)
  if (reading.kind !== 'values') return reading.kind
  if (rule.field === 'genre') {
    const wanted = matchKey(rule.value)
    return reading.values.some((v) => matchKey(v).includes(wanted)) ? 'yes' : 'no'
  }
  return reading.values.includes(rule.value) ? 'yes' : 'no'
}

/** Checks a rule's choice from the window. Only a value that can be matched gets through. */
export function cleanRuleInput(raw: { field: unknown; value: unknown }, games: Seen[]): { ok: true; field: RuleField; value: string } | { ok: false; reason: string } {
  const field = RULE_FIELDS.find((f) => f === raw.field)
  if (!field) return { ok: false, reason: 'Choose a field from the list.' }
  if (typeof raw.value !== 'string' || raw.value.length === 0 || raw.value.length > MAX_RULE_VALUE || /[\u0000-\u001f\u007f-\u009f]/.test(raw.value)) {
    return { ok: false, reason: 'Choose a value from the list.' }
  }
  const value = raw.value
  if (field === 'console') {
    if (!consoleInfo(value) || !games.some((g) => g.consoleFolder === value)) return { ok: false, reason: 'That console is not on the card.' }
  } else if (field === 'region') {
    if (!REGIONS.includes(value as (typeof REGIONS)[number])) return { ok: false, reason: 'Choose a region from the list.' }
  } else if (field === 'genre') {
    if (matchKey(value).length === 0) return { ok: false, reason: 'Write some letters or numbers for the genre.' }
  } else if (field === 'year') {
    if (!/^\d{4}$/.test(value)) return { ok: false, reason: 'A year is four digits.' }
  }
  return { ok: true, field, value }
}

/** The values present for each field, with counts, and how many games could not be decided for it. */
export interface OptionSet {
  values: { value: string; count: number }[]
  lacking: number
  unreadable: number
}
export type RuleOptions = Record<RuleField, OptionSet>

export function ruleOptions(games: Seen[], details: DetailIndex): RuleOptions {
  const out = {} as RuleOptions
  for (const field of RULE_FIELDS) {
    const counts = new Map<string, number>()
    let lacking = 0
    let unreadable = 0
    for (const game of games) {
      const reading = readingOf(field, game, details)
      if (reading.kind === 'lacking') lacking++
      else if (reading.kind === 'unreadable') unreadable++
      else for (const v of new Set(reading.values)) counts.set(v, (counts.get(v) ?? 0) + 1)
    }
    const values = [...counts]
      .map(([value, count]) => ({ value, count }))
      .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value))
      .slice(0, MAX_OPTIONS)
    out[field] = { values, lacking, unreadable }
  }
  return out
}

/**
 * Adds the rules' tags to the games that match. Only adds. Keeps "from a rule" and "taken off by hand" up to date.
 * Works on the store it is given; the caller decides whether it is written.
 */
export function applyRules(store: TagStore, games: Map<string, Game>, details: DetailIndex, rules: RuleInput[]): RunReport {
  const stats: RuleStats = { ...EMPTY_STATS }
  const changed = new Set<string>()
  const byPath = new Map(store.games.map((entry) => [entry.path, entry]))
  for (const game of games.values()) {
    for (const rule of rules) {
      const verdict = checkRule(rule, game, details)
      if (verdict === 'lacking') stats.lacking++
      else if (verdict === 'unreadable') stats.unreadable++
      if (verdict !== 'yes') continue
      stats.matched++
      let entry = byPath.get(game.id)
      if (entry?.tags.includes(rule.tagId)) {
        stats.alreadyTagged++
        continue
      }
      if (entry?.off.includes(rule.tagId)) {
        stats.skippedByHand++
        continue
      }
      if (!entry) {
        entry = { path: game.id, tags: [], fromRule: [], off: [], extra: {} }
        store.games.push(entry)
        byPath.set(game.id, entry)
      }
      entry.tags = [...entry.tags, rule.tagId]
      entry.fromRule = [...new Set([...entry.fromRule, rule.tagId])]
      changed.add(game.id)
    }
  }
  return { changed: [...changed].sort(), stats }
}

function checkedCount(store: TagStore): MutationResult | null {
  if (store.games.length > MAX_GAMES) return { ok: false, reason: `There can be at most ${MAX_GAMES.toLocaleString()} tagged games.` }
  return null
}

function describe(rule: RuleInput, tagName: string): string {
  const words: Record<RuleField, string> = { console: 'console', genre: 'genre', region: 'region', players: 'players', year: 'year' }
  return `${words[rule.field]} is "${rule.value}" gets "${tagName}"`
}

/** Saves a new rule and runs it, in one change. `dryRun` runs it without saving the rule (for the preview). */
export function addRule(
  store: TagStore,
  games: Map<string, Game>,
  details: DetailIndex,
  input: RuleInput,
  dryRun = false
): { result: MutationResult; report: RunReport | null } {
  const tag = store.tags.find((t) => t.id === input.tagId)
  if (!tag) return { result: { ok: false, reason: 'That tag is not in the file any more.' }, report: null }
  if (!dryRun) {
    if (store.rules.length >= MAX_RULES) return { result: { ok: false, reason: `There can be at most ${MAX_RULES} rules.` }, report: null }
    if (store.rules.some((r) => r.tagId === input.tagId && r.field === input.field && r.value === input.value)) {
      return { result: { ok: false, reason: 'That rule is already saved.' }, report: null }
    }
  }
  const report = applyRules(store, games, details, [input])
  const over = checkedCount(store)
  if (over) return { result: over, report: null }
  if (!dryRun) {
    store.rules.push({ id: newRuleId(store), tagId: input.tagId, field: input.field, value: input.value, extra: {} })
  }
  const ledger: Ledger = {
    action: 'settings',
    title: `${dryRun ? 'Tagged' : 'Saved a rule and tagged'} ${report.changed.length} ${report.changed.length === 1 ? 'game' : 'games'}: ${describe(input, tag.name)}`,
    items: itemsFor(report.changed, games)
  }
  return { result: { ok: true, ledger }, report }
}

/** Runs every saved rule again. Only adds. Nothing a person set by hand is removed. */
export function runAllRules(store: TagStore, games: Map<string, Game>, details: DetailIndex): { result: MutationResult; report: RunReport } {
  const inputs: RuleInput[] = store.rules.map((r) => ({ tagId: r.tagId, field: r.field, value: r.value }))
  const report = applyRules(store, games, details, inputs)
  const over = checkedCount(store)
  if (over) return { result: over, report }
  if (report.changed.length === 0) return { result: { ok: false, reason: 'Nothing would change.' }, report }
  return {
    result: {
      ok: true,
      ledger: {
        action: 'settings',
        title: `Ran ${inputs.length} ${inputs.length === 1 ? 'rule' : 'rules'} again: tagged ${report.changed.length} ${report.changed.length === 1 ? 'game' : 'games'}`,
        items: itemsFor(report.changed, games)
      }
    },
    report
  }
}

/** Removes a saved rule. The tags it gave stay on the games. Only the rule goes. */
export function deleteRule(store: TagStore, ruleId: string): MutationResult {
  const rule = store.rules.find((r) => r.id === ruleId)
  if (!rule) return { ok: false, reason: 'That rule is not in the file any more.' }
  store.rules = store.rules.filter((r) => r.id !== ruleId)
  const tag = store.tags.find((t) => t.id === rule.tagId)
  return {
    ok: true,
    ledger: {
      action: 'settings',
      title: `Deleted a rule: ${describe(rule, tag?.name ?? rule.tagId)}. The tags it gave stay on the games.`,
      items: []
    }
  }
}

function newRuleId(store: TagStore): string {
  for (;;) {
    const id = `r${randomBytes(4).toString('hex')}`
    if (!store.rules.some((r) => r.id === id)) return id
  }
}
