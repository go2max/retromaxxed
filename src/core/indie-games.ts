/*
 * Indie games (#302): open-source games their developers give to the library. Pure rules only. Nothing here goes
 * online, reads a card or writes a file. The robot and the app both use these rules.
 *
 * A game is only listed when every check passes. Anything a robot can't know (is it really complete, really theirs,
 * does it show an advert) needs a tester who has played it. Until the library address is set, nothing is on.
 */

/** Consoles the first version takes: each runs inside an emulator and can't reach the rest of the handheld. */
export const INDIE_CONSOLES = ['Game Boy', 'Game Boy Color', 'Game Boy Advance', 'NES', 'Mega Drive'] as const
export type IndieConsole = (typeof INDIE_CONSOLES)[number]

/** Upper size limit per console, in bytes. A file over it is refused before anything else is read. */
export const INDIE_MAX_BYTES: Record<IndieConsole, number> = {
  'Game Boy': 8 * 1024 * 1024,
  'Game Boy Color': 8 * 1024 * 1024,
  'Game Boy Advance': 32 * 1024 * 1024,
  NES: 4 * 1024 * 1024,
  'Mega Drive': 8 * 1024 * 1024
}

/** Open licences the form accepts, by SPDX identifier. Code, pictures and sound must each be open. */
export const OPEN_LICENCES: readonly string[] = [
  'MIT', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'ISC', 'Zlib', 'MPL-2.0',
  'GPL-2.0-only', 'GPL-2.0-or-later', 'GPL-3.0-only', 'GPL-3.0-or-later', 'LGPL-3.0-or-later', 'CC0-1.0', 'Unlicense'
]

/** Titles of commercial games. A title that matches (ignoring case, spaces and punctuation) is refused. Maintainers extend it. */
export const KNOWN_COMMERCIAL_TITLES: readonly string[] = [
  'Pokemon Red', 'Pokemon Blue', 'Pokemon Gold', 'Pokemon Silver', 'Pokemon Crystal', 'Pokemon Ruby', 'Pokemon Sapphire',
  'Pokemon Emerald', 'Super Mario Bros', 'The Legend of Zelda', 'Tetris', 'Sonic the Hedgehog', 'Mario Kart'
]

export type IndieRefusal =
  | 'form' | 'console' | 'licence' | 'source' | 'statements' | 'size' | 'type' | 'header'
  | 'duplicate' | 'commercial' | 'owner' | 'virus'

export const INDIE_REFUSAL_TEXT: Record<IndieRefusal, string> = {
  form: 'Something on the form is missing or not right. Fill every box and try again.',
  console: 'That console is not taken yet.',
  licence: 'The licence is not an open one from the list. Code, pictures and sound must each be open.',
  source: 'The source link must be a public GitHub repository, with its address in the form https://github.com/owner/name.',
  statements: 'All four statements must be ticked: mine, open, complete and no ads.',
  size: 'The file is bigger than this console allows.',
  type: 'The file is not the kind of game file this console uses.',
  header: 'The file is damaged or is not a game for this console. The header does not match.',
  duplicate: 'This exact file is already in the library.',
  commercial: 'This looks like a commercial game, so it is not accepted.',
  owner: 'The account that sent it does not own or look after the source. A maintainer will ask.',
  virus: 'A virus scanner has reported this file, so it is refused.'
}

export interface IndieForm {
  console: string
  title: string
  players: number
  licence: string
  source: string
  statementsTicked: { mine: boolean; open: boolean; complete: boolean; noAds: boolean }
}

/** Checks the form's plain values. Returns the first refusal, or null. */
export function checkIndieForm(form: IndieForm): IndieRefusal | null {
  if (!(INDIE_CONSOLES as readonly string[]).includes(form.console)) return 'console'
  if (typeof form.title !== 'string' || form.title.trim().length < 1 || form.title.length > 200) return 'form'
  if (!Number.isInteger(form.players) || form.players < 1 || form.players > 16) return 'form'
  if (!OPEN_LICENCES.includes(form.licence)) return 'licence'
  if (!/^https:\/\/github\.com\/[A-Za-z0-9_.-]{1,39}\/[A-Za-z0-9_.-]{1,100}$/.test(form.source)) return 'source'
  const s = form.statementsTicked
  if (!s.mine || !s.open || !s.complete || !s.noAds) return 'statements'
  return null
}

export interface IndieFileFacts {
  console: IndieConsole
  bytes: number
  /** The first bytes of the file (at least 0x200 when the file is that big). */
  head: Uint8Array
  /** The whole file, for the checks that look further in. */
  whole: Uint8Array
}

/** Checks a game file's size, kind and header for its console. Returns the first refusal, or null. */
export function checkIndieFile(f: IndieFileFacts): IndieRefusal | null {
  if (!Number.isSafeInteger(f.bytes) || f.bytes < 1) return 'type'
  if (f.bytes > INDIE_MAX_BYTES[f.console]) return 'size'
  if (f.whole.length !== f.bytes) return 'header'
  const at = (i: number) => f.whole[i] ?? -1
  switch (f.console) {
    case 'NES':
      return f.whole[0] === 0x4e && f.whole[1] === 0x45 && f.whole[2] === 0x53 && f.whole[3] === 0x1a ? null : 'type'
    case 'Mega Drive': {
      const sega = [0x53, 0x45, 0x47, 0x41] // "SEGA" at 0x100
      return f.bytes >= 0x200 && sega.every((b, i) => at(0x100 + i) === b) ? null : 'type'
    }
    case 'Game Boy':
    case 'Game Boy Color': {
      if (f.bytes < 0x150) return 'type'
      // Header checksum at 0x14D: x = x - byte - 1 over 0x134..0x14C, mod 256.
      let x = 0
      for (let i = 0x134; i <= 0x14c; i++) x = (x - at(i) - 1) & 0xff
      return x === at(0x14d) ? null : 'header'
    }
    case 'Game Boy Advance': {
      if (f.bytes < 0xc0) return 'type'
      // Fixed value 0x96 at 0xB2, and a complement check at 0xBD over 0xA0..0xBC.
      if (at(0xb2) !== 0x96) return 'header'
      let sum = 0
      for (let i = 0xa0; i <= 0xbc; i++) sum = (sum + at(i)) & 0xff
      return ((-(sum + 0x19)) & 0xff) === at(0xbd) ? null : 'header'
    }
  }
}

/** The same file, by SHA-256, already listed. Compares lower-case hex only. */
export function isDuplicate(sha256: string, listed: readonly string[]): boolean {
  return listed.includes(sha256)
}

/** A title that matches a known commercial game once case, spaces and punctuation are ignored. */
export function looksCommercial(title: string, list: readonly string[] = KNOWN_COMMERCIAL_TITLES): boolean {
  const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '')
  const t = key(title)
  return list.some((known) => key(known) === t)
}

/**
 * Does the account that sent the form own or look after the source? The owner part of the source address must be
 * the account's own login, or a maintainer has said yes. A mismatch asks a person; it does not refuse by itself.
 */
export function ownsSource(login: string, source: string, maintainerSaidYes = false): 'owner' | 'ask' {
  if (maintainerSaidYes) return 'owner'
  const owner = /^https:\/\/github\.com\/([^/]+)\//.exec(source)?.[1]
  return owner !== undefined && owner.toLowerCase() === login.toLowerCase() ? 'owner' : 'ask'
}

/* ---------- Indie testers ---------- */

export const TESTERS_NEEDED = 2
export const TESTER_MIN_ACCOUNT_DAYS = 90
export const TESTER_MIN_MINUTES = 20
/** Hours after a game is ready for testers: a reminder to testers, a reminder to maintainers, then the wait goes on. */
export const TESTER_REMIND_HOURS = 12
export const MAINTAINER_REMIND_HOURS = 48
export const TESTER_GIVE_UP_HOURS = 72

export interface TesterMarks {
  login: string
  accountDays: number
  isDeveloper: boolean
  minutesPlayed: number
  starts: boolean
  complete: boolean
  /** Adverts, demo screens or a purchase prompt were seen. */
  advertOrDemo: boolean
  /** It looks like somebody else's game. */
  looksStolen: boolean
  crashed: string
  fun: boolean
  notes: string
}

export type TesterVerdict = 'waiting' | 'passed' | 'stopped-for-maintainer'

/** Only a tester who is not the developer, has an account older than 90 days and played 20 minutes counts. */
export function countsAsTester(m: TesterMarks): boolean {
  return !m.isDeveloper && m.accountDays >= TESTER_MIN_ACCOUNT_DAYS && m.minutesPlayed >= TESTER_MIN_MINUTES
}

/** Two counted testers say yes. Any advert, demo or "stolen" mark stops it for a maintainer. */
export function testerVerdict(marks: readonly TesterMarks[]): TesterVerdict {
  if (marks.some((m) => m.advertOrDemo || m.looksStolen)) return 'stopped-for-maintainer'
  const yes = marks.filter((m) => countsAsTester(m) && m.starts && m.complete).length
  const logins = new Set(marks.filter((m) => countsAsTester(m) && m.starts && m.complete).map((m) => m.login.toLowerCase()))
  return yes >= TESTERS_NEEDED && logins.size >= TESTERS_NEEDED ? 'passed' : 'waiting'
}

/** When the next nudge is due, given hours since the game became ready. Never gives up silently. */
export function nextNudge(hoursWaiting: number): 'none' | 'remind-testers' | 'remind-maintainers' | 'tell-developer-still-waiting' {
  if (hoursWaiting >= TESTER_GIVE_UP_HOURS) return 'tell-developer-still-waiting'
  if (hoursWaiting >= MAINTAINER_REMIND_HOURS) return 'remind-maintainers'
  if (hoursWaiting >= TESTER_REMIND_HOURS) return 'remind-testers'
  return 'none'
}

/* ---------- Weekly check ---------- */

export interface WeeklyFacts {
  sha256Matches: boolean
  virusMalicious: number
  sourceGone: boolean
  licenceGone: boolean
  textHits: string[]
  reportsFromDifferentPlayers: number
}

export type WeeklyAction = 'hide-virus' | 'hide-source-gone' | 'ask-licence' | 'ask-text-hit' | 'hide-until-looked-at' | 'hide-reports' | 'keep'

/** What the weekly check does with one game. Hides, or asks a person. Never removes by itself. */
export function weeklyActions(f: WeeklyFacts): WeeklyAction[] {
  const out: WeeklyAction[] = []
  if (!f.sha256Matches) out.push('hide-until-looked-at')
  if (f.virusMalicious > 0) out.push('hide-virus')
  if (f.sourceGone) out.push('hide-source-gone')
  if (f.licenceGone) out.push('ask-licence')
  if (f.textHits.length > 0) out.push('ask-text-hit')
  if (f.reportsFromDifferentPlayers >= 2) out.push('hide-reports')
  return out.length > 0 ? out : ['keep']
}

/** Whether the library address is set. The indie switch stays off and disabled until it is. */
export function indieTestersOpen(repo: string): boolean {
  return repo !== ''
}

/* ---------- Weekly source check: marked after two weeks in a row, never deleted ---------- */

export const SOURCE_GONE_WEEKS_TO_MARK = 2

/** Per game: how many weeks in a row its source has been missing. */
export type SourceMisses = Record<string, number>

/**
 * One weekly run. `gone` lists the games whose source could not be found this week. A game is marked once its source
 * has been missing for two weeks in a row; a source that comes back clears the count. Nothing is deleted here.
 */
export function nextSourceMisses(prev: SourceMisses, gone: readonly string[], present: readonly string[]): { misses: SourceMisses; marked: string[] } {
  const misses: SourceMisses = {}
  for (const id of gone) misses[id] = (prev[id] ?? 0) + 1
  for (const id of present) if (misses[id] !== undefined) delete misses[id]
  const marked = Object.keys(misses).filter((id) => misses[id]! >= SOURCE_GONE_WEEKS_TO_MARK).sort()
  return { misses, marked }
}
