/**
 * The exFAT check results kept for one card, in its backup folder on this computer. Nothing is written to the card.
 * Files are written the safe way: a temporary file, then a rename over the old one. A file that can't be read is
 * treated as "no result", never as "fine": the gate then runs the check again or says it couldn't.
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parsePartitionChecks, type PartitionCheck } from './write-gate'

export const STORE_NAME = 'exfat-check.json'

interface StoreFile {
  version: 1
  /** The card's fingerprint. A file for another card is never used. */
  key: string
  checks: PartitionCheck[]
}

export function storeText(key: string, checks: PartitionCheck[]): string {
  const file: StoreFile = { version: 1, key, checks }
  return `${JSON.stringify(file, null, 2)}\n`
}

/** Parses a store file for `key`. Null for any other key or any damaged shape. */
export function parseStore(text: string, key: string): PartitionCheck[] | null {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return null
  }
  if (typeof data !== 'object' || data === null) return null
  const file = data as Partial<StoreFile>
  if (file.version !== 1 || file.key !== key || !Array.isArray(file.checks)) return null
  return parsePartitionChecks(file.checks)
}

/** The stored checks for this card, or null when there are none or they can't be used. */
export async function readStore(vault: string, key: string): Promise<PartitionCheck[] | null> {
  try {
    return parseStore(await readFile(join(vault, STORE_NAME), 'utf8'), key)
  } catch {
    return null
  }
}

/** Replaces the stored checks for this card. Returns false when the folder or file can't be written. */
export async function writeStore(vault: string, key: string, checks: PartitionCheck[]): Promise<boolean> {
  const file = join(vault, STORE_NAME)
  const temp = `${file}.${process.pid}.tmp`
  try {
    await mkdir(vault, { recursive: true })
    await writeFile(temp, storeText(key, checks), { encoding: 'utf8', flag: 'w' })
    await rename(temp, file)
    return true
  } catch {
    return false
  }
}
