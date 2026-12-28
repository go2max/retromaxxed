import { consoleInfo } from './consoles'

/**
 * Shared by the window and the app's screen: labels, ratings, the result type and the text the Add a result form makes.
 * No data loading here, so the screen does not bundle the guide.
 */

export const RATINGS = ['full-speed', 'playable', 'poor', 'does-not-start'] as const
export type Rating = (typeof RATINGS)[number]

/** Short labels for the screen. */
export const RATING_LABEL: Record<Rating, string> = {
  'full-speed': 'Full speed',
  playable: 'Playable',
  poor: 'Poor',
  'does-not-start': 'Does not start'
}

/** What each rating means, in plain words. Also printed in docs/compatibility-guide.md. */
export const RATING_MEANING: Record<Rating, string> = {
  'full-speed': 'The game runs at full speed. Picture and sound keep up, with no slowdown you would notice.',
  playable: 'The game can be played all the way through, but with slowdown, glitches or sound problems you notice.',
  poor: 'The game runs very slowly or breaks often. It is hard to play, even if it can be finished.',
  'does-not-start': 'The game does not start, or it closes before the first screen.'
}

export const NOT_TESTED = 'Not tested yet'
/** Shown above a result whose name is only similar to the game's name. */
export const PROBABLY_THIS_GAME = 'Probably this game'
/** Two sentences shown when the guide holds no results yet. */
export const EMPTY_GUIDE_TEXT =
  'This guide lists how well games run on RK3326 handhelds, and which settings helped. To add a result, press Add a result, copy the text it makes, and send it as a pull request or an issue.'

/** One result. Every field is required except note and licence. */
export interface GuideEntry {
  game: string
  console: string
  rating: Rating
  emulator: string
  /** "" for an emulator that runs on its own, without a core. */
  core: string
  settings: string[]
  /** The system name and version the game ran on, such as "ArkOS 6.0". */
  system: string
  /** The handheld model or board. Must be an RK3326 device. */
  board: string
  /** A name or handle. */
  tester: string
  /** ISO date, YYYY-MM-DD. */
  date: string
  /** "Own test" for a result someone tested, otherwise where it came from (a link). */
  source: string
  /** Required when the source is not "Own test": the licence that lets the data be reused. */
  licence?: string
  note?: string
}

export const OWN_TEST = 'Own test'

const LIMITS = { game: 200, short: 120, long: 1000, settingCount: 20, settingLength: 200 } as const
const FIELDS = ['game', 'console', 'rating', 'emulator', 'core', 'settings', 'system', 'board', 'tester', 'date', 'source'] as const
const DATE = /^\d{4}-\d{2}-\d{2}$/

/**
 * Checks one entry. Returns plain sentences, one per problem, and none when the entry is fine.
 * `fileConsole` is the folder named by the file, so an entry can't sit in the wrong file.
 */
export function entryProblems(value: unknown, fileConsole?: string): string[] {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return ['the entry is not an object']
  const entry = value as Record<string, unknown>
  const problems: string[] = []
  const known = new Set<string>([...FIELDS, 'licence', 'note'])
  for (const key of Object.keys(entry)) if (!known.has(key)) problems.push(`unknown field "${key}"`)
  for (const field of FIELDS) if (entry[field] === undefined) problems.push(`"${field}" is missing`)

  const text = (field: string, max: number) => {
    const v = entry[field]
    if (v === undefined) return
    if (typeof v !== 'string' || v.trim() === '') problems.push(`"${field}" must be text, not empty`)
    else if (v.length > max) problems.push(`"${field}" is longer than ${max} characters`)
  }
  text('game', LIMITS.game)
  text('emulator', LIMITS.short)
  if (entry.core !== '') text('core', LIMITS.short)
  text('system', LIMITS.short)
  text('board', LIMITS.short)
  text('tester', LIMITS.short)
  text('source', LIMITS.long)
  if (entry.licence !== undefined) text('licence', LIMITS.long)
  if (entry.note !== undefined) text('note', LIMITS.long)

  if (typeof entry.console !== 'string' || !consoleInfo(entry.console) || entry.console !== entry.console.toLowerCase()) {
    problems.push(`"console" must be a console folder we know, in lower case, such as "n64"`)
  } else if (fileConsole !== undefined && entry.console !== fileConsole) {
    problems.push(`"console" is "${entry.console}" but the file is for "${fileConsole}"`)
  }

  if (!(RATINGS as readonly string[]).includes(entry.rating as string)) {
    problems.push(`"rating" must be one of ${RATINGS.join(', ')}`)
  }

  if (!Array.isArray(entry.settings)) {
    problems.push('"settings" must be a list of text (it can be empty)')
  } else {
    if (entry.settings.length > LIMITS.settingCount) problems.push(`"settings" has more than ${LIMITS.settingCount} items`)
    if (entry.settings.some((s) => typeof s !== 'string' || s.trim() === '' || s.length > LIMITS.settingLength)) {
      problems.push(`each "settings" item must be text of 1 to ${LIMITS.settingLength} characters`)
    }
  }

  if (typeof entry.date !== 'string' || !DATE.test(entry.date) || Number.isNaN(Date.parse(entry.date))) {
    problems.push('"date" must be a real date as YYYY-MM-DD, such as 2026-03-14')
  } else if (new Date(entry.date).toISOString().slice(0, 10) !== entry.date) {
    problems.push('"date" must be a real date as YYYY-MM-DD, such as 2026-03-14')
  }

  if (typeof entry.source === 'string' && entry.source !== OWN_TEST && typeof entry.licence !== 'string') {
    problems.push('"licence" is needed when "source" is not "Own test", so the data can be reused')
  }
  return problems
}

/** Checks a whole file's contents: it must be a list of entries. Each problem names the file and the entry. */
export function fileProblems(fileName: string, data: unknown): string[] {
  const base = fileName.replace(/\.json$/i, '')
  const where = `data/compatibility/${fileName}`
  if (!Array.isArray(data)) return [`${where}: the file must hold a list of entries, in [ ]`]
  const problems: string[] = []
  if (!consoleInfo(base) || base !== base.toLowerCase()) {
    problems.push(`${where}: the file name must be a console folder we know, in lower case, such as "n64.json"`)
  }
  data.forEach((entry, i) => {
    const label = `${where}, entry ${i + 1}${typeof entry === 'object' && entry && typeof (entry as GuideEntry).game === 'string' ? ` (${(entry as GuideEntry).game})` : ''}`
    for (const problem of entryProblems(entry, base)) problems.push(`${label}: ${problem}`)
  })
  return problems
}


/**
 * The ready-to-paste text the Add a result form makes. It holds only the game the person tested,
 * never other games, the card's name or any computer path.
 */
export function resultText(input: {
  game: string
  console: string
  rating: Rating
  emulator: string
  core: string
  settings: string[]
  system: string
  board: string
  tester: string
  date: string
  note: string
}): string {
  const entry: GuideEntry = {
    game: input.game.trim(),
    console: input.console,
    rating: input.rating,
    emulator: input.emulator.trim(),
    core: input.core.trim(),
    settings: input.settings.map((s) => s.trim()).filter((s) => s !== ''),
    system: input.system.trim(),
    board: input.board.trim(),
    tester: input.tester.trim() || 'Anonymous',
    date: input.date,
    source: OWN_TEST
  }
  if (input.note.trim()) entry.note = input.note.trim()
  const json = JSON.stringify(entry, null, 2)
  return [
    `Compatibility result for ${entry.game} (${entry.console})`,
    '',
    `Please add this entry to data/compatibility/${entry.console}.json, inside the list:`,
    '',
    json,
    ''
  ].join('\n')
}
