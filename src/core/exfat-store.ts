/**
 * The exFAT check results kept for one card, in its backup folder on this computer. Nothing is written to the card.
 * Files are written the safe way: a temporary file, then a rename over the old one. A file that can't be read is
 * treated as "no result", never as "fine": the gate then runs the check again or says it couldn't.
 */
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parsePartitionChecks, type PartitionCheck } from './write-gate'

export const STORE_NAME = 'exfat-check.json'

interface StoreFile {
  version: 1
  /** The card's fingerprint (its sizes). */
  key: string
  /** The computer's name for the drive when it was checked. A result applies only to that drive. */
  driveId: string
  checks: PartitionCheck[]
}

/** A stored result, read back: which drive it was for, and when it was made (the newest check's time). */
export interface StoredResult {
  driveId: string
  checks: PartitionCheck[]
  when: string
}

export function storeText(key: string, driveId: string, checks: PartitionCheck[]): string {
  const file: StoreFile = { version: 1, key, driveId, checks }
  return `${JSON.stringify(file, null, 2)}\n`
}

/** Parses a store file for `key`. Null for any other key or any damaged shape. */
export function parseStore(text: string, key: string): StoredResult | null {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return null
  }
  if (typeof data !== 'object' || data === null) return null
  const file = data as Partial<StoreFile>
  if (file.version !== 1 || file.key !== key || typeof file.driveId !== 'string' || !Array.isArray(file.checks)) return null
  const checks = parsePartitionChecks(file.checks)
  if (!checks) return null
  const when = checks.reduce((latest, c) => (c.when > latest ? c.when : latest), '')
  return { driveId: file.driveId, checks, when }
}

/** The stored result for this card, or null when there is none or it can't be used. */
export async function readStore(vault: string, key: string): Promise<StoredResult | null> {
  try {
    return parseStore(await readFile(join(vault, STORE_NAME), 'utf8'), key)
  } catch {
    return null
  }
}

/** Replaces the stored result for this card. Returns false when the folder or file can't be written. */
export async function writeStore(vault: string, key: string, driveId: string, checks: PartitionCheck[]): Promise<boolean> {
  const file = join(vault, STORE_NAME)
  const temp = `${file}.${process.pid}.tmp`
  try {
    await mkdir(vault, { recursive: true })
    await writeFile(temp, storeText(key, driveId, checks), { encoding: 'utf8', flag: 'w' })
    await rename(temp, file)
    return true
  } catch {
    return false
  }
}

/** Forgets the stored result: used after the card is made new through the app. */
export async function deleteStore(vault: string): Promise<void> {
  await rm(join(vault, STORE_NAME), { force: true }).catch(() => undefined)
}
