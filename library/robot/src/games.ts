import type { Code } from './check'

/*
 * Games (#302): the form, the file checks, the tester marks, the take-down and the source check.
 * Pure: no disk, no network. main.ts gives it the files, the GitHub answers and the clock.
 * Everything a stranger wrote is data. It is never put in a reply, a path or a command.
 */

export const GAME_LICENCES = [
  'MIT', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'ISC', 'Zlib', 'MPL-2.0', 'GPL-2.0-only', 'GPL-2.0-or-later',
  'GPL-3.0-only', 'GPL-3.0-or-later', 'LGPL-3.0-or-later', 'CC0-1.0', 'Unlicense'
] as const

const KB = 1024
const MB = 1024 * KB
/** A game's file must be this small at least; anything smaller is not a complete game. */
const MIN_BYTES = 32 * KB

/** The Game Boy header: the logo's first four bytes, and the header checksum at 0x14D. */
function gameBoyHeader(d: Buffer): boolean {
  if (d.length < 0x150) return false
  if (d[0x104] !== 0xce || d[0x105] !== 0xed || d[0x106] !== 0x66 || d[0x107] !== 0x66) return false
  let x = 0
  for (let i = 0x134; i <= 0x14c; i++) x = (x - d[i]! - 1) & 0xff
  return x === d[0x14d]
}

/** The Game Boy Advance header: the fixed byte 0x96 at 0xB2, and the complement check at 0xBD. */
function gbaHeader(d: Buffer): boolean {
  if (d.length < 0xc0 || d[0xb2] !== 0x96) return false
  let s = 0
  for (let i = 0xa0; i <= 0xbc; i++) s = (s + d[i]!) & 0xff
  return ((s + 0x19 + d[0xbd]!) & 0xff) === 0
}

export interface GameConsole {
  /** The console's folder on a card. The library's index lists it by this name, as the app does. */
  folder: string
  /** The file ending the library gives its copy. */
  ext: string
  maxBytes: number
  header: (d: Buffer) => boolean
}

/** The consoles the form offers. The names are the exact dropdown choices in library/issue-template/game.yml. */
export const GAME_CONSOLES: Record<string, GameConsole> = {
  'Game Boy': { folder: 'gb', ext: 'gb', maxBytes: 8 * MB, header: gameBoyHeader },
  'Game Boy Color': { folder: 'gbc', ext: 'gbc', maxBytes: 8 * MB, header: gameBoyHeader },
  'Game Boy Advance': { folder: 'gba', ext: 'gba', maxBytes: 32 * MB, header: gbaHeader },
  NES: { folder: 'nes', ext: 'nes', maxBytes: 4 * MB, header: (d) => d.subarray(0, 4).toString('latin1') === 'NES\x1a' },
  'Mega Drive': { folder: 'megadrive', ext: 'md', maxBytes: 8 * MB, header: (d) => d.length >= 0x104 && d.subarray(0x100, 0x104).toString('latin1') === 'SEGA' }
}

/** A game file's bytes: size for its console, then its header. Returns the reason, or null when it may go on. */
export function gameFileProblem(consoleName: string, data: Buffer): Code | null {
  const c = GAME_CONSOLES[consoleName]
  if (!c) return 'form'
  if (data.length < MIN_BYTES || data.length > c.maxBytes) return 'game-size'
  return c.header(data) ? null : 'game-file'
}

/* ---------- The issue forms, read as plain data ---------- */

const PLAIN_BAD = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/
const LINK_OR_MARKUP = /https?:\/\/|www\.|\]\(|<\s*[a-z/!?]/i

/** True when the text has control characters, a link or markup, or is longer than its limit. */
export function plainTextBad(text: string, max: number): boolean {
  return Array.from(text).length > max || PLAIN_BAD.test(text) || LINK_OR_MARKUP.test(text)
}

/** "### Heading" sections of an issue form. Values are trimmed text only. */
export function sectionsOf(body: string): Map<string, string> {
  const map = new Map<string, string>()
  const parts = body.split(/^### +(.+?)\s*$/m)
  for (let i = 1; i + 1 < parts.length; i += 2) {
    const v = parts[i + 1]!.trim()
    map.set(parts[i]!.trim().toLowerCase(), v === '_No response_' ? '' : v)
  }
  return map
}

/** Owner and repository of a github.com source link, or null. Only the plain https address of a whole repository. */
export function sourceNames(source: string): { owner: string; repo: string } | null {
  const m = /^https:\/\/github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100})$/.exec(source)
  if (!m || m[2] === '.' || m[2] === '..') return null
  return { owner: m[1]!, repo: m[2]! }
}

export interface GameForm {
  console: string
  title: string
  players: number
  licence: string
  source: string
  owner: string
  repo: string
  picture: string
  file: string
}

export function parseGameForm(body: string): { ok: true; form: GameForm } | { ok: false; code: Code } {
  const s = sectionsOf(body)
  const get = (k: string) => s.get(k) ?? ''
  const console = get('console')
  if (!Object.prototype.hasOwnProperty.call(GAME_CONSOLES, console)) return { ok: false, code: 'console' }
  const title = get('game title')
  if (!title || plainTextBad(title, 200)) return { ok: false, code: 'title' }
  const players = get('number of players')
  if (!/^\d{1,2}$/.test(players) || Number(players) < 1 || Number(players) > 16) return { ok: false, code: 'players' }
  const licence = get('licence')
  if (!(GAME_LICENCES as readonly string[]).includes(licence)) return { ok: false, code: 'licence' }
  const source = get('source link')
  const names = sourceNames(source)
  if (!names) return { ok: false, code: 'form' }
  const picture = get('picture link')
  if (picture && !picture.startsWith(`${source}/`)) return { ok: false, code: 'form' }
  if (picture.length > 300) return { ok: false, code: 'form' }
  const file = get('game file')
  if (!file) return { ok: false, code: 'attachment' }
  const boxes = get('statements').match(/^- \[.\]/gm) ?? []
  if (boxes.length < 4 || !boxes.every((b) => /\[[xX]\]/.test(b))) return { ok: false, code: 'statements' }
  if (!/\[[xX]\]/.test(get('malware check'))) return { ok: false, code: 'statements' }
  return {
    ok: true,
    form: { console, title, players: Number(players), licence, source, owner: names.owner, repo: names.repo, picture, file }
  }
}

/** The source repository's answer from GitHub. `status` 404 means gone; any other status that is not 200 is "try later". */
export function sourceProblem(answer: { status: number; body: unknown }, form: GameForm, login: string): Code | 'later' | null {
  if (answer.status === 404) return 'source'
  if (answer.status !== 200) return 'later'
  const b = (answer.body ?? {}) as { private?: unknown; license?: { spdx_id?: unknown }; owner?: { login?: unknown } }
  if (b.private !== false) return 'source'
  if (b.license?.spdx_id !== form.licence) return 'licence'
  if (typeof b.owner?.login !== 'string' || b.owner.login.toLowerCase() !== login.toLowerCase()) return 'owner'
  return null
}

/* ---------- The listed item ---------- */

export type GameState = 'waiting' | 'tested' | 'source-gone'

export interface GameItem {
  id: string
  kind: 'game'
  title: string
  console: string
  file: string
  size: number
  sha256: string
  maker: string
  licence: string
  source: string
  players: number
  state: GameState
  marks: { works: number; problem: number }
  added: string
}

export const GAME_LISTED_TEXT = 'Thank you. Your game is listed and waits for testers. It shows as "not released yet" in the app.'

/** The library's own copy of a game: named by its SHA-256, and the id is the first 16 hex characters of it. */
export function gameItemFor(form: GameForm, bytes: Buffer, sha256: string, login: string, day: string): GameItem {
  return {
    id: sha256.slice(0, 16),
    kind: 'game',
    title: form.title,
    console: GAME_CONSOLES[form.console]!.folder,
    file: `files/games/${sha256}.${GAME_CONSOLES[form.console]!.ext}`,
    size: bytes.length,
    sha256,
    maker: login,
    licence: form.licence,
    source: form.source,
    players: form.players,
    state: 'waiting',
    marks: { works: 0, problem: 0 },
    added: day
  }
}

/* ---------- Tester marks ---------- */

export type MarkResult = 'works' | 'problem'
export interface Vote { result: MarkResult; handheld: string; system: string }
/** state/marks.json: game id, then tester login (lower case) to that tester's latest mark. One mark per account. */
export interface MarkFile { format: 1; byGame: Record<string, Record<string, Vote>> }

/** Counts one mark per account. A tester who marks again replaces their own mark, so it never counts twice. */
export function tally(votes: Record<string, Vote>): { works: number; problem: number } {
  let works = 0
  let problem = 0
  for (const v of Object.values(votes)) {
    if (v.result === 'works') works++
    else problem++
  }
  return { works, problem }
}

/**
 * The state by the rule (#302): "source-gone" while the source is gone. Otherwise "tested" with two "works" marks
 * from different accounts and no open problem; any open problem puts it back to "waiting".
 */
export function gameState(marks: { works: number; problem: number }, sourceGone: boolean): GameState {
  if (sourceGone) return 'source-gone'
  return marks.works >= 2 && marks.problem === 0 ? 'tested' : 'waiting'
}

export function parseMarkForm(body: string): { ok: true; game: string; vote: Vote } | { ok: false; code: Code } {
  const s = sectionsOf(body)
  const game = s.get('game id') ?? ''
  if (!/^[0-9a-f]{16}$/.test(game)) return { ok: false, code: 'mark' }
  const r = (s.get('result') ?? '').toLowerCase()
  if (r !== 'works' && r !== 'problem') return { ok: false, code: 'mark' }
  const handheld = s.get('handheld') ?? ''
  const system = s.get('system') ?? ''
  if (!handheld || plainTextBad(handheld, 80) || !system || plainTextBad(system, 80)) return { ok: false, code: 'mark' }
  return { ok: true, game, vote: { result: r, handheld, system } }
}

export function parseTakedownForm(body: string): { ok: true; game: string } | { ok: false; code: Code } {
  const s = sectionsOf(body)
  const game = s.get('game id') ?? ''
  if (!/^[0-9a-f]{16}$/.test(game)) return { ok: false, code: 'mark' }
  if (!/\[[xX]\]/.test(s.get('confirm') ?? '')) return { ok: false, code: 'form' }
  return { ok: true, game }
}

/* ---------- The source check (weekly) ---------- */

export const SOURCE_GONE_DAYS = 14

function daysBetween(from: string, to: string): number {
  return (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000
}

/**
 * One weekly step for one game's source. "present" clears the gap; "missing" starts or keeps it; "unknown" (GitHub
 * did not answer) changes nothing. Gone only after the source has been missing for two weeks.
 */
export function sourceStep(prev: { missingSince: string | null }, seen: 'present' | 'missing' | 'unknown', today: string): { missingSince: string | null; gone: boolean } {
  if (seen === 'present') return { missingSince: null, gone: false }
  const since = seen === 'missing' ? (prev.missingSince ?? today) : prev.missingSince
  return { missingSince: since, gone: since !== null && daysBetween(since, today) >= SOURCE_GONE_DAYS }
}
