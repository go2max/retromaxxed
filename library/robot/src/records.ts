/*
 * The short private record of refused, stopped and malicious submissions. Only the fields below are ever written.
 * The record lives in a private repository that only maintainers can open, and is deleted after 12 months.
 * Nothing here keeps an e-mail address, an IP address, a device or a location: an extra field is refused.
 */

export const RECORD_KEEP_DAYS = 365

export type RecordResult = 'refused' | 'stopped' | 'malware'

export interface BadRecord {
  account: number
  name: string
  sha256: string
  day: string
  result: RecordResult
  reason: string
}

const FIELDS = ['account', 'name', 'sha256', 'day', 'result', 'reason'] as const
const RESULTS: readonly RecordResult[] = ['refused', 'stopped', 'malware']
const DAY = /^\d{4}-\d{2}-\d{2}$/
const HEX64 = /^[0-9a-f]{64}$/

/** Checks one record and returns only its allowed fields. Throws for anything else, so no extra field is ever kept. */
export function makeRecord(input: Record<string, unknown>): BadRecord {
  const extra = Object.keys(input).filter((k) => !(FIELDS as readonly string[]).includes(k))
  if (extra.length > 0) throw new Error(`This record has a field that is not kept: ${extra.join(', ')}`)
  const { account, name, sha256, day, result, reason } = input as Record<string, unknown>
  if (typeof account !== 'number' || !Number.isSafeInteger(account) || account < 1) throw new Error('The account number is not right.')
  if (typeof name !== 'string' || name.length < 1 || name.length > 39) throw new Error('The account name is not right.')
  if (typeof sha256 !== 'string' || !HEX64.test(sha256)) throw new Error('The checksum is not right.')
  if (typeof day !== 'string' || !DAY.test(day)) throw new Error('The day is not right.')
  if (typeof result !== 'string' || !RESULTS.includes(result as RecordResult)) throw new Error('The result is not right.')
  if (typeof reason !== 'string' || reason.length > 300) throw new Error('The reason is not right.')
  return { account, name, sha256, day, result: result as RecordResult, reason }
}

/** The records still inside the 12 months, for a UTC day (YYYY-MM-DD). Older ones are dropped. */
export function keptRecords(records: BadRecord[], today: string): BadRecord[] {
  const cutoff = new Date(Date.UTC(+today.slice(0, 4), +today.slice(5, 7) - 1, +today.slice(8, 10)) - RECORD_KEEP_DAYS * 86_400_000)
  const floor = cutoff.toISOString().slice(0, 10)
  return records.filter((r) => r.day >= floor)
}
