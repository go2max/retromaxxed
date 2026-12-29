/**
 * Filled-in values for the save pages (adding, bringing over, sharing, converting, restoring): which game a save belongs
 * to, the format it needs, and which copy is newer. Pure: the caller passes the games, the pairs and the times, so the
 * tests can use made-up data. Rules for both ways are in docs/maintainers/filling-in.md.
 *
 * Every result is one of:
 *   filled   the app can tell, and says why. The person can change it.
 *   ask      the app can't tell. It shows what it found and asks.
 *   unknown  no data says it. It stays unknown: nothing is guessed.
 * A save that has data is never replaced by this code. `saveTargetFree` refuses any name that is already taken.
 */

import { titleKey } from './same-title'

export type Fill<T> =
  | { kind: 'filled'; value: T; reason: string }
  | { kind: 'ask'; reason: string }
  | { kind: 'unknown'; reason: string }

/** Earliest save time the app trusts. Handhelds without a clock often read 1970 or 2000 after a reset. */
export const CLOCK_EARLIEST_MS = Date.UTC(2000, 0, 1)
/** How far in the future a save time may be. More than this is a wrong clock. */
export const CLOCK_FUTURE_SLACK_MS = 24 * 60 * 60 * 1000
/** Two saves closer than this are "about the same time": the app does not call one newer. */
export const SAME_TIME_MS = 60 * 1000

export interface GameRef {
  id: string
  fileName: string
}

/** Finds the one game a save belongs to. Only an exact match on the name (without tags) is filled in. */
export function matchSaveToGame(saveName: string, games: GameRef[]): Fill<GameRef> {
  const key = titleKey(saveName)
  const hits = games.filter((game) => titleKey(game.fileName) === key)
  const names = [...new Set(hits.map((hit) => hit.fileName))]
  if (hits.length === 1) {
    return {
      kind: 'filled',
      value: hits[0]!,
      reason: `Only one game in this folder has the name ${hits[0]!.fileName}, the same as the save.`
    }
  }
  if (hits.length === 0) {
    return { kind: 'ask', reason: 'No game in this folder has this name. Pick the game this save belongs to.' }
  }
  if (names.length > 1) {
    return {
      kind: 'ask',
      reason: `The same game is in this folder under two names: ${names.join(' and ')}. Pick the one this save belongs to.`
    }
  }
  return { kind: 'ask', reason: 'More than one game has this name. Pick the one this save belongs to.' }
}

/** One row of data/save-pairs.json, as much as the format check needs. */
export interface FormatPair {
  folder: string
  extensions: string[]
  how: string
  source: string
}

/** The format a save needs, from the pairs data only. A console or extension not listed stays unknown. */
export function formatFor(consoleFolder: string, saveName: string, pairs: FormatPair[]): Fill<{ extension: string }> {
  const lower = saveName.toLowerCase()
  const pair = pairs.find((p) => p.folder === consoleFolder)
  if (!pair) {
    return { kind: 'unknown', reason: `No save format is listed for ${consoleFolder} in data/save-pairs.json, so the format stays unknown.` }
  }
  const extension = pair.extensions.find((ext) => lower.endsWith(ext.toLowerCase()))
  if (!extension) {
    return {
      kind: 'unknown',
      reason: `This file's ending is not one of ${pair.extensions.join(', ')} for ${consoleFolder}, so the format stays unknown.`
    }
  }
  return {
    kind: 'filled',
    value: { extension },
    reason: `Saves for ${consoleFolder} use ${pair.extensions.join(' or ')} (${pair.how} Source: ${pair.source}).`
  }
}

/** A save time from the card, or null when the copy has no save. */
export interface SaveTime {
  fileName: string
  savedAt: number | null
  /** 'computer' when the date was taken from this computer's clock; 'handheld' when it is the handheld's own date. */
  clock: 'computer' | 'handheld'
}

function plainDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 16).replace('T', ' ') + ' UTC'
}

/**
 * A date is trusted when it is from this computer, or when a handheld date is later than the newest date that proves the
 * handheld's clock was right (`clockProof`, such as the app's own clock record on the card). A handheld date can look
 * plausible and still be years off, so a plausible date alone is not enough.
 */
function trusted(save: SaveTime, ms: number, nowMs: number, clockProof: number | null): boolean {
  if (!Number.isFinite(ms) || ms < CLOCK_EARLIEST_MS || ms > nowMs + CLOCK_FUTURE_SLACK_MS) return false
  if (save.clock === 'computer') return true
  return clockProof !== null && ms > clockProof
}

/**
 * Which copy has the newer save. Said only when both dates can be trusted. With a wrong or missing date the app shows
 * both dates and asks; it never calls one newer by a guess.
 */
export function newerCopy(a: SaveTime, b: SaveTime, nowMs: number, clockProof: number | null = null): Fill<string> {
  if (a.savedAt === null && b.savedAt === null) {
    return { kind: 'unknown', reason: 'Neither copy has a save, so there is no newer one.' }
  }
  if (a.savedAt === null || b.savedAt === null) {
    const withSave = a.savedAt === null ? b : a
    return {
      kind: 'filled',
      value: withSave.fileName,
      reason: `Only ${withSave.fileName} has a save, so it is the one to keep.`
    }
  }
  if (!trusted(a, a.savedAt, nowMs, clockProof) || !trusted(b, b.savedAt, nowMs, clockProof)) {
    return {
      kind: 'ask',
      reason: `The handheld's clock may be wrong: ${a.fileName} is dated ${plainDate(a.savedAt)} and ${b.fileName} ${plainDate(b.savedAt)}. Check both and pick.`
    }
  }
  if (Math.abs(a.savedAt - b.savedAt) < SAME_TIME_MS) {
    return { kind: 'ask', reason: 'Both saves were made at about the same time. Pick the one to keep.' }
  }
  const newer = a.savedAt > b.savedAt ? a : b
  return {
    kind: 'filled',
    value: newer.fileName,
    reason: `The dates on the card say ${newer.fileName} is newer (${plainDate(newer.savedAt!)}). Handheld clocks can be wrong, so check before you choose.`
  }
}

/** Refuses any name that is already taken. The old save is always kept; nothing is replaced. */
export function saveTargetFree(existing: { bytes: number } | null): { ok: true } | { ok: false; reason: string } {
  if (existing === null) return { ok: true }
  return {
    ok: false,
    reason: 'A file is already at this name. It is kept, and nothing is replaced. Choose another name.'
  }
}

/** A value the person may change. `typed` is what they typed, and it always wins over a filled value. */
export interface FillState<T> {
  /** Card and game this fill belongs to. When it changes, the person's choice is cleared. */
  key: string
  typed: T | null
}

/**
 * Keeps the person's choice while the card and game stay the same. Any change of key (a different game or card) clears
 * the choice and uses the new fill.
 */
export function shownValue<T>(prev: FillState<T> | null, key: string, filled: T | null): { state: FillState<T>; shown: T | null } {
  if (prev === null || prev.key !== key) {
    return { state: { key, typed: null }, shown: filled }
  }
  const shown = prev.typed !== null ? prev.typed : filled
  return { state: prev, shown }
}
