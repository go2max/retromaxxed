import { crc32, inflateRawSync } from 'node:zlib'
import { readImage, readContainer, type ImageRead } from './ps1-disc'

/*
 * Is a game file whole? Looks only at what the file's own header or record says, and reads small parts of it.
 * Nothing is written. The verdicts:
 *   complete      every size and check the file's own header asks for is there.
 *   incomplete    certain: something the file needs is missing (its own header says so and the missing part is not
 *                 plain padding). The share that is there is given when it is known.
 *   looks-damaged a check that should pass does not (a bad checksum, a bad start). It may still be a changed copy.
 *   cannot-tell   no certain sign either way: trimmed, overdumped, translated and homebrew files end here,
 *                 and so does any file whose format this check doesn't know, or that couldn't be read.
 * A read error is always "cannot-tell", never "complete".
 *
 * Sources for the formats (public descriptions; the offsets were written from them, not re-checked online for this change):
 *   zip: PKWARE APPNOTE.TXT, end of central directory record and local file header.
 *   7z: 7-Zip "7zFormat.txt", start header (32 bytes) and its CRCs.
 *   ISO 9660 / PS1: ECMA-119 (volume descriptor, volume space size), ps1-disc.ts for the boot file.
 *   CHD: MAME / libchdr CHD format description, version 5 header and map header.
 *   CSO (CISO): the CISO format notes (header, index table, last index entry marks the end).
 *   PBP: the PSP EBOOT (PBP) layout, eight section offsets, the last section marks the end.
 *   iNES and NES 2.0: NESdev wiki "INES" and "NES 2.0".
 *   Game Boy: Pan Docs, cartridge header (0x148 ROM size, 0x14D header checksum).
 *   Mega Drive: Sega Genesis ROM header (0x1A4 end address, 0x100 "SEGA").
 *   SNES: SNES dev wiki, internal header (size byte, complement and checksum pair), copier header of 512 bytes.
 *   N64: byte order words 0x80371240 (z64), 0x37804012 (v64), 0x40123780 (n64).
 *   GBA: GBA cartridge header (0xB2 = 0x96, 0xBD header checksum over 0xA0..0xBC).
 */

export type CompleteVerdict = 'complete' | 'incomplete' | 'looks-damaged' | 'cannot-tell'

export interface CompleteFinding {
  verdict: CompleteVerdict
  /** Plain sentences: why. Never empty. */
  reason: string
  /** For incomplete: the share of the file's size that is there, 0 to 1, when known. */
  share: number | null
  /** The kind of file the check used, such as "zip" or "game boy", or null when none. */
  kind: string | null
}

/** Reads `length` bytes at `offset`. May return fewer bytes at the end of the file. May throw. */
export type CompleteRead = (offset: number, length: number) => Promise<Buffer>

export interface CompleteOptions {
  /** "full" reads every zip entry and checks its CRC. Default "quick". */
  mode?: 'quick' | 'full'
  /** The console folder the file is in, lower case, such as "megadrive". Helps with .bin and .md. */
  folder?: string
  /** True only when the list of files in the folder is complete (a .cue can then be checked against it). */
  folderComplete?: boolean
  /** The names of the files in the folder, for .cue sheets. */
  siblings?: string[]
}

const MAX_ZIP_ENTRIES = 20_000
const MAX_CENTRAL_DIR = 8 * 1024 * 1024
const MAX_ENTRY_IN_MEMORY = 256 * 1024 * 1024
const MAX_7Z_HEADER = 16 * 1024 * 1024
const MAX_CSO_BLOCKS = 10_000_000
const MEGADRIVE_FOLDERS = new Set(['megadrive', 'genesis', 'mega-drive', 'megadrive-japan'])

class Unreadable extends Error {}

function need(buf: Buffer, n: number, what: string): Buffer {
  if (buf.length < n) throw new Unreadable(`The ${what} could not be read: the file is shorter than it should be.`)
  return buf
}

function finding(verdict: CompleteVerdict, reason: string, kind: string | null, share: number | null = null): CompleteFinding {
  return { verdict, reason, share, kind }
}

function share(size: number, expected: number): number {
  return Math.max(0, Math.min(1, size / expected))
}

function pct(n: number): string {
  return `${Math.floor(n * 100)}%`
}

/**
 * A file shorter than its header says. A cut-off file ends in game data. A trimmed one (trailing padding removed)
 * ends in a run of one padding byte, so it is not called incomplete.
 */
async function shortfall(read: CompleteRead, size: number, expected: number, kind: string, what: string): Promise<CompleteFinding | null> {
  if (size >= expected) return null
  const len = Math.min(256, size)
  const tail = len > 0 ? need(await read(size - len, len), len, 'end of the file') : Buffer.alloc(0)
  const padding = tail.length > 0 && (tail.every((b) => b === 0x00) || tail.every((b) => b === 0xff))
  if (padding) {
    return finding(
      'cannot-tell',
      `The file is ${size} bytes and ${what} says ${expected}. The end is plain padding, so it may be a trimmed copy, which is not called incomplete.`,
      kind
    )
  }
  return finding('incomplete', `The file is ${size} bytes, but ${what} says it should be ${expected}. It is ${pct(share(size, expected))} of the game.`, kind, share(size, expected))
}

/* ---- archives ---- */

async function checkZip(read: CompleteRead, size: number, mode: 'quick' | 'full'): Promise<CompleteFinding> {
  // A file that doesn't start like a zip is not a cut-off zip: it is something else, or damaged at the start.
  const start = need(await read(0, Math.min(4, size)), Math.min(4, size), 'start of the zip')
  if (!start.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04])) && !start.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x05, 0x06]))) {
    return finding('looks-damaged', 'The file does not start like a zip.', 'zip')
  }
  if (size < 22) return finding('incomplete', 'The zip is shorter than its own end record, so it is cut off.', 'zip', share(size, 22))
  const tailLen = Math.min(size, 65557)
  const tail = need(await read(size - tailLen, tailLen), tailLen, 'end of the zip')
  // The last end record whose comment fits in the file. Bytes after it are allowed (some tools add junk).
  let at = -1
  for (let p = tail.length - 22; p >= 0; p--) {
    if (tail.readUInt32LE(p) === 0x06054b50 && p + 22 + tail.readUInt16LE(p + 20) <= tail.length) {
      at = p
      break
    }
  }
  if (at < 0) {
    return finding('incomplete', 'The zip has no end record where one should be, so it was cut off before the end.', 'zip')
  }
  const eocd = size - tailLen + at
  const entries = tail.readUInt16LE(at + 10)
  const cdSize = tail.readUInt32LE(at + 12)
  const cdOffset = tail.readUInt32LE(at + 16)
  if (cdOffset === 0xffffffff || cdSize === 0xffffffff || entries === 0xffff) {
    return finding('cannot-tell', 'The zip uses the 64-bit layout, which this check does not read.', 'zip')
  }
  if (cdOffset >= size) return finding('incomplete', 'The zip\'s file list starts past the end of the file, so the file is cut off.', 'zip')
  if (cdOffset + cdSize > eocd) return finding('looks-damaged', 'The zip\'s file list does not fit before its end record.', 'zip')
  if (cdSize > MAX_CENTRAL_DIR || entries > MAX_ZIP_ENTRIES) return finding('cannot-tell', 'The zip has more files than this check reads.', 'zip')
  const cd = need(await read(cdOffset, cdSize), cdSize, 'file list')
  let p = 0
  const list: { method: number; crc: number; csize: number; usize: number; local: number; name: string }[] = []
  for (let i = 0; i < entries; i++) {
    if (p + 46 > cd.length || cd.readUInt32LE(p) !== 0x02014b50) {
      return finding('looks-damaged', 'The zip\'s file list is damaged: an entry does not start where it should.', 'zip')
    }
    const method = cd.readUInt16LE(p + 10)
    const crc = cd.readUInt32LE(p + 16)
    const csize = cd.readUInt32LE(p + 20)
    const usize = cd.readUInt32LE(p + 24)
    const nameLen = cd.readUInt16LE(p + 28)
    const extra = cd.readUInt16LE(p + 30)
    const commentLen = cd.readUInt16LE(p + 32)
    const local = cd.readUInt32LE(p + 42)
    list.push({ method, crc, csize, usize, local, name: cd.subarray(p + 46, p + 46 + nameLen).toString('latin1') })
    p += 46 + nameLen + extra + commentLen
  }
  for (const e of list) {
    if (e.local >= cdOffset) return finding('looks-damaged', `The zip entry ${JSON.stringify(e.name.slice(0, 80))} starts inside the file list.`, 'zip')
  }
  if (mode === 'quick') {
    return finding('complete', `The end record and the ${entries} file list entries fit the file. Only the full check reads each file's CRC.`, 'zip')
  }
  for (const e of list) {
    if (e.csize > MAX_ENTRY_IN_MEMORY) return finding('cannot-tell', 'A file in the zip is too big to check in memory.', 'zip')
    const head = need(await read(e.local, 30), 30, 'file header in the zip')
    if (head.readUInt32LE(0) !== 0x04034b50) return finding('looks-damaged', 'A file in the zip does not start with its header.', 'zip')
    const start = e.local + 30 + head.readUInt16LE(26) + head.readUInt16LE(28)
    const data = need(await read(start, e.csize), e.csize, 'file in the zip')
    if (e.method !== 0 && e.method !== 8) return finding('cannot-tell', 'The zip uses a packing method this check does not read.', 'zip')
    let out: Buffer
    try {
      out = e.method === 0 ? data : inflateRawSync(data)
    } catch {
      return finding('looks-damaged', `A file in the zip does not unpack: ${JSON.stringify(e.name.slice(0, 80))}.`, 'zip')
    }
    if (out.length !== e.usize || crc32(out) !== e.crc) {
      return finding('looks-damaged', `The zip's check (CRC) does not match for ${JSON.stringify(e.name.slice(0, 80))}.`, 'zip')
    }
  }
  return finding('complete', `All ${entries} files in the zip unpack and match their CRC.`, 'zip')
}

async function check7z(read: CompleteRead, size: number, mode: 'quick' | 'full'): Promise<CompleteFinding> {
  const head = need(await read(0, 32), 32, '7z start header')
  if (!head.subarray(0, 6).equals(Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]))) {
    return finding('looks-damaged', 'The file does not start like a 7z archive.', '7z')
  }
  if (crc32(head.subarray(12, 32)) !== head.readUInt32LE(8)) {
    return finding('looks-damaged', 'The 7z start header fails its own check (CRC).', '7z')
  }
  const nextOffset = Number(head.readBigUInt64LE(12))
  const nextSize = Number(head.readBigUInt64LE(20))
  const nextCrc = head.readUInt32LE(28)
  if (nextSize === 0) return finding('cannot-tell', 'The 7z archive holds no file list, so it has nothing to check.', '7z')
  const expected = 32 + nextOffset + nextSize
  if (expected > size) {
    const s = await shortfall(read, size, expected, '7z', 'the file list at the end of the 7z archive')
    return s ?? finding('complete', 'The 7z archive fits its start header.', '7z')
  }
  if (mode === 'quick') return finding('complete', 'The 7z start header is right and the file list is in the file. Only the full check reads the list.', '7z')
  if (nextSize > MAX_7Z_HEADER) return finding('cannot-tell', 'The 7z file list is too big to check here.', '7z')
  const list = need(await read(32 + nextOffset, nextSize), nextSize, '7z file list')
  if (crc32(list) !== nextCrc) return finding('looks-damaged', 'The 7z file list fails its own check (CRC).', '7z')
  return finding('complete', 'The 7z start header and file list pass their checks. The files inside are not unpacked here.', '7z')
}

/* ---- sheets ---- */

function checkCue(text: string, name: string, opts: CompleteOptions): CompleteFinding {
  const files: string[] = []
  for (const raw of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const m = /^\s*FILE\s+(?:"([^"]+)"|(\S+))\s+\S+\s*$/i.exec(raw)
    if (m) files.push((m[1] ?? m[2])!)
  }
  if (files.length === 0) return finding('cannot-tell', 'The sheet names no file.', 'cue')
  if (!opts.folderComplete || !opts.siblings) {
    return finding('cannot-tell', `The sheet names ${files.length} file(s). The folder's list is not complete here, so they can't be checked.`, 'cue')
  }
  const have = new Set(opts.siblings.map((s) => s.toLowerCase()))
  const missing = files.filter((f) => !have.has(f.toLowerCase()) && !f.includes('/') && !f.includes('\\'))
  if (missing.length > 0) {
    return finding('incomplete', `The sheet ${name} names ${missing.length} file(s) that are not in the folder, such as ${JSON.stringify(missing[0]!.slice(0, 80))}.`, 'cue')
  }
  if (files.some((f) => f.includes('/') || f.includes('\\'))) {
    return finding('cannot-tell', 'The sheet names a file with a folder in it. Those files are not checked here.', 'cue')
  }
  return finding('complete', `Every file the sheet names is in the folder. The files themselves are checked on their own.`, 'cue')
}

/* ---- disc images ---- */

async function checkIso(read: CompleteRead, size: number): Promise<CompleteFinding> {
  // readImage reads through a sync reader. Serve it from reads made here, one request at a time.
  class NeedRange extends Error {
    constructor(readonly at: number, readonly len: number) {
      super('need')
    }
  }
  const cache = new Map<string, Buffer>()
  let image: ImageRead | null = null
  for (let round = 0; round < 40 && !image; round++) {
    try {
      image = readImage((off, len) => {
        const hit = cache.get(`${off}:${len}`)
        if (!hit) throw new NeedRange(off, len)
        return hit
      }, size)
    } catch (e) {
      if (!(e instanceof NeedRange)) throw e
      const bytes = await read(e.at, e.len)
      cache.set(`${e.at}:${e.len}`, bytes)
    }
  }
  if (!image) return finding('cannot-tell', 'The disc could not be read in enough steps to check it.', 'disc')
  if (!image.isoHeader) return finding('cannot-tell', 'No disc header was found where one should be, so the disc is not checked. The file may be a different kind of disc.', 'disc')
  const volume = (image.volumeSectors ?? 0) * (image.sector ?? 2048)
  if (image.neededEnd !== null && image.neededEnd > size) {
    return finding('incomplete', `The file is ${size} bytes and the disc's own folder or program ends at ${image.neededEnd}. The part the game starts from is missing.`, 'disc', share(size, image.neededEnd))
  }
  if (volume > 0 && size < volume) {
    const s = await shortfall(read, size, volume, 'disc', 'the disc header')
    if (s) return s
  }
  if (!image.systemCnf || image.bootFound !== true) {
    return finding('cannot-tell', 'The disc has no program the console starts, so whether it is whole is not clear from the header.', 'disc')
  }
  return finding('complete', 'The disc is as long as its header says and the program it names is on it.', 'disc')
}

async function checkContainerDisc(read: CompleteRead, size: number, ext: string, head: Buffer): Promise<CompleteFinding> {
  if (ext === '.chd') {
    if (head.subarray(0, 8).toString('latin1') !== 'MComprHD') return finding('looks-damaged', 'The file does not start like a CHD disc image.', 'chd')
    const version = head.readUInt32BE(12)
    if (version !== 5) return finding('cannot-tell', `The CHD header is version ${version}. Only version 5 is checked here.`, 'chd')
    const hdr = need(await read(0, 124), 124, 'CHD header')
    const mapOffset = Number(hdr.readBigUInt64BE(40))
    if (mapOffset === 0 || mapOffset >= size) {
      return finding('incomplete', 'The CHD file ends before its index table, so the disc inside is missing its end.', 'chd')
    }
    const mapHead = need(await read(mapOffset, 16), 16, 'CHD index table')
    const mapBytes = mapHead.readUInt32BE(0)
    const expected = mapOffset + 16 + mapBytes
    const s = await shortfall(read, size, expected, 'chd', 'the CHD index table')
    if (s) return s
    return finding('complete', 'The CHD header and index table are in the file. The disc inside is not checked.', 'chd')
  }
  if (ext === '.cso') {
    if (head.subarray(0, 4).toString('latin1') !== 'CISO') return finding('looks-damaged', 'The file does not start like a CSO image.', 'cso')
    const total = Number(head.readBigUInt64LE(8))
    const block = head.readUInt32LE(16)
    const align = head[21] ?? 0
    if (block === 0 || total === 0 || block > 0x1000000) return finding('looks-damaged', 'The CSO header has a block size or total size that makes no sense.', 'cso')
    const blocks = Math.ceil(total / block)
    if (blocks > MAX_CSO_BLOCKS) return finding('cannot-tell', 'The CSO has more blocks than this check reads.', 'cso')
    const tableBytes = 4 * (blocks + 1)
    if (24 + tableBytes > size) return finding('incomplete', 'The CSO file ends inside its index table.', 'cso', share(size, 24 + tableBytes))
    const last = need(await read(24 + 4 * blocks, 4), 4, 'CSO index table').readUInt32LE(0)
    const end = (last & 0x7fffffff) * 2 ** align
    const s = await shortfall(read, size, end, 'cso', 'the CSO index table')
    if (s) return s
    return finding('complete', 'The CSO index table is in the file and the last block ends inside it.', 'cso')
  }
  // .pbp
  const info = readContainer(head, size)
  if (info.cutOff) return finding('incomplete', 'The PBP file is shorter than the sections its own table names. It is cut off.', 'pbp')
  if (info.kind === 'pbp') return finding('cannot-tell', 'The PBP header is right. The disc inside is not checked.', 'pbp')
  return finding('looks-damaged', 'The file does not start like a PBP image.', 'pbp')
}

/* ---- cartridges ---- */

async function checkNes(read: CompleteRead, size: number): Promise<CompleteFinding> {
  const h = need(await read(0, 16), 16, 'NES header')
  if (!h.subarray(0, 4).equals(Buffer.from('NES\x1a', 'latin1'))) return finding('cannot-tell', 'The file does not start with the NES header, so its size is not checked.', 'nes')
  const nes2 = (h[7]! & 0x0c) === 0x08
  let prg: number
  let chr: number
  if (nes2) {
    const unit = (lsb: number, msb: number, bank: number) => {
      if (msb === 0x0f) {
        const mult = (lsb & 3) * 2 + 1
        return 2 ** (lsb >> 2) * mult
      }
      return ((msb << 8) | lsb) * bank
    }
    prg = unit(h[4]!, h[9]! & 0x0f, 16384)
    chr = unit(h[5]!, h[9]! >> 4, 8192)
  } else {
    prg = h[4]! * 16384
    chr = h[5]! * 8192
  }
  const trainer = (h[6]! & 0x04) !== 0 ? 512 : 0
  const expected = 16 + trainer + prg + chr
  if (prg === 0) return finding('cannot-tell', 'The NES header names no program data, so its size is not checked.', 'nes')
  const s = await shortfall(read, size, expected, 'nes', nes2 ? 'the NES 2.0 header' : 'the iNES header')
  return s ?? finding('complete', `The file is as long as the NES header says (${expected} bytes), or longer.`, 'nes')
}

async function checkGameBoy(read: CompleteRead, size: number): Promise<CompleteFinding> {
  const h = need(await read(0x100, 0x50), 0x50, 'Game Boy header')
  const code = h[0x48]!
  let sum = 0
  for (let i = 0x34; i <= 0x4c; i++) sum = (sum - h[i]! - 1) & 0xff
  if (sum !== h[0x4d]) return finding('looks-damaged', 'The Game Boy header checksum does not match. It may be a changed copy, such as a translation.', 'game boy')
  if (code > 8) return finding('cannot-tell', 'The Game Boy header names a size this check does not know.', 'game boy')
  const expected = (32 * 1024) << code
  const s = await shortfall(read, size, expected, 'game boy', 'the Game Boy header')
  return s ?? finding('complete', `The header checksum is right and the file is at least ${expected} bytes, the size the header names.`, 'game boy')
}

async function checkMegaDrive(read: CompleteRead, size: number): Promise<CompleteFinding> {
  const h = need(await read(0x100, 0x100), 0x100, 'Mega Drive header')
  const sega = h.subarray(0, 4).toString('latin1') === 'SEGA'
  if (!sega) return finding('cannot-tell', 'The file has no SEGA header where one should be (an interleaved or different copy is not checked).', 'mega drive')
  const end = h.readUInt32BE(0xa4)
  if (end === 0 || end > 0x4000000) return finding('cannot-tell', 'The header names an end address this check does not accept.', 'mega drive')
  const expected = end + 1
  const s = await shortfall(read, size, expected, 'mega drive', 'the Mega Drive header')
  return s ?? finding('complete', `The file is at least ${expected} bytes, the end address the header names.`, 'mega drive')
}

async function checkSnes(read: CompleteRead, size: number): Promise<CompleteFinding> {
  const skip = size % 1024 === 512 ? 512 : 0
  for (const at of [0x7fc0, 0xffc0]) {
    const h = await read(skip + at, 0x30)
    if (h.length < 0x30) continue
    const comp = h.readUInt16LE(0x1c)
    const chk = h.readUInt16LE(0x1e)
    if ((comp ^ chk) !== 0xffff) continue
    const exp = h[0x17]!
    if (exp > 0x0d) return finding('cannot-tell', 'The SNES header names a size this check does not know.', 'snes')
    const expected = 1024 * 2 ** exp
    const s = await shortfall(read, size - skip, expected, 'snes', 'the SNES header')
    return s ?? finding('complete', `The SNES header's checksum pair is right and the file is at least ${expected} bytes.`, 'snes')
  }
  return finding('cannot-tell', 'No SNES header with a matching checksum pair was found, so the size is not checked.', 'snes')
}

async function checkN64(read: CompleteRead): Promise<CompleteFinding> {
  const h = need(await read(0, 4), 4, 'N64 start')
  const word = h.toString('hex')
  if (word === '80371240' || word === '37804012' || word === '40123780') {
    return finding('cannot-tell', 'The N64 byte order is right. The header holds no size, so the length is not checked.', 'n64')
  }
  return finding('cannot-tell', 'The file does not start with a known N64 byte order, so it is not checked.', 'n64')
}

async function checkGba(read: CompleteRead): Promise<CompleteFinding> {
  const h = need(await read(0, 0xc0), 0xc0, 'GBA header')
  if (h[0xb2] !== 0x96) return finding('cannot-tell', 'The file has no GBA header fixed byte, so it is not checked.', 'gba')
  let sum = 0
  for (let i = 0xa0; i <= 0xbc; i++) sum = (sum + h[i]!) & 0xff
  if (((-(sum + 0x19)) & 0xff) !== h[0xbd]) return finding('looks-damaged', 'The GBA header checksum does not match. It may be a changed copy.', 'gba')
  return finding('cannot-tell', 'The GBA header checksum is right. The header holds no size, so the length is not checked.', 'gba')
}

/* ---- entry ---- */

/**
 * Checks one game file. `name` is the file's name only (for its type). Any error while reading gives "cannot-tell".
 */
export async function checkComplete(name: string, size: number, read: CompleteRead, opts: CompleteOptions = {}): Promise<CompleteFinding> {
  const mode = opts.mode ?? 'quick'
  const lower = name.toLowerCase()
  const ext = /\.[^.]+$/.exec(lower)?.[0] ?? ''
  const folder = (opts.folder ?? '').toLowerCase()
  try {
    if (size === 0) return finding('incomplete', 'The file is empty.', null, null)
    if (ext === '.zip') return await checkZip(read, size, mode)
    if (ext === '.7z') return await check7z(read, size, mode)
    if (ext === '.cue') return checkCue(need(await read(0, Math.min(size, 1024 * 1024)), Math.min(size, 1024 * 1024), 'sheet').toString('utf8'), name, opts)
    if (ext === '.chd' || ext === '.cso' || ext === '.pbp') {
      const head = need(await read(0, Math.min(size, 128)), Math.min(size, 40), 'header')
      return await checkContainerDisc(read, size, ext, head)
    }
    if (ext === '.iso' || ext === '.img' || ext === '.bin') {
      if (ext === '.bin' && MEGADRIVE_FOLDERS.has(folder)) return await checkMegaDrive(read, size)
      return await checkIso(read, size)
    }
    if (ext === '.nes') return await checkNes(read, size)
    if (ext === '.gb' || ext === '.gbc') return await checkGameBoy(read, size)
    if (ext === '.md' || ext === '.gen' || ext === '.smd') {
      return ext === '.smd' ? finding('cannot-tell', 'The interleaved .smd format is not checked.', 'mega drive') : await checkMegaDrive(read, size)
    }
    if (ext === '.sfc' || ext === '.smc') return await checkSnes(read, size)
    if (ext === '.z64' || ext === '.n64' || ext === '.v64') return await checkN64(read)
    if (ext === '.gba') return await checkGba(read)
    return finding('cannot-tell', 'This check does not know this kind of file.', null)
  } catch (e) {
    const why = e instanceof Unreadable ? e.message : 'The file could not be read, so it is not checked.'
    return finding('cannot-tell', why, null)
  }
}

