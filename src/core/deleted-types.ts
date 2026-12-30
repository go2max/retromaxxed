/**
 * Types and rules shared by the deleted-file reader (exFAT and FAT32). Reading only: nothing here writes to a card.
 *
 * Ratings, from what the card's own records say today (never a promise):
 *  - likely-complete: the space the file used is free, and its list of clusters is still on the card.
 *  - damaged: some of that space is in use again, so part of the file was probably written over.
 *  - unknown: the card no longer says where the file was, or its record is damaged. Nothing is claimed.
 * Nothing is "recovered" until a person has looked at it.
 */

export type Rating = 'likely-complete' | 'perhaps-complete' | 'damaged' | 'unknown'

export type Format = 'exfat' | 'fat32'

/** Where a file's data is, as the scan found it. Kept inside the scan; the window never gets it. */
export interface Layout {
  format: Format
  clusterBytes: number
  /** Byte offset of cluster 2 from the start of the partition. */
  dataOffset: number
  /** The clusters the file used, in order, or null when the card no longer lists them. */
  clusters: number[] | null
  /** Bytes past this offset read as zeros (exFAT valid length). Equal to the size for FAT32. */
  validLength: number
}

export interface DeletedFile {
  /** Unique inside one scan. The window sends this back to choose the file. */
  key: string
  /** 1-based partition number in the table, or 1 for a whole-card image with no table. */
  partition: number
  /** Folder inside the partition, "/" between names. Empty for the top folder. */
  folder: string
  /** The name as far as it is known. A "?" starts a name whose first letter was lost. */
  name: string
  /** True when the whole name was found. */
  nameWhole: boolean
  size: number
  /** Last change, in ms since 1970, or null when the card's time is not valid. */
  modifiedMs: number | null
  rating: Rating
  /** One plain sentence saying why. */
  reason: string
  /** True when the data can be copied out (the clusters are known and the record is consistent). */
  savable: boolean
  layout: Layout
}

export type ScanStatus = 'scanned' | 'not-fat' | 'damaged' | 'cancelled' | 'limit'

export interface PartitionScan {
  partition: number
  format: Format | null
  status: ScanStatus
  /** One plain sentence about what happened to this partition. */
  message: string
  found: DeletedFile[]
  /** Plain notes: things that were not looked at, and why. */
  notes: string[]
  /** Deleted folders found. Their insides are not read in this first step. */
  deletedFolders: number
  /** Deleted entries of no size, which are not listed. */
  emptyDeleted: number
}

/** Upper bounds for one scan, so damaged tables, loops and huge sizes end in a plain message. */
export const SCAN_LIMITS = {
  /** Directory entries (32 bytes each) looked at in one scan. */
  entries: 400_000,
  /** Folders visited in one scan. */
  folders: 20_000,
  /** Folder levels below the top. */
  depth: 32,
  /** Bytes of one folder's entries that are read at once. A bigger folder is "damaged" with a message. */
  folderBytes: 16 * 1024 * 1024,
  /** Deleted files listed in one partition. More stops the list with a note. */
  deleted: 20_000,
  /** Largest file size taken as possibly recoverable. Bigger ones are a damage sign and are not listed as savable. */
  maxFileBytes: 64 * 1024 * 1024 * 1024
} as const

export const RATING_WORDS: Record<Rating, string> = {
  'likely-complete': 'Likely complete',
  'perhaps-complete': 'Perhaps complete',
  damaged: 'Damaged or partly overwritten',
  unknown: 'Unknown'
}

/**
 * Rating from the facts a scan knows. `usedByLive` is true when any cluster the scan could follow for the file is in
 * use today (even when the list is cut short), false when none is, and null when the used-space list can't be read.
 * `listed` is false when the card no longer gives the whole list of clusters.
 */
export function rate(facts: { recordOk: boolean; listed: boolean; usedByLive: boolean | null }): { rating: Rating; reason: string; savable: boolean } {
  if (!facts.recordOk) {
    return {
      rating: 'unknown',
      reason: 'The card\u2019s record of this file is damaged, so its name or size may be wrong.',
      savable: false
    }
  }
  if (facts.usedByLive === true) {
    return {
      rating: 'damaged',
      reason: 'Some of its space is in use again, so part of it was probably written over.',
      savable: facts.listed
    }
  }
  if (!facts.listed) {
    return {
      rating: 'unknown',
      reason: 'The card no longer says where this file was, so it can\u2019t tell whether the file is complete.',
      savable: false
    }
  }
  if (facts.usedByLive === null) {
    return {
      rating: 'unknown',
      reason: 'The card\u2019s list of used space could not be read, so this can\u2019t be checked.',
      savable: true
    }
  }
  return {
    rating: 'likely-complete',
    reason: 'Its space is free and the card still lists where it was. Most likely complete, but not checked.',
    savable: true
  }
}

/** The sentence shown beside a file that is rated "perhaps complete" (its pieces are not listed). */
export const PERHAPS_SENTENCE = 'Perhaps complete: only if it was stored in one piece.'

/**
 * Rating for a file whose chain is gone (its first cluster is free in the FAT). The card still has the first cluster
 * and the size, so the space the file would take in one piece is checked: `runUsed` is true when any of it is in use.
 * A file of one cluster that is free is likely complete. A bigger one is only perhaps complete: it may have been
 * stored in pieces, and the pieces are not listed.
 */
export function rateRun(facts: { recordOk: boolean; inRange: boolean; count: number; runUsed: boolean | null }): { rating: Rating; reason: string; savable: boolean } {
  if (!facts.recordOk) return rate({ recordOk: false, listed: false, usedByLive: null })
  if (!facts.inRange) return { rating: 'unknown', reason: 'The card no longer says where this file was, so it can\u2019t tell whether the file is complete.', savable: false }
  if (facts.runUsed === true) return { rating: 'damaged', reason: 'Some of its space is in use again, so part of it was probably written over.', savable: true }
  if (facts.runUsed === null) return { rating: 'unknown', reason: 'The card\u2019s list of used space could not be read, so this can\u2019t be checked.', savable: true }
  if (facts.count <= 1) return { rating: 'likely-complete', reason: 'Its one piece of space is free and the card still has its size. Most likely complete, but not checked.', savable: true }
  return { rating: 'perhaps-complete', reason: `${PERHAPS_SENTENCE} The card no longer lists its pieces, and the space it would take in one piece is free.`, savable: true }
}

/** Keeps the view for the window: no clusters, no offsets. */
export function windowView(file: DeletedFile): Omit<DeletedFile, 'layout'> {
  const { layout: _layout, ...rest } = file
  return rest
}

/** A name shown on screen or used in a file name: control characters and path characters become "_". */
export function plainName(name: string): string {
  let out = ''
  for (const ch of name) {
    const code = ch.codePointAt(0) ?? 0
    out += code < 0x20 || code === 0x7f || '/\\:*?"<>|'.includes(ch) ? '_' : ch
  }
  return out.replace(/[. ]+$/, '').slice(0, 200) || 'file'
}
