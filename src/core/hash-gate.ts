/**
 * The checks that decide whether the image may be written: its hash must not have failed, and it must be the file that
 * was checked. Pure functions, so the write path and the tests use the same rules. Nothing here reads or writes a drive.
 */

export interface HashRecord {
  /** The SHA-256 of the .img this result is about. A result for another image counts for nothing. */
  imageSha256: string
  status: 'matches' | 'does-not-match'
}

export type HashGate = { ok: true } | { ok: false; why: 'hash-mismatch' | 'not-checked' }

/**
 * A typed value that does not match blocks the write for this file, with no way round it. A file whose hash was
 * never compared (nothing published, nothing typed) may go on only after the person has ticked that they understand.
 * A match lets it go on.
 */
export function hashGate(imageSha256: string, record: HashRecord | null | undefined, acknowledgedSha256: string | null | undefined): HashGate {
  if (record && record.imageSha256 === imageSha256) {
    if (record.status === 'does-not-match') return { ok: false, why: 'hash-mismatch' }
    return { ok: true }
  }
  if (acknowledgedSha256 === imageSha256) return { ok: true }
  return { ok: false, why: 'not-checked' }
}

export interface FileIdentity {
  size: number
  /** Last-modified time in milliseconds, from the file system. */
  mtimeMs: number
  sha256: string
}

/**
 * True only when the file now is the file that was checked: same size, same time and same SHA-256. Anything missing
 * counts as changed, so an old record without a time can't pass.
 */
export function sameFile(checked: FileIdentity, now: { size: number; mtimeMs: number | undefined }, nowSha256: string): boolean {
  if (now.mtimeMs === undefined || !Number.isFinite(checked.mtimeMs)) return false
  return checked.size === now.size && checked.mtimeMs === now.mtimeMs && checked.sha256 === nowSha256
}
