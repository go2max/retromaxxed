/**
 * Looks over a card's files and lists the ones that are not what their name says. Read only.
 * Each file gets a small read at its start and, where the format needs it, a read at its end. Nothing is read whole.
 *
 * Only certain signs count as "damaged":
 *   .squashfs  the 'hsqs' start is missing, or the file is shorter than its header says (cut off).
 *   .zip       too short to hold an end record, or no end record in its last 64 KB (cut off), or no zip start.
 *   .png       not a PNG start, or no IEND end (the picture ends early).
 *   .jpg/.jpeg not a JPEG start.
 *   .chd       not a CHD header. .pbp: not a PBP header.
 *   .sh        contains zero bytes, so it is not text.
 * Anything else that looks odd is "worth a look". A file that could not be read is listed as "couldn't read":
 * it is never called fine, missing or empty.
 *
 * Paths in the result use "/" between folders, whatever the computer is. The walk stops after `maxFiles`, and can be
 * stopped with an AbortSignal; a stopped check says so.
 */

export type HealthSeverity = 'damaged' | 'worth-a-look'

export interface HealthFinding {
  /** Path inside the folder that was checked, "/" between folders. */
  path: string
  severity: HealthSeverity
  /** True when the file is shorter than its own header says. */
  cutOff?: boolean
  /** Plain words: what was seen. */
  reason: string
  /** Plain words: what to do. */
  advice: string
}

export interface HealthEntry {
  name: string
  kind: 'file' | 'dir' | 'other'
  size: number
}

/** What the check reads from. The real card uses nodeHealthSource(); tests can give made-up files. */
export interface HealthSource {
  list(dir: string): Promise<HealthEntry[]>
  /** Reads up to `length` bytes at `offset`. May return fewer at the end of a file. Throws when it can't read. */
  read(path: string, offset: number, length: number): Promise<Buffer>
}

export interface HealthOptions {
  signal?: AbortSignal
  progress?: (done: number) => void
  /** Stops the walk after this many files. */
  maxFiles?: number
  /** How many files are read at a time. */
  group?: number
}

export interface HealthResult {
  checked: number
  /** Files that could not be read, as paths. Never counted as fine. */
  couldNotRead: string[]
  /** Damaged first, then worth a look. Cut off first within each group, then by path. */
  findings: HealthFinding[]
  /** True when the walk stopped early: the user stopped it, or the file limit was reached. */
  stopped: boolean
  stoppedBecause?: 'cancelled' | 'file-limit'
  /** True when the damaged count is high enough to give the "many damaged" advice. */
  many: boolean
}

export const HEALTH_MAX_FILES = 40_000
export const HEALTH_GROUP = 200
export const MANY_DAMAGED = 5
const MAX_DEPTH = 6
const HEAD = 512
const SCRIPT_HEAD = 4096
const ZIP_TAIL = 65_557

const ADVICE_DAMAGED =
  'Put a copy of the card on this computer, then copy this file again from its original download. Use the copy from the original download.'
const ADVICE_LOOK = 'Worth a look: check the game still starts. If it does not, copy it again from the original download.'

function finding(path: string, severity: HealthSeverity, reason: string, cutOff = false): HealthFinding {
  return { path, severity, reason, cutOff: cutOff || undefined, advice: severity === 'damaged' ? ADVICE_DAMAGED : ADVICE_LOOK }
}

function startsWith(buf: Buffer, bytes: number[]): boolean {
  if (buf.length < bytes.length) return false
  return bytes.every((b, i) => buf[i] === b)
}

/** Decides from the bytes. Returns null when nothing is wrong that can be seen. */
export async function judgeFile(
  name: string,
  size: number,
  path: string,
  read: HealthSource['read']
): Promise<HealthFinding | null> {
  const lower = name.toLowerCase()
  const ext = /\.[^.]+$/.exec(lower)?.[0] ?? ''
  if (!['.squashfs', '.zip', '.png', '.jpg', '.jpeg', '.chd', '.pbp', '.sh'].includes(ext)) return null

  if (ext === '.sh') {
    if (size === 0) return finding(path, 'worth-a-look', 'The script is empty.')
    const head = await read(path, 0, Math.min(size, SCRIPT_HEAD))
    if (head.includes(0)) return finding(path, 'damaged', 'The script holds zero bytes, so it is not text. It was most likely written only partly.', false)
    return null
  }

  if (ext === '.squashfs') {
    const head = await read(path, 0, 48)
    if (!startsWith(head, [0x68, 0x73, 0x71, 0x73])) return finding(path, 'damaged', 'The file does not start like a squashfs image.')
    if (head.length >= 48) {
      const used = Number(head.readBigUInt64LE(40))
      if (used > size) return finding(path, 'damaged', `The file is ${size} bytes, but its header says it should be ${used}. It was cut off.`, true)
    }
    return null
  }

  if (ext === '.zip') {
    if (size < 22) return finding(path, 'damaged', 'The file is too short to be a zip.', true)
    const head = await read(path, 0, 4)
    const tailLen = Math.min(size, ZIP_TAIL)
    const tail = await read(path, size - tailLen, tailLen)
    const end = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
    if (end < 0) return finding(path, 'damaged', 'The zip has no end record. It was cut off.', true)
    if (!startsWith(head, [0x50, 0x4b, 0x03, 0x04]) && !startsWith(head, [0x50, 0x4b, 0x05, 0x06])) {
      return finding(path, 'damaged', 'The file does not start like a zip.')
    }
    return null
  }

  if (ext === '.png') {
    const head = await read(path, 0, 8)
    if (!startsWith(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return finding(path, 'damaged', 'The picture does not start like a PNG.')
    const tailLen = Math.min(size, 64)
    const tail = await read(path, size - tailLen, tailLen)
    if (tail.indexOf(Buffer.from('IEND')) < 0) return finding(path, 'damaged', 'The picture has no end marker. It ends early.', true)
    return null
  }

  if (ext === '.jpg' || ext === '.jpeg') {
    const head = await read(path, 0, 3)
    if (!startsWith(head, [0xff, 0xd8, 0xff])) return finding(path, 'damaged', 'The picture does not start like a JPEG.')
    return null
  }

  if (ext === '.chd') {
    const head = await read(path, 0, 8)
    if (head.toString('latin1') !== 'MComprHD') return finding(path, 'damaged', 'The file does not start like a CHD disc image.')
    return null
  }

  if (ext === '.pbp') {
    const head = await read(path, 0, 4)
    if (!startsWith(head, [0x00, 0x50, 0x42, 0x50])) return finding(path, 'damaged', 'The file does not start like a PBP disc image.')
    return null
  }
  return null
}

/** Walks the folder and judges each file, in groups. Never throws for one unreadable file. */
export async function checkCardHealth(source: HealthSource, root: string, options: HealthOptions = {}): Promise<HealthResult> {
  const maxFiles = options.maxFiles ?? HEALTH_MAX_FILES
  const group = options.group ?? HEALTH_GROUP
  const result: HealthResult = { checked: 0, couldNotRead: [], findings: [], stopped: false, many: false }
  const files: { rel: string; path: string; name: string; size: number }[] = []
  let stop: HealthResult['stoppedBecause'] | undefined

  // Walk breadth-first, up to MAX_DEPTH, without following links ('other' is never entered).
  const queue: { rel: string; depth: number }[] = [{ rel: '', depth: 0 }]
  walk: while (queue.length > 0) {
    const dir = queue.shift()!
    if (options.signal?.aborted) {
      stop = 'cancelled'
      break
    }
    const dirPath = dir.rel === '' ? root : `${root}/${dir.rel}`
    let entries: HealthEntry[]
    try {
      entries = await source.list(dirPath)
    } catch {
      result.couldNotRead.push(dir.rel === '' ? '/' : dir.rel)
      continue
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const entry of entries) {
      const rel = dir.rel === '' ? entry.name : `${dir.rel}/${entry.name}`
      if (entry.kind === 'dir') {
        if (dir.depth + 1 <= MAX_DEPTH) queue.push({ rel, depth: dir.depth + 1 })
      } else if (entry.kind === 'file') {
        if (files.length >= maxFiles) {
          stop = 'file-limit'
          break walk
        }
        files.push({ rel, path: `${root}/${rel}`, name: entry.name, size: entry.size })
      }
    }
  }

  for (let i = 0; i < files.length; i += group) {
    if (options.signal?.aborted) {
      stop = 'cancelled'
      break
    }
    const batch = files.slice(i, i + group)
    const outcomes = await Promise.all(
      batch.map(async (f) => {
        try {
          return { f, finding: await judgeFile(f.name, f.size, f.path, source.read) }
        } catch {
          return { f, finding: 'unreadable' as const }
        }
      })
    )
    for (const o of outcomes) {
      result.checked += 1
      if (o.finding === 'unreadable') result.couldNotRead.push(o.f.rel)
      else if (o.finding) result.findings.push({ ...o.finding, path: o.f.rel })
    }
    options.progress?.(result.checked)
  }

  if (stop) {
    result.stopped = true
    result.stoppedBecause = stop
  }
  result.findings.sort((a, b) => {
    if (a.severity !== b.severity) return a.severity === 'damaged' ? -1 : 1
    if (!!a.cutOff !== !!b.cutOff) return a.cutOff ? -1 : 1
    return a.path < b.path ? -1 : a.path > b.path ? 1 : 0
  })
  result.couldNotRead.sort()
  result.many = result.findings.filter((f) => f.severity === 'damaged').length >= MANY_DAMAGED
  return result
}

/** The card, through node:fs. Reads only the bytes asked for; never follows links. */
export function nodeHealthSource(fs: typeof import('node:fs/promises')): HealthSource {
  return {
    async list(dir) {
      const entries = await fs.readdir(dir, { withFileTypes: true })
      const out: HealthEntry[] = []
      for (const e of entries) {
        if (e.isSymbolicLink()) {
          out.push({ name: e.name, kind: 'other', size: 0 })
        } else if (e.isDirectory()) {
          out.push({ name: e.name, kind: 'dir', size: 0 })
        } else if (e.isFile()) {
          const st = await fs.lstat(`${dir}/${e.name}`)
          out.push({ name: e.name, kind: 'file', size: st.size })
        } else {
          out.push({ name: e.name, kind: 'other', size: 0 })
        }
      }
      return out
    },
    async read(path, offset, length) {
      const handle = await fs.open(path, 'r')
      try {
        const buf = Buffer.alloc(length)
        const { bytesRead } = await handle.read(buf, 0, length, offset)
        return buf.subarray(0, bytesRead)
      } finally {
        await handle.close()
      }
    }
  }
}
