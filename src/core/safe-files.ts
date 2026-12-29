/**
 * Safe Files: what a checksum check can and cannot tell us before a file goes on a card.
 * Pure logic only (no network, no disk). The network side lives in src/main/safe-files-service.ts.
 *
 * Plain words for the person:
 *   - "Nobody reported a problem"   (the check ran and no scanner warned)
 *   - "Not known there"             (the check ran and the file is not in the database; that is NOT the same as safe)
 *   - "3 of 70 scanners warn: don't use it"
 *   - "Couldn't ask"                (no answer: no internet, limit, bad key, server error)
 *   - "Not checked"                 (we never asked)
 * We never say "safe" or "clean" as a promise.
 */

export type Verdict =
  | { kind: 'no-report' }
  | { kind: 'not-known' }
  | { kind: 'warned'; warnings: number; scanners: number }
  | { kind: 'couldnt-ask'; reason: CouldntAskReason }
  | { kind: 'not-checked' }
  | { kind: 'known-good-official' }

export type CouldntAskReason = 'no-internet' | 'limit' | 'bad-key' | 'server' | 'odd-answer' | 'too-slow' | 'stopped'

/** What kind of file it is. Programs get a stricter wait; games may go on and be marked later. */
export type FileKind = 'program' | 'archive' | 'game'

export function verdictWords(v: Verdict): string {
  switch (v.kind) {
    case 'no-report':
      return 'Nobody reported a problem'
    case 'not-known':
      return 'Not known there. That is not the same as safe.'
    case 'warned':
      return `${v.warnings} of ${v.scanners} scanners warn: don't use it`
    case 'couldnt-ask':
      return `Couldn't ask (${couldntAskWords(v.reason)})`
    case 'not-checked':
      return 'Not checked'
    case 'known-good-official':
      return 'Matches the official checksum'
  }
}

export function couldntAskWords(r: CouldntAskReason): string {
  switch (r) {
    case 'no-internet':
      return 'no internet'
    case 'limit':
      return 'free limit reached, it will go on by itself'
    case 'bad-key':
      return 'the key was refused'
    case 'server':
      return 'the service had a problem'
    case 'odd-answer':
      return 'the answer was not one we understand'
    case 'too-slow':
      return 'the answer took too long'
    case 'stopped':
      return 'stopped by you'
  }
}

export type CopyDecision = 'copy' | 'copy-and-mark-later' | 'wait' | 'stop'

/**
 * Whether a file may be copied to the card right now.
 * - A warned file is never copied (the reason is shown).
 * - Known good by official checksum needs no question.
 * - Programs wait until they have a real answer.
 * - Games and archives may go on; a later answer marks them.
 */
export function copyDecision(kind: FileKind, v: Verdict): CopyDecision {
  if (v.kind === 'warned') return 'stop'
  if (v.kind === 'known-good-official') return 'copy'
  if (kind === 'program') {
    return v.kind === 'no-report' || v.kind === 'not-known' ? 'copy' : 'wait'
  }
  if (v.kind === 'no-report' || v.kind === 'not-known') return 'copy'
  return 'copy-and-mark-later'
}

export const SHA256_PATTERN = /^[0-9a-f]{64}$/

export function isSha256(s: unknown): s is string {
  return typeof s === 'string' && SHA256_PATTERN.test(s)
}

/** Free public API limits, from VirusTotal's public docs. Change them here only. */
export const FREE_LIMITS = {
  perMinute: 4,
  perDay: 500,
} as const

export interface RateState {
  /** Timestamps (ms) of the last requests that count toward the per-minute limit. */
  minuteStamps: number[]
  /** Local day key (YYYY-MM-DD) and how many requests were made on it. */
  dayKey: string
  dayCount: number
}

export function emptyRate(now: number): RateState {
  return { minuteStamps: [], dayKey: dayKeyOf(now), dayCount: 0 }
}

export function dayKeyOf(now: number): string {
  const d = new Date(now)
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${m}-${day}`
}

/** Start of the next local day after `now`, in ms. */
export function nextLocalMidnight(now: number): number {
  const d = new Date(now)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime()
}

export type Gate = { ok: true } | { ok: false; resumeAt: number; why: 'minute' | 'day' }

/** Can one more request be made now? Returns when to try again if not. */
export function gate(state: RateState, now: number): Gate {
  if (dayKeyOf(now) !== state.dayKey) {
    return { ok: true }
  }
  if (state.dayCount >= FREE_LIMITS.perDay) {
    return { ok: false, resumeAt: nextLocalMidnight(now), why: 'day' }
  }
  const recent = state.minuteStamps.filter((t) => now - t < 60_000)
  if (recent.length >= FREE_LIMITS.perMinute) {
    const oldest = Math.min(...recent)
    return { ok: false, resumeAt: oldest + 60_000, why: 'minute' }
  }
  return { ok: true }
}

/** Record one request. Returns a new state; the old one is not changed. */
export function record(state: RateState, now: number): RateState {
  const today = dayKeyOf(now)
  const sameDay = today === state.dayKey
  return {
    minuteStamps: [...state.minuteStamps.filter((t) => now - t < 60_000), now],
    dayKey: today,
    dayCount: (sameDay ? state.dayCount : 0) + 1,
  }
}

export type ParsedAnswer =
  | { ok: true; verdict: Verdict }
  | { ok: false; reason: 'odd-answer' }

const MAX_ANSWER_BYTES = 256 * 1024
const MAX_COUNT = 100_000

/**
 * Read a file-report answer strictly. Anything we do not fully understand is "odd-answer",
 * never "fine". `status` is the HTTP status; `body` is the text of the answer.
 */
export function readAnswer(status: number, body: string): ParsedAnswer {
  if (status === 404) return { ok: true, verdict: { kind: 'not-known' } }
  if (status === 401 || status === 403) return { ok: true, verdict: { kind: 'couldnt-ask', reason: 'bad-key' } }
  if (status === 429) return { ok: true, verdict: { kind: 'couldnt-ask', reason: 'limit' } }
  if (status >= 500 && status <= 599) return { ok: true, verdict: { kind: 'couldnt-ask', reason: 'server' } }
  if (status !== 200) return { ok: false, reason: 'odd-answer' }
  if (Buffer.byteLength(body, 'utf8') > MAX_ANSWER_BYTES) return { ok: false, reason: 'odd-answer' }

  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch {
    return { ok: false, reason: 'odd-answer' }
  }
  const stats = (parsed as any)?.data?.attributes?.last_analysis_stats
  if (!stats || typeof stats !== 'object' || Array.isArray(stats)) return { ok: false, reason: 'odd-answer' }
  const fields = ['malicious', 'suspicious', 'harmless', 'undetected'] as const
  const counts = { malicious: 0, suspicious: 0, harmless: 0, undetected: 0 }
  for (const f of fields) {
    const n = stats[f]
    if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0 || n > MAX_COUNT) {
      return { ok: false, reason: 'odd-answer' }
    }
    counts[f] = n
  }
  const scanners = counts.malicious + counts.suspicious + counts.harmless + counts.undetected
  if (scanners === 0) return { ok: false, reason: 'odd-answer' }
  const warnings = counts.malicious + counts.suspicious
  if (warnings > 0) return { ok: true, verdict: { kind: 'warned', warnings, scanners } }
  return { ok: true, verdict: { kind: 'no-report' } }
}
