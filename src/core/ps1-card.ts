/**
 * Reads, repairs and makes PlayStation 1 memory card files (.mcr, .mcd, .srm). Pure functions on bytes: no files, no
 * card, no window. Layout from the PSX-SPX reference (problemkaputt.de, psx-spx.htm, "Memory Card Data Format"):
 *   - 128 KB, 16 blocks of 8 KB, 64 frames of 128 bytes per block. Byte 127 of a header or directory frame is the XOR
 *     of bytes 0..126 of that frame.
 *   - Block 0, frame 0: "MC" at 0. Block 0, frames 1..15: one directory entry each, for blocks 1..15. A directory
 *     entry: state (4 bytes, little-endian, 0x51 first, 0x52 middle, 0x53 last, 0xA0 free, 0xA1..0xA3 deleted), size
 *     (4 bytes, multiples of 8 KB), next block minus 1 (2 bytes, 0..14, or 0xFFFF), name from 0x0A (20 bytes, zero ended).
 *   - Data frames have no checksum. The save title frame is the first frame of a save's first block: "SC" at 0, the
 *     title in Shift-JIS at 0x04 (64 bytes).
 * Only header and directory frames are ever changed, and only byte 127 of them. A save block's bytes are never written.
 */

export const CARD_BYTES = 131072
export const FRAME_BYTES = 128
export const BLOCK_BYTES = 8192
export const BLOCK_COUNT = 16
const FRAMES_PER_BLOCK = 64
const DIRECTORY_FRAMES = 15
const NO_NEXT = 0xffff
const STATE_FIRST = 0x51
const STATE_MIDDLE = 0x52
const STATE_LAST = 0x53
const STATE_FREE = 0xa0
const DELETED_STATES = [0xa1, 0xa2, 0xa3]
const HEADER_CHECK_VALUE = 0x0e

export type CardProblemCode =
  | 'wrong-size'
  | 'unformatted'
  | 'no-header'
  | 'header-checksum'
  | 'directory-checksum'
  | 'bad-state'
  | 'bad-size'
  | 'broken-chain'
  | 'looping-chain'
  | 'shared-block'
  | 'orphan-block'
  | 'no-title-frame'

export interface CardProblem {
  code: CardProblemCode
  /** Plain words for the person. */
  text: string
  /** The frame (0..15 in block 0) the problem is about, when it is about one frame. */
  frame: number | null
  /** The save's first block, when the problem is about a save. */
  block: number | null
}

export interface SaveEntry {
  /** The first block of the save, 1..15. */
  block: number
  /** Every block the save uses, in order. */
  blocks: number[]
  bytes: number
  /** The name the card gives the save, such as "BASCUS-94163...". ASCII, zero ended. */
  productCode: string
  /** The title from the title frame in Shift-JIS, or null when it can't be read here. */
  title: string | null
  titleState: 'read' | 'no-title-frame' | 'cannot-decode'
}

/** A header or directory frame whose checksum byte is wrong but whose content looks right. Only these are repaired. */
export interface ChecksumFix {
  frame: number
  from: number
  to: number
}

export interface CardReport {
  /** True when the file is 128 KB and is not blank. */
  readable: boolean
  /** "formatted" when the header and directory read; "blank" for an all-00 or all-FF file; "damaged" otherwise. */
  state: 'formatted' | 'blank' | 'damaged' | 'not-a-card'
  saves: SaveEntry[]
  problems: CardProblem[]
  /** Checksum bytes the repair may fix. Empty when there is nothing sure to fix. */
  fixes: ChecksumFix[]
}

/** The XOR of bytes 0..126 of one frame, which is what byte 127 must hold. */
export function frameChecksum(bytes: Uint8Array, frame: number): number {
  let x = 0
  const start = frame * FRAME_BYTES
  for (let i = 0; i < FRAME_BYTES - 1; i++) x ^= bytes[start + i]!
  return x
}

function u32(bytes: Uint8Array, offset: number): number {
  return (bytes[offset]! | (bytes[offset + 1]! << 8) | (bytes[offset + 2]! << 16) | (bytes[offset + 3]! << 24)) >>> 0
}

function u16(bytes: Uint8Array, offset: number): number {
  return bytes[offset]! | (bytes[offset + 1]! << 8)
}

function stateOf(bytes: Uint8Array, entry: number): number {
  return u32(bytes, entry * FRAME_BYTES)
}

function isValidState(state: number): boolean {
  return state === STATE_FIRST || state === STATE_MIDDLE || state === STATE_LAST || state === STATE_FREE || DELETED_STATES.includes(state)
}

/** An entry is plausible when its state, size and next pointer are ones the format allows. Only plausible frames are repaired. */
function plausibleEntry(bytes: Uint8Array, entry: number): boolean {
  const state = stateOf(bytes, entry)
  const size = u32(bytes, entry * FRAME_BYTES + 4)
  const next = u16(bytes, entry * FRAME_BYTES + 8)
  if (state === 0) return size === 0
  if (!isValidState(state)) return false
  if (next !== NO_NEXT && next > DIRECTORY_FRAMES - 1) return false
  if (size % BLOCK_BYTES !== 0 || size > (BLOCK_COUNT - 1) * BLOCK_BYTES) return false
  const inUse = state === STATE_FIRST || state === STATE_MIDDLE || state === STATE_LAST
  return inUse ? size >= BLOCK_BYTES : true
}

function isBlank(bytes: Uint8Array, value: number): boolean {
  for (let i = 0; i < bytes.length; i++) if (bytes[i] !== value) return false
  return true
}

/** The Shift-JIS title from a save's title frame. Null when the runtime has no Shift-JIS decoder. */
function decodeTitle(raw: Uint8Array): string | null {
  let end = raw.indexOf(0)
  if (end < 0) end = raw.length
  try {
    const decoder = new TextDecoder('shift_jis', { fatal: false })
    return decoder.decode(raw.subarray(0, end)).replace(/\u3000/g, ' ').trim()
  } catch {
    return null
  }
}

function asciiName(raw: Uint8Array): string {
  let out = ''
  for (const byte of raw) {
    if (byte === 0) break
    out += byte >= 0x20 && byte < 0x7f ? String.fromCharCode(byte) : '?'
  }
  return out
}

/**
 * Reads a memory card file. Never changes the bytes. Every problem is listed, and a save is listed only when its chain
 * holds together. A file that isn't 128 KB is "not-a-card" and nothing else is read.
 */
export function inspectCard(bytes: Uint8Array): CardReport {
  const problems: CardProblem[] = []
  const fixes: ChecksumFix[] = []
  const none = (state: CardReport['state']): CardReport => ({ readable: false, state, saves: [], problems, fixes })

  if (bytes.length !== CARD_BYTES) {
    problems.push({ code: 'wrong-size', text: `The file is ${bytes.length} bytes. A PlayStation card is ${CARD_BYTES} bytes.`, frame: null, block: null })
    return none('not-a-card')
  }
  if (isBlank(bytes, 0x00) || isBlank(bytes, 0xff)) {
    problems.push({ code: 'unformatted', text: 'The card is blank. It has never been formatted, or it was wiped.', frame: null, block: null })
    return none('blank')
  }

  // Header frame.
  if (bytes[0] !== 0x4d || bytes[1] !== 0x43) {
    problems.push({ code: 'no-header', text: 'The card has no "MC" header at the start.', frame: 0, block: null })
  } else if (frameChecksum(bytes, 0) !== bytes[127]) {
    const plausible = bytes.subarray(2, 127).every((b) => b === 0)
    if (plausible) fixes.push({ frame: 0, from: bytes[127]!, to: frameChecksum(bytes, 0) })
    problems.push({
      code: 'header-checksum',
      text: plausible ? 'The header check byte is wrong. The rest of the header looks right, so it can be fixed.' : 'The header check byte is wrong, and the header is not what a card has.',
      frame: 0,
      block: null
    })
  }

  // Directory frames 1..15.
  for (let entry = 1; entry <= DIRECTORY_FRAMES; entry++) {
    const state = stateOf(bytes, entry)
    if (frameChecksum(bytes, entry) !== bytes[entry * FRAME_BYTES + 127]) {
      if (plausibleEntry(bytes, entry)) {
        fixes.push({ frame: entry, from: bytes[entry * FRAME_BYTES + 127]!, to: frameChecksum(bytes, entry) })
        problems.push({ code: 'directory-checksum', text: `Save slot ${entry} has a wrong check byte. Its contents look right, so it can be fixed.`, frame: entry, block: null })
      } else {
        problems.push({ code: 'directory-checksum', text: `Save slot ${entry} has a wrong check byte, and its contents are not what a card has. It is not changed.`, frame: entry, block: null })
      }
    }
    if (state !== 0 && !isValidState(state)) {
      problems.push({ code: 'bad-state', text: `Save slot ${entry} has a state this card format doesn't use.`, frame: entry, block: null })
    }
  }

  // Save chains.
  const owner = new Map<number, number>()
  const saves: SaveEntry[] = []
  for (let block = 1; block <= DIRECTORY_FRAMES; block++) {
    if (stateOf(bytes, block) !== STATE_FIRST) continue
    const size = u32(bytes, block * FRAME_BYTES + 4)
    const blocks = [block]
    const seen = new Set([block])
    let cur = block
    let problem: CardProblem | null = null
    for (;;) {
      const next = u16(bytes, cur * FRAME_BYTES + 8)
      if (next === NO_NEXT) break
      if (next > DIRECTORY_FRAMES - 1) {
        problem = { code: 'broken-chain', text: `The save in slot ${block} points to a slot that doesn't exist.`, frame: block, block }
        break
      }
      const target = next + 1
      if (seen.has(target)) {
        problem = { code: 'looping-chain', text: `The save in slot ${block} loops back on itself.`, frame: block, block }
        break
      }
      const targetState = stateOf(bytes, target)
      if (targetState !== STATE_MIDDLE && targetState !== STATE_LAST) {
        problem = { code: 'broken-chain', text: `The save in slot ${block} points to slot ${target}, which is not part of a save.`, frame: block, block }
        break
      }
      if (owner.has(target)) {
        problem = { code: 'shared-block', text: `Slot ${target} belongs to two saves.`, frame: target, block }
        break
      }
      seen.add(target)
      blocks.push(target)
      cur = target
      if (blocks.length > DIRECTORY_FRAMES) {
        problem = { code: 'looping-chain', text: `The save in slot ${block} is longer than the card.`, frame: block, block }
        break
      }
    }
    if (!problem && blocks.length * BLOCK_BYTES !== size) {
      problem = { code: 'bad-size', text: `The save in slot ${block} says ${size} bytes but uses ${blocks.length} blocks.`, frame: block, block }
    }
    if (problem) {
      problems.push(problem)
      continue
    }
    for (const b of blocks) owner.set(b, block)
    const titleOffset = block * BLOCK_BYTES
    const hasTitle = bytes[titleOffset] === 0x53 && bytes[titleOffset + 1] === 0x43
    const title = hasTitle ? decodeTitle(bytes.subarray(titleOffset + 4, titleOffset + 4 + 64)) : null
    const titleState: SaveEntry['titleState'] = !hasTitle ? 'no-title-frame' : title === null ? 'cannot-decode' : 'read'
    if (!hasTitle) problems.push({ code: 'no-title-frame', text: `The save in slot ${block} has no title. The card's own menu may not show it.`, frame: block, block })
    saves.push({
      block,
      blocks,
      bytes: size,
      productCode: asciiName(bytes.subarray(block * FRAME_BYTES + 10, block * FRAME_BYTES + 30)),
      title,
      titleState
    })
  }

  // Blocks in use that no save reaches.
  for (let block = 1; block <= DIRECTORY_FRAMES; block++) {
    const state = stateOf(bytes, block)
    if ((state === STATE_MIDDLE || state === STATE_LAST) && !owner.has(block)) {
      problems.push({ code: 'orphan-block', text: `Slot ${block} is marked as part of a save, but no save reaches it.`, frame: block, block: null })
    }
  }

  return { readable: true, state: 'formatted', saves, problems, fixes }
}

/**
 * A copy of the card with only the checksum bytes that inspectCard marked as fixable changed. Saves are never changed.
 * Returns the same bytes when there is nothing sure to fix.
 */
export function repairCard(bytes: Uint8Array): { bytes: Buffer; fixed: ChecksumFix[] } {
  const report = inspectCard(bytes)
  const out = Buffer.from(bytes)
  for (const fix of report.fixes) out[fix.frame * FRAME_BYTES + 127] = fix.to
  return { bytes: out, fixed: report.fixes }
}

/** A formatted, empty card: header, every directory slot free, nothing in the save blocks. */
export function makeEmptyCard(): Buffer {
  const out = Buffer.alloc(CARD_BYTES)
  out[0] = 0x4d
  out[1] = 0x43
  out[127] = HEADER_CHECK_VALUE
  // Write-test copy in block 0, frame 63.
  out.copy(out, (FRAMES_PER_BLOCK - 1) * FRAME_BYTES, 0, FRAME_BYTES)
  for (let entry = 1; entry <= DIRECTORY_FRAMES; entry++) {
    const at = entry * FRAME_BYTES
    out[at] = STATE_FREE
    out[at + 8] = 0xff
    out[at + 9] = 0xff
    out[at + 127] = frameChecksum(out, entry)
  }
  return out
}

/** The save title as the card stores it, for a name on a screen. Null when the title is not readable here. */
export function titleOfSave(save: SaveEntry): string | null {
  return save.title
}
