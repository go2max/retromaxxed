import { readFile, rename, writeFile } from 'node:fs/promises'
import type { BackupCheckRecord } from './types'

/**
 * When each backup was last checked, and what the check said. Kept in one small file the app owns,
 * never inside the backup folder, so looking at a backup never changes it.
 * A missing or broken file reads as "no checks yet", so the app still starts.
 */

const STATUSES = new Set(['good', 'damaged', 'no-record'])

export type CheckRecords = Record<string, BackupCheckRecord>

/** Reads the file. Returns an empty set when it is missing or can't be parsed. */
export async function readCheckRecords(file: string): Promise<CheckRecords> {
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch {
    return {}
  }
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return {}
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return {}
  const out: CheckRecords = {}
  for (const [name, value] of Object.entries(data as Record<string, unknown>)) {
    if (typeof value !== 'object' || value === null) continue
    const { checkedAt, status } = value as Record<string, unknown>
    if (typeof checkedAt !== 'string' || Number.isNaN(Date.parse(checkedAt))) continue
    if (typeof status !== 'string' || !STATUSES.has(status)) continue
    out[name] = { name, checkedAt, status: status as BackupCheckRecord['status'] }
  }
  return out
}

let queue: Promise<unknown> = Promise.resolve()

/** Stores one record. Writes are queued so two checks can't overwrite each other. Writes to a temporary file, then renames it. */
export function saveCheckRecord(file: string, record: BackupCheckRecord): Promise<void> {
  const next = queue.then(async () => {
    const records = await readCheckRecords(file)
    records[record.name] = record
    const temp = `${file}.tmp`
    await writeFile(temp, JSON.stringify(records, null, 2), 'utf8')
    await rename(temp, file)
  })
  queue = next.catch(() => {})
  return next
}
