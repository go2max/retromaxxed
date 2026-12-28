/**
 * The community list of device tree files (DTBs), matched by SHA-256 (see docs/dtb-signatures.md).
 * A match is only made on the file's bytes. The file name is never used to decide anything.
 * Every answer is one of: known, unknown, or unreadable. Nothing is guessed.
 */
import { inspect, sha256Of, whyNotDtb } from './dtb-inspect'

export const SIGNATURE_FORMAT_VERSION = 1

const HASH = /^[0-9a-f]{64}$/
const TEXT_FIELDS = ['sha256', 'file', 'board', 'screen', 'system', 'source', 'confirmed_by'] as const
const MAX_TEXT = 200

export interface SignatureEntry {
  sha256: string
  /** The file name the source gives. Information only: never used for matching. */
  file: string
  board: string
  screen: string
  system: string
  /** An https link to a public page that states the hash. */
  source: string
  /** Who checked the file on hardware, such as a GitHub user name. */
  confirmed_by: string
}

export type SignatureTable = Map<string, SignatureEntry>

export class SignatureDbError extends Error {}

/**
 * Checks the shape of the list and returns it keyed by hash. Throws SignatureDbError with a plain message
 * on anything wrong: bad format version, a bad hash, a missing field, a duplicate hash, or a source that is not https.
 */
export function readSignatureDb(raw: unknown): SignatureTable {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new SignatureDbError('The community list is not in the expected form.')
  }
  const db = raw as { version?: unknown; entries?: unknown }
  if (db.version !== SIGNATURE_FORMAT_VERSION) {
    throw new SignatureDbError(`The community list uses format ${String(db.version)}, which this app does not know.`)
  }
  if (!Array.isArray(db.entries)) throw new SignatureDbError('The community list has no list of entries.')

  const table: SignatureTable = new Map()
  db.entries.forEach((item, i) => {
    const where = `Entry ${i + 1}`
    if (typeof item !== 'object' || item === null) throw new SignatureDbError(`${where} is not an object.`)
    const entry = item as Record<string, unknown>
    for (const field of TEXT_FIELDS) {
      const value = entry[field]
      if (typeof value !== 'string' || value.trim() === '' || value.length > MAX_TEXT) {
        throw new SignatureDbError(`${where} has no usable "${field}".`)
      }
    }
    const hash = entry.sha256 as string
    if (!HASH.test(hash)) throw new SignatureDbError(`${where} has a hash that is not 64 lower-case hex characters.`)
    if (!isHttps(entry.source as string)) throw new SignatureDbError(`${where} has a source that is not an https link.`)
    if (table.has(hash)) throw new SignatureDbError(`${where} repeats a hash already in the list.`)
    table.set(hash, {
      sha256: hash,
      file: entry.file as string,
      board: entry.board as string,
      screen: entry.screen as string,
      system: entry.system as string,
      source: entry.source as string,
      confirmed_by: entry.confirmed_by as string
    })
  })
  return table
}

function isHttps(value: string): boolean {
  try {
    return new URL(value).protocol === 'https:'
  } catch {
    return false
  }
}

export type Lookup =
  | { status: 'known'; entry: SignatureEntry }
  | { status: 'unknown' }
  | { status: 'unreadable'; reason: 'empty' | 'cut-off' | 'not-a-device-tree' }

/** Reads a file's bytes and looks them up. A file that is not a whole device tree is "unreadable", never "unknown". */
export function lookupBytes(table: SignatureTable, bytes: Uint8Array): Lookup {
  if (bytes.byteLength === 0) return { status: 'unreadable', reason: 'empty' }
  if (inspect(bytes, 'lookup') === null) return { status: 'unreadable', reason: whyNotDtb(bytes) }
  return lookupHash(table, sha256Of(bytes))
}

/** Looks up a hash. A hash that is not 64 lower-case hex characters is unreadable, not a miss. */
export function lookupHash(table: SignatureTable, hash: string): Lookup {
  if (!HASH.test(hash)) return { status: 'unreadable', reason: 'not-a-device-tree' }
  const entry = table.get(hash)
  return entry ? { status: 'known', entry } : { status: 'unknown' }
}
