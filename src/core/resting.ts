import { scanGameList, type GameListEntry } from './gamelist-edit'
import { CLOCK_FLOOR_MS } from './clock-match'
import { parseListDate } from './last-played'

/*
 * "Let games rest" (issue #357, part 2). Pure parts: the exact <game> block of one game in gamelist.xml, the record
 * kept on the computer beside a resting game, and the rule for suggesting games. Nothing here reads or writes a file.
 *
 * A record is read back as untrusted text: size limits, a strict shape, and a block that must hold exactly one
 * <game> element for the one file it names. A record that fails any check is shown as damaged, never used.
 */

export const RECORD_FORMAT = 1
/** Most bytes a record file may have. A record is small: a name, a checksum and one <game> block. */
export const MAX_RECORD_BYTES = 128 * 1024
/** Most bytes one <game> block may have. Longer blocks are not moved. */
export const MAX_BLOCK_BYTES = 64 * 1024
/** Days without a play before a game is suggested. Suggestions only come from trusted play dates. */
export const SUGGEST_AFTER_DAYS = 365
/** Fewest games with a play date before any suggestion is made. */
export const SUGGEST_MIN_DATED = 5

export interface RestRecord {
  format: number
  /** Console folder on the card, such as "gba". */
  console: string
  /** The game file's name, as on the card. */
  name: string
  bytes: number
  /** Lower-case hex SHA-256 of the game file, computed from the card and checked on the computer. */
  sha256: string
  /** The gamelist.xml the block came from, as "console/gamelist.xml". */
  list: string
  /** The exact <game> element text that was taken out of the list. */
  block: string
  restedAt: string
}

export type BlockFind = { ok: true; entry: GameListEntry; block: string } | { ok: false; reason: string }

/** The one <game> element whose <path> is "./name". None or two is a refusal, never a guess. */
export function findGameBlock(text: string, name: string): BlockFind {
  const hits = scanGameList(text).filter((e) => e.path === name)
  if (hits.length === 0) return { ok: false, reason: 'is not in the game list' }
  if (hits.length > 1) return { ok: false, reason: 'is in the game list more than once' }
  const entry = hits[0]!
  const block = text.slice(entry.start, entry.end)
  if (block.length > MAX_BLOCK_BYTES) return { ok: false, reason: 'has an entry too long to move' }
  return { ok: true, entry, block }
}

/** The list text with the given <game> elements taken out. Spans must not overlap. */
export function removeBlocks(text: string, entries: GameListEntry[]): string {
  const sorted = [...entries].sort((a, b) => b.start - a.start)
  let out = text
  const tail = /[ \t]*(?:\r?\n|$)/y
  for (const e of sorted) {
    let from = e.start
    let to = e.end
    // A block alone on its line takes its indent and its line break too, so no line of spaces is left behind.
    const lineStart = text.lastIndexOf('\n', from - 1) + 1
    tail.lastIndex = to
    const rest = tail.exec(text)
    if (/^[ \t]*$/.test(text.slice(lineStart, from)) && rest) {
      from = lineStart
      to += rest[0].length
    }
    out = out.slice(0, from) + out.slice(to)
  }
  return out
}

/** The list text with one <game> block added before </gameList>. Null when the list has no closing tag. */
export function addBlock(text: string, block: string): string | null {
  const at = text.lastIndexOf('</gameList>')
  if (at < 0) return null
  return `${text.slice(0, at)}  ${block}\n${text.slice(at)}`
}

const CONSOLE = /^[a-z0-9_.-]{1,64}$/
const SHA = /^[0-9a-f]{64}$/

/** A record's file name on the computer: a hash of its card path, so no card name is used as a file name. */
export function recordFileName(cardPathSha256: string): string {
  if (!SHA.test(cardPathSha256)) throw new Error('not a checksum')
  return `${cardPathSha256.slice(0, 32)}.json`
}

/** Strict read of one record. Anything not exactly right is refused with a reason. */
export function readRecord(raw: string): { ok: true; record: RestRecord } | { ok: false; reason: string } {
  if (Buffer.byteLength(raw, 'utf8') > MAX_RECORD_BYTES) return { ok: false, reason: 'too big' }
  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch {
    return { ok: false, reason: 'not readable' }
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return { ok: false, reason: 'wrong shape' }
  const r = data as Record<string, unknown>
  const keys = ['format', 'console', 'name', 'bytes', 'sha256', 'list', 'block', 'restedAt']
  if (Object.keys(r).sort().join(',') !== [...keys].sort().join(',')) return { ok: false, reason: 'wrong fields' }
  if (r.format !== RECORD_FORMAT) return { ok: false, reason: 'other format' }
  if (typeof r.console !== 'string' || !CONSOLE.test(r.console)) return { ok: false, reason: 'bad console' }
  if (typeof r.name !== 'string' || !safeName(r.name)) return { ok: false, reason: 'bad name' }
  if (typeof r.bytes !== 'number' || !Number.isSafeInteger(r.bytes) || r.bytes < 0) return { ok: false, reason: 'bad size' }
  if (typeof r.sha256 !== 'string' || !SHA.test(r.sha256)) return { ok: false, reason: 'bad checksum' }
  if (r.list !== `${r.console}/gamelist.xml`) return { ok: false, reason: 'list is not the console\'s own' }
  if (typeof r.restedAt !== 'string' || r.restedAt.length > 40) return { ok: false, reason: 'bad date' }
  if (typeof r.block !== 'string' || r.block.length > MAX_BLOCK_BYTES) return { ok: false, reason: 'bad entry' }
  const block = r.block
  if (!block.startsWith('<game') || !block.endsWith('</game>')) return { ok: false, reason: 'bad entry' }
  if (block.split('<game').length !== 2 || block.split('</game>').length !== 2) return { ok: false, reason: 'bad entry' }
  if (!block.includes(`<path>./${r.name}</path>`)) return { ok: false, reason: 'entry is for another file' }
  if (/<!\[CDATA\[|<!DOCTYPE|<\?xml/i.test(block)) return { ok: false, reason: 'bad entry' }
  return {
    ok: true,
    record: {
      format: RECORD_FORMAT,
      console: r.console,
      name: r.name,
      bytes: r.bytes,
      sha256: r.sha256,
      list: r.list,
      block,
      restedAt: r.restedAt
    }
  }
}

/** A game file name the card and computer both accept: no separators, no control characters, not "." or "..". */
export function safeName(name: string): boolean {
  if (name.length === 0 || name.length > 200) return false
  if (name === '.' || name === '..') return false
  if (/[\\/\u0000-\u001f<>:"|?*]/.test(name)) return false
  return !name.endsWith('.') && !name.endsWith(' ')
}

export interface PlayedGame {
  /** The game's list path, as written. */
  name: string
  /** The last play, read from the list's <lastplayed> tag, or null when there is none. */
  lastPlayed: string | null
}

/**
 * Games to suggest for resting. Only when the play dates can be trusted: the handheld's clock agrees with this
 * computer (the Play tab's check), enough games have a date, every date is a real date, after the app's earliest
 * trusted date, and not after `now`. Otherwise nothing is suggested and the
 * reason says why. A suggestion is never a choice: the person still ticks each game.
 */
export function suggestRest(games: PlayedGame[], now: number, clockAgrees: boolean): { names: string[]; why: string } {
  // The same clock check the Play tab uses (handheldClockAgrees in play.ts). When it does not agree, no dates are trusted.
  if (!clockAgrees) return { names: [], why: "The handheld's clock does not agree with this computer, so nothing is suggested." }
  const dated: { name: string; ms: number }[] = []
  for (const g of games) {
    if (g.lastPlayed === null || g.lastPlayed.trim() === '') continue
    const secs = parseListDate(g.lastPlayed)
    if (secs === null) return { names: [], why: 'Some play dates are not readable, so nothing is suggested.' }
    const ms = secs * 1000
    if (ms < CLOCK_FLOOR_MS || ms > now + 24 * 3600 * 1000) {
      return { names: [], why: 'Some play dates are not believable (the handheld clock may be wrong), so nothing is suggested.' }
    }
    dated.push({ name: g.name, ms })
  }
  if (dated.length < SUGGEST_MIN_DATED) return { names: [], why: 'Too few games have a play date, so nothing is suggested.' }
  const cutoff = now - SUGGEST_AFTER_DAYS * 24 * 3600 * 1000
  return { names: dated.filter((d) => d.ms < cutoff).map((d) => d.name), why: '' }
}
