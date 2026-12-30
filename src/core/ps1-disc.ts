/**
 * Looks at a PlayStation 1 game file and says whether it will most likely start, or end in the console's own
 * memory card / CD player menu (that menu shows when the disc has no program the console can start).
 * Reads only small parts of a file, through a reader callback, so tests can use made-up sectors.
 *
 * Checks, all from the file itself:
 *   .cue: every FILE line, the capitals, Windows paths, a byte order mark, and the track types.
 *   .bin / .img / .iso: the first sectors (sync pattern and ISO 9660 header), the volume size against the file size
 *     (a file shorter than its disc is cut off), SYSTEM.CNF in the root folder, and the program it names.
 *   .chd and .pbp: the header and the size only. What is inside is not checked.
 *   .m3u: every listed file is there, with the same capitals.
 *   .zip and .7z: the file type only. The emulator may not read them.
 * "can't tell" is what it says when a check can't be done. It never means "fine".
 */

import type { ByteSource } from './rom-header'

export type DiscVerdict = 'fine' | 'likely-menu' | 'wont-start' | 'cannot-tell'

export interface DiscFinding {
  verdict: DiscVerdict
  /** Plain sentences, the reasons for the verdict and for anything that couldn't be checked. */
  reasons: string[]
  /** True when the disc is cut off: its file is shorter than the disc says. */
  cutOff?: boolean
  /** True for a PSP game (PSP_GAME folder or UMD_DATA.BIN in the disc's main folder). It belongs in the psp folder. */
  psp?: boolean
}

/** Reads `length` bytes at `offset`. May return fewer bytes at the end of a file. */
export type Reader = (offset: number, length: number) => Buffer

export const SECTOR_RAW = 2352
export const SECTOR_COOKED = 2048
// Built when used, not at load: the window loads this module, and Buffer does not exist there.
function syncPattern(): Buffer {
  return Buffer.from([0x00, ...Array(10).fill(0xff), 0x00])
}

/* ---- .cue ---- */

export interface CueFile {
  name: string
  /** The line as written, for the message. */
  line: string
}

export interface CueRead {
  files: CueFile[]
  tracks: { number: number; type: string }[]
  /** Problems in the sheet itself, in plain words. */
  problems: string[]
}

/** Reads a .cue sheet's text. Never changes it. */
export function readCue(text: string): CueRead {
  const problems: string[] = []
  if (text.charCodeAt(0) === 0xfeff) problems.push('The sheet starts with a hidden byte order mark. Some emulators can\'t read that.')
  const files: CueFile[] = []
  const tracks: { number: number; type: string }[] = []
  for (const raw of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = raw.trim()
    const file = /^FILE\s+(?:"([^"]+)"|(\S+))\s+\S+$/i.exec(line)
    if (file) {
      const name = (file[1] ?? file[2])!
      files.push({ name, line })
      if (name.includes('\\') || name.includes('/')) problems.push(`The sheet names ${name} with a folder in it. It should be a file name in the same folder.`)
      continue
    }
    const track = /^TRACK\s+(\d+)\s+(\S+)/i.exec(line)
    if (track) tracks.push({ number: Number(track[1]), type: track[2]!.toUpperCase() })
  }
  if (files.length === 0) problems.push('The sheet names no file.')
  return { files, tracks, problems }
}

/** For each file a sheet names: found exactly, found with other capitals, or not there. */
export function matchNames(wanted: string[], present: string[]): { name: string; status: 'exact' | 'case' | 'missing'; actual: string | null }[] {
  const exact = new Set(present)
  const lower = new Map<string, string>()
  for (const p of present) if (!lower.has(p.toLowerCase())) lower.set(p.toLowerCase(), p)
  return wanted.map((name) => {
    if (exact.has(name)) return { name, status: 'exact', actual: name }
    const other = lower.get(name.toLowerCase())
    return other ? { name, status: 'case', actual: other } : { name, status: 'missing', actual: null }
  })
}

/* ---- image (.bin / .img / .iso) ---- */

export interface ImageRead {
  /** 2352 for raw sectors (with a sync pattern), 2048 for plain ISO, null when neither was seen. */
  sector: number | null
  /** Byte offset of user data inside a sector: 16 or 24 for raw, 0 for plain. */
  dataOffset: number
  isoHeader: boolean
  /** The volume size in sectors, from the ISO header. */
  volumeSectors: number | null
  cutOff: boolean
  /** A PSP game: PSP_GAME folder or UMD_DATA.BIN in the main folder. */
  psp: boolean
  systemCnf: string | null
  /** The program SYSTEM.CNF names, without its folder and version. */
  bootName: string | null
  bootFound: boolean | null
  /** Byte offset just past the root folder's sectors and the boot program's sectors, or null when not read. */
  neededEnd: number | null
  reasons: string[]
}

function u32le(b: Buffer, o: number): number {
  return b.readUInt32LE(o)
}

function dirRecords(dir: Buffer): { name: string; lba: number; size: number }[] {
  const out: { name: string; lba: number; size: number }[] = []
  let at = 0
  while (at < dir.length && dir[at]! !== 0) {
    const len = dir[at]!
    const nameLen = dir[at + 32] ?? 0
    const name = dir.subarray(at + 33, at + 33 + nameLen).toString('latin1')
    out.push({ name, lba: u32le(dir, at + 2), size: u32le(dir, at + 10) })
    at += len
    if (len === 0) break
  }
  return out
}

/** Looks at an image through `read`. `fileSize` is the whole file's size in bytes. */
export function readImage(read: Reader, fileSize: number): ImageRead {
  const result: ImageRead = {
    sector: null,
    dataOffset: 0,
    isoHeader: false,
    volumeSectors: null,
    cutOff: false,
    psp: false,
    systemCnf: null,
    bootName: null,
    bootFound: null,
    neededEnd: null,
    reasons: []
  }
  const head = read(0, 16)
  if (head.length >= 16 && head.subarray(0, 12).equals(syncPattern())) {
    result.sector = SECTOR_RAW
    const mode = head[15]
    result.dataOffset = mode === 2 ? 24 : 16
  } else {
    result.sector = SECTOR_COOKED
    result.reasons.push('The file has no sync pattern, so it was read as plain 2048-byte sectors.')
  }
  const sector = result.sector
  const at = (lba: number, length: number) => read(lba * sector + result.dataOffset, length)

  const pvd = at(16, SECTOR_COOKED)
  if (pvd.length < SECTOR_COOKED || pvd[0] !== 1 || pvd.subarray(1, 6).toString('latin1') !== 'CD001') {
    result.reasons.push('No ISO 9660 header at sector 16. The game may be a different kind of disc, so the program could not be checked.')
    return result
  }
  result.isoHeader = true
  const volume = u32le(pvd, 80)
  result.volumeSectors = volume
  if (fileSize < volume * sector) {
    result.cutOff = true
    result.reasons.push(`The file is ${fileSize} bytes but the disc needs ${volume * sector}. The file is cut off.`)
  }

  const rootLba = u32le(pvd, 158)
  const rootSize = u32le(pvd, 166)
  const rootRecords = dirRecords(at(rootLba, Math.min(rootSize, SECTOR_COOKED)))
  const rootEnd = (rootLba + Math.max(1, Math.ceil(rootSize / SECTOR_COOKED))) * sector + result.dataOffset
  result.neededEnd = rootEnd
  result.psp = rootRecords.some((r) => r.name.toUpperCase() === 'PSP_GAME' || r.name.toUpperCase().replace(/;1$/, '') === 'UMD_DATA.BIN')
  const cnfRecord = rootRecords.find((r) => r.name.toUpperCase() === 'SYSTEM.CNF;1' || r.name.toUpperCase() === 'SYSTEM.CNF')
  if (!cnfRecord) {
    result.reasons.push('There is no SYSTEM.CNF in the disc\'s main folder, so the console has no program to start.')
    return result
  }
  const cnf = at(cnfRecord.lba, Math.min(cnfRecord.size, SECTOR_COOKED)).toString('latin1')
  result.systemCnf = cnf
  const boot = /BOOT\d?\s*=\s*cdrom\d*:\\?([^\r\n]+)/i.exec(cnf)
  if (!boot) {
    result.reasons.push('SYSTEM.CNF names no program to start.')
    return result
  }
  const bootName = boot[1]!.trim().replace(/;1$/i, '').replace(/^\\+/, '')
  result.bootName = bootName
  const bootRecord = rootRecords.find((r) => r.name.replace(/;1$/i, '').toUpperCase() === bootName.toUpperCase())
  result.bootFound = !!bootRecord
  if (bootRecord) {
    const bootEnd = (bootRecord.lba + Math.max(1, Math.ceil(bootRecord.size / SECTOR_COOKED)) - 1) * sector + result.dataOffset + SECTOR_COOKED
    result.neededEnd = Math.max(rootEnd, bootEnd)
  }
  if (!bootRecord) result.reasons.push(`SYSTEM.CNF starts ${bootName}, and the disc has no file with that name.`)
  return result
}

/* ---- containers ---- */

export interface ContainerRead {
  kind: 'chd' | 'pbp' | 'zip' | '7z' | 'unknown'
  reasons: string[]
  cutOff: boolean
}

/** Header and size of a compressed or packed file. The disc inside is not read. */
export function readContainer(head: Buffer, fileSize: number): ContainerRead {
  if (head.subarray(0, 8).toString('latin1') === 'MComprHD') {
    return { kind: 'chd', reasons: ['The header is right. The disc inside is not checked.'], cutOff: false }
  }
  if (head.length >= 40 && head.subarray(0, 4).equals(Buffer.from([0x00, 0x50, 0x42, 0x50]))) {
    const offsets = Array.from({ length: 8 }, (_, i) => head.readUInt32LE(8 + i * 4))
    const cutOff = offsets.some((o) => o > fileSize)
    return {
      kind: 'pbp',
      reasons: cutOff ? ['The file is shorter than its own table of contents. It is cut off.'] : ['The header is right. The disc inside is not checked.'],
      cutOff
    }
  }
  if (head.length >= 4 && head.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))) {
    return { kind: 'zip', reasons: ['It is a zip file. What is inside is not checked here.'], cutOff: false }
  }
  if (head.length >= 6 && head.subarray(0, 6).equals(Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]))) {
    return { kind: '7z', reasons: ['It is a 7z file. Some emulators can\'t start a game from one.'], cutOff: false }
  }
  return { kind: 'unknown', reasons: ['The file type is not one this check knows.'], cutOff: false }
}

/* ---- verdicts ---- */

/** The verdict for a disc image, from its sheet (if any) and its image check. */
export function assessImage(image: ImageRead, cueProblems: string[] = []): DiscFinding {
  if (image.psp) {
    return { verdict: 'wont-start', reasons: ['This is a PSP game. It belongs in the psp folder.'], psp: true, cutOff: image.cutOff }
  }
  const reasons = [...cueProblems, ...image.reasons]
  if (image.cutOff) return { verdict: 'likely-menu', reasons, cutOff: true }
  if (!image.isoHeader) return { verdict: 'cannot-tell', reasons }
  if (!image.systemCnf || image.bootFound !== true) return { verdict: 'likely-menu', reasons }
  return { verdict: cueProblems.length > 0 ? 'likely-menu' : 'fine', reasons }
}

/** The verdict for a container file. A cut-off or unknown file is never "fine". */
export function assessContainer(container: ContainerRead): DiscFinding {
  if (container.cutOff) return { verdict: 'likely-menu', reasons: container.reasons }
  if (container.kind === '7z') return { verdict: 'wont-start', reasons: container.reasons }
  if (container.kind === 'unknown') return { verdict: 'cannot-tell', reasons: container.reasons }
  return { verdict: 'cannot-tell', reasons: container.reasons }
}

/** Lines of a .m3u that name files: no blanks, no comments. */
export function readM3u(text: string): string[] {
  return text
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('#'))
}

/* ---- disc id and region (issue #382) ---- */

/** The disc id as printed on the disc: "SLUS_000.01". Null when the text is not that shape. */
export function discIdOf(bootName: string | null): string | null {
  if (bootName === null) return null
  const id = bootName.toUpperCase()
  return /^[A-Z]{4}_\d{3}\.\d{2}$/.test(id) ? id : null
}

/** The region a disc id's first four letters are usually sold for. Null for prefixes not listed here: not guessed. */
const PREFIX_REGION: Record<string, string> = {
  SCUS: 'USA',
  SLUS: 'USA',
  SCES: 'Europe',
  SLES: 'Europe',
  SCED: 'Europe',
  SLED: 'Europe',
  SCPS: 'Japan',
  SLPS: 'Japan',
  SLPM: 'Japan',
  SCAJ: 'Asia',
  SLAJ: 'Asia'
}

export function regionOfDiscId(id: string | null): string | null {
  if (id === null) return null
  return PREFIX_REGION[id.slice(0, 4)] ?? null
}

/**
 * Reads the boot program's name from SYSTEM.CNF in a disc image (.iso or the .bin under a .cue), through an async
 * reader. Reads the first sectors, the root folder and SYSTEM.CNF only. Null when any step is missing.
 * Same layout rules as readImage: raw 2352-byte sectors or plain 2048-byte sectors.
 */
export async function readDiscBoot(src: ByteSource): Promise<string | null> {
  const head = await src.read(0, 16)
  const raw = head.length >= 16 && head.subarray(0, 12).equals(syncPattern())
  const sector = raw ? SECTOR_RAW : SECTOR_COOKED
  const dataOffset = raw ? ((head[15] ?? 0) === 2 ? 24 : 16) : 0
  const at = (lba: number, length: number) => src.read(lba * sector + dataOffset, length)

  const pvd = await at(16, SECTOR_COOKED)
  if (pvd.length < SECTOR_COOKED || pvd[0] !== 1 || pvd.subarray(1, 6).toString('latin1') !== 'CD001') return null
  const rootRecords = dirRecords(await at(u32le(pvd, 158), Math.min(u32le(pvd, 166), SECTOR_COOKED)))
  const cnf = rootRecords.find((r) => r.name.toUpperCase() === 'SYSTEM.CNF;1' || r.name.toUpperCase() === 'SYSTEM.CNF')
  if (!cnf) return null
  const text = (await at(cnf.lba, Math.min(cnf.size, SECTOR_COOKED))).toString('latin1')
  const boot = /BOOT\d?\s*=\s*cdrom\d*:\\?([^\r\n]+)/i.exec(text)
  if (!boot) return null
  return boot[1]!.trim().replace(/;1$/i, '').replace(/^\\+/, '')
}
