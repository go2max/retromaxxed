/*
 * Titles, codes and makers read from the header inside a game file (issue #168). Pure: the caller gives a small
 * ByteSource that reads a few bytes at an offset, so nothing here reads a whole file. Layouts are from public
 * documentation: Pan Docs (Game Boy), GBATEK (GBA, DS, N64 byte orders), the SNES internal header notes, the Sega
 * Mega Drive and Master System header notes. Each header must pass its own check (a logo, a checksum, a magic
 * word). A header that doesn't pass is "bad": the window says "couldn't read a title", never a guess.
 *
 * Not done: zip and 7z entries (the archive reader here only lists names, it cannot read bytes out), PS1 and PSP
 * disc IDs, and NES, which has no title in its header.
 */

export interface ByteSource {
  /** Size of the file in bytes. */
  size: number
  /** Reads up to `length` bytes at `offset`. Returns fewer bytes at the end of the file. */
  read(offset: number, length: number): Promise<Buffer>
}

export interface InnerHeader {
  /** The cleaned title, when the header has one. */
  title: string | null
  /** The game code, such as "ALGE" or "AB12". */
  code: string | null
  /** The maker: a code or a name as the header gives it. */
  maker: string | null
  /** A region word, such as "Japan" or "Europe", when the header says it. */
  region: string | null
}

export type InnerResult =
  | { state: 'read'; header: InnerHeader }
  /** A console whose header holds no title (NES). */
  | { state: 'no-title' }
  /** The header is there but fails its own check, or the file is too short. Not a guess. */
  | { state: 'bad' }
  /** Not read: the folder isn't one whose header is read, or the file is an archive that can't be opened here. */
  | { state: 'skipped'; why: SkipReason }

export type SkipReason = 'folder' | 'no-game' | 'two-games' | 'password' | 'seven-zip' | 'too-many'

export const MAX_TEXT = 64

/** The printable ASCII part of some bytes, with runs of spaces joined and the ends trimmed. Empty when nothing is left. */
export function cleanText(bytes: Buffer): string {
  let out = ''
  for (const b of bytes) {
    if (b === 0) break
    if (b >= 0x20 && b <= 0x7e) out += String.fromCharCode(b)
    else out += ' '
  }
  return out.replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT)
}

/** A cleaned text that has at least one letter or digit, otherwise null. */
function titleOf(bytes: Buffer): string | null {
  const text = cleanText(bytes)
  return /[A-Za-z0-9]/.test(text) ? text : null
}

function codeOf(bytes: Buffer): string | null {
  const text = cleanText(bytes)
  return /^[A-Za-z0-9]{2,8}$/.test(text) ? text : null
}

// Built when first used, not at load: the window loads this module, and Buffer does not exist there.
function gameBoyLogo(): Buffer {
  return Buffer.from('CEED6666CC0D000B03730083000C000D0008111F8889000EDCCC6EE6DDDDD999BBBB67636E0EECCCDDDC999FBBB9333E', 'hex')
}

export async function readGameBoy(src: ByteSource): Promise<InnerResult> {
  if (src.size < 0x150) return { state: 'bad' }
  const h = await src.read(0x100, 0x50)
  if (h.length < 0x50) return { state: 'bad' }
  if (!h.subarray(0x04, 0x34).equals(gameBoyLogo())) return { state: 'bad' }
  let sum = 0
  for (let i = 0x34; i <= 0x4c; i++) sum = (sum - h[i]! - 1) & 0xff
  if (sum !== h[0x4d]) return { state: 'bad' }
  const cgb = h[0x43] === 0x80 || h[0x43] === 0xc0
  const titleBytes = cgb ? h.subarray(0x34, 0x3f) : h.subarray(0x34, 0x44)
  const maker = h[0x4b] === 0x33 ? codeOf(h.subarray(0x44, 0x46)) : h[0x4b] !== undefined ? `old ${h[0x4b]!.toString(16).padStart(2, '0')}` : null
  const region = h[0x4a] === 0 ? 'Japan' : h[0x4a] === 1 ? 'Overseas' : null
  return {
    state: 'read',
    header: {
      title: titleOf(titleBytes),
      code: cgb ? codeOf(h.subarray(0x3f, 0x43)) : null,
      maker,
      region
    }
  }
}

export async function readGba(src: ByteSource): Promise<InnerResult> {
  if (src.size < 0xc0) return { state: 'bad' }
  const h = await src.read(0xa0, 0x20)
  if (h.length < 0x1e || h[0x12] !== 0x96) return { state: 'bad' }
  let sum = 0
  for (let i = 0; i <= 0x1c; i++) sum += h[i]!
  const check = (-(sum + 0x19)) & 0xff
  if (check !== h[0x1d]) return { state: 'bad' }
  const code = codeOf(h.subarray(0x0c, 0x10))
  const region = code ? regionLetter(code[3]) : null
  return {
    state: 'read',
    header: { title: titleOf(h.subarray(0, 12)), code, maker: codeOf(h.subarray(0x10, 0x12)), region }
  }
}

const LETTER_REGION: Record<string, string> = {
  J: 'Japan',
  E: 'USA and Europe',
  U: 'USA',
  P: 'Europe',
  D: 'Germany',
  F: 'France',
  S: 'Spain',
  I: 'Italy',
  K: 'Korea',
  C: 'China',
  A: 'Asia',
  W: 'World'
}
function regionLetter(letter: string | undefined): string | null {
  return letter && LETTER_REGION[letter.toUpperCase()] ? LETTER_REGION[letter.toUpperCase()]! : null
}

/** SNES checksum pair: complement and checksum at header +0x1C and +0x1E, must add to 0xFFFF. */
function snesHeaderOk(h: Buffer, mapBit: 0 | 1): boolean {
  const complement = h.readUInt16LE(0x1c)
  const checksum = h.readUInt16LE(0x1e)
  return ((complement + checksum) & 0xffff) === 0xffff && (h[0x15]! & 1) === mapBit
}

export async function readSnes(src: ByteSource): Promise<InnerResult> {
  const copier = src.size % 1024 === 512 ? 512 : 0
  const candidates: { at: number; map: 0 | 1 }[] = [
    { at: 0x7fc0, map: 0 },
    { at: 0xffc0, map: 1 }
  ]
  const good: Buffer[] = []
  for (const c of candidates) {
    if (src.size < copier + c.at + 0x20) continue
    const h = await src.read(copier + c.at, 0x20)
    if (h.length === 0x20 && snesHeaderOk(h, c.map)) good.push(h)
  }
  // Both places passing is not a clear answer, so nothing is guessed.
  if (good.length !== 1) return { state: 'bad' }
  const h = good[0]!
  const title = titleOf(h.subarray(0, 21))
  return { state: 'read', header: { title, code: null, maker: null, region: null } }
}

export async function readMegaDrive(src: ByteSource): Promise<InnerResult> {
  if (src.size < 0x200) return { state: 'bad' }
  const h = await src.read(0x100, 0x100)
  if (h.length < 0x100 || h.subarray(0, 4).toString('latin1') !== 'SEGA') return { state: 'bad' }
  const overseas = titleOf(h.subarray(0x50, 0x80))
  const domestic = titleOf(h.subarray(0x20, 0x50))
  const regionText = cleanText(h.subarray(0xf0, 0x100))
  return {
    state: 'read',
    header: {
      title: overseas ?? domestic,
      code: cleanText(h.subarray(0x80, 0x8e)) || null,
      maker: null,
      region: regionText || null
    }
  }
}

/** CRC-16 as the DS header uses it: polynomial 0xA001, starting at 0xFFFF. */
export function crc16(bytes: Buffer): number {
  let crc = 0xffff
  for (const b of bytes) {
    crc ^= b
    for (let k = 0; k < 8; k++) crc = crc & 1 ? (crc >>> 1) ^ 0xa001 : crc >>> 1
  }
  return crc & 0xffff
}

export async function readDs(src: ByteSource): Promise<InnerResult> {
  if (src.size < 0x160) return { state: 'bad' }
  const h = await src.read(0, 0x160)
  if (h.length < 0x160) return { state: 'bad' }
  if (crc16(h.subarray(0, 0x15e)) !== h.readUInt16LE(0x15e)) return { state: 'bad' }
  return {
    state: 'read',
    header: { title: titleOf(h.subarray(0, 12)), code: codeOf(h.subarray(0x0c, 0x10)), maker: codeOf(h.subarray(0x10, 0x12)), region: null }
  }
}

/** The three N64 byte orders, each turned into big-endian (.z64) order before the header is read. */
export function n64ToBigEndian(raw: Buffer): Buffer | null {
  const out = Buffer.from(raw)
  const magic = out.subarray(0, 4).toString('hex')
  if (magic === '80371240') return out
  if (magic === '37804012') {
    for (let i = 0; i + 1 < out.length; i += 2) {
      const a = out[i]!
      out[i] = out[i + 1]!
      out[i + 1] = a
    }
    return out
  }
  if (magic === '40123780') {
    for (let i = 0; i + 3 < out.length; i += 4) out.subarray(i, i + 4).reverse()
    return out
  }
  return null
}

export async function readN64(src: ByteSource): Promise<InnerResult> {
  if (src.size < 0x40) return { state: 'bad' }
  const raw = await src.read(0, 0x40)
  if (raw.length < 0x40) return { state: 'bad' }
  const h = n64ToBigEndian(raw)
  if (!h) return { state: 'bad' }
  const region = cleanText(h.subarray(0x3e, 0x3f))
  return {
    state: 'read',
    header: { title: titleOf(h.subarray(0x20, 0x34)), code: codeOf(h.subarray(0x3b, 0x3f)), maker: null, region: regionLetter(region) }
  }
}

/** Master System and Game Gear: "TMR SEGA" at 0x7FF0, product code in BCD, region in the high nibble of 0x7FFF. */
export async function readSmsGg(src: ByteSource, gameGear: boolean): Promise<InnerResult> {
  const copier = src.size % 1024 === 512 ? 512 : 0
  if (src.size < copier + 0x8000) return { state: 'bad' }
  const h = await src.read(copier + 0x7ff0, 0x10)
  if (h.length < 0x10 || h.subarray(0, 8).toString('latin1') !== 'TMR SEGA') return { state: 'bad' }
  const bcd = (b: number) => ((b >> 4) * 10 + (b & 15)).toString()
  const isBcd = (b: number) => (b >> 4) <= 9 && (b & 15) <= 9
  if (!isBcd(h[0x0a]!) || !isBcd(h[0x0b]!)) return { state: 'bad' }
  const product = `${bcd(h[0x0b]!)}${bcd(h[0x0a]!).padStart(2, '0')}`
  const regionCode = h[0x0f]! >> 4
  const names: Record<number, string> = gameGear
    ? { 5: 'Japan', 6: 'Export', 7: 'International' }
    : { 3: 'Japan', 4: 'Export' }
  return {
    state: 'read',
    header: { title: null, code: product, maker: null, region: names[regionCode] ?? null }
  }
}

/** Reads one file's header by the folder it sits in. */
export async function readInnerHeader(folder: string, src: ByteSource): Promise<InnerResult> {
  switch (folder.toLowerCase()) {
    case 'gb':
    case 'gbc':
      return readGameBoy(src)
    case 'gba':
      return readGba(src)
    case 'snes':
    case 'sfc':
      return readSnes(src)
    case 'megadrive':
    case 'genesis':
      return readMegaDrive(src)
    case 'nds':
      return readDs(src)
    case 'n64':
      return readN64(src)
    case 'mastersystem':
      return readSmsGg(src, false)
    case 'gamegear':
      return readSmsGg(src, true)
    case 'nes':
    case 'famicom':
      return { state: 'no-title' }
    default:
      return { state: 'skipped', why: 'folder' }
  }
}

/** The folders whose headers are read. Used so the window can say which consoles have a title in the file. */
export const HEADER_FOLDERS: ReadonlySet<string> = new Set([
  'gb', 'gbc', 'gba', 'snes', 'sfc', 'megadrive', 'genesis', 'nds', 'n64', 'mastersystem', 'gamegear', 'nes', 'famicom'
])
