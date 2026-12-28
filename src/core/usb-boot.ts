/**
 * Adds and removes one marked block in a U-Boot boot.ini text, so the start-up
 * partition can share its cards over a USB cable when a request file exists.
 *
 * Pure text in, text out. It touches no card and no handheld, and nothing
 * calls it yet. Every answer is either the changed text or a refusal with the
 * original text and a reason. A file this module does not recognise is refused.
 */

export const BLOCK_BEGIN = '# >>> RK3326 Studio: share cards by cable >>>'
export const BLOCK_END = '# <<< RK3326 Studio: share cards by cable <<<'
/** File on the start-up partition (mmc 1, partition 1) that asks for the share. */
export const REQUEST_FILE = 'rk3326-share-cards.req'

/** First line of the boot.ini files this module knows (U-Boot from the odroidgoa family). */
const KNOWN_HEADER = 'odroidgoa-uboot-config'
/** A line that must exist, so the file looks like a kernel-loading boot.ini. */
const KNOWN_IMAGE_LOAD = 'load mmc 1:1 ${loadaddr} Image'

/**
 * The block body, with no line endings. It uses no variables, so it does not
 * depend on anything set later in the file.
 *
 * The request file is one byte: ASCII "1" asks for a share. The block reads it
 * into RAM at 0x02000000, and only when it is exactly "1" does it write "0"
 * back. ums runs only after that write has worked, so a request is used up
 * before sharing starts. A leftover "0", a missing file or a failed write all
 * skip ums and boot on normally.
 */
const REQUEST_ADDR = '0x02000000'
const BLOCK_BODY: readonly string[] = [
  BLOCK_BEGIN,
  '# Added by RK3326 Studio. Acts only when the request file holds the byte 1.',
  '# To remove this block, put the original boot.ini back.',
  `if fatload mmc 1:1 ${REQUEST_ADDR} ${REQUEST_FILE} 1; then`,
  `if itest.b *${REQUEST_ADDR} == 0x31; then`,
  `mw.b ${REQUEST_ADDR} 0x30 1`,
  `if fatwrite mmc 1:1 ${REQUEST_ADDR} ${REQUEST_FILE} 1; then`,
  'ums 0 mmc 1',
  'fi',
  'fi',
  'fi',
  BLOCK_END,
]

export type BootIniResult =
  | { ok: true; text: string }
  | { ok: false; reason: string; text: string }

function refuse(reason: string, text: string): BootIniResult {
  return { ok: false, reason, text }
}

/** Splits into lines, each keeping its own line ending. Joining them gives the input back. */
function splitLines(text: string): string[] {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? []
}

function stripEol(line: string): string {
  return line.replace(/\r?\n$/, '')
}

/** Returns the one line ending used by the file, or null when the file mixes them. */
function lineEnding(lines: readonly string[]): '\r\n' | '\n' | null {
  let crlf = 0
  let lf = 0
  for (const line of lines) {
    if (line.endsWith('\r\n')) crlf++
    else if (line.endsWith('\n')) lf++
  }
  if (crlf > 0 && lf > 0) return null
  return crlf > 0 ? '\r\n' : '\n'
}

/** A lone carriage return that is not part of a line ending makes the file unknown. */
function hasLoneCarriageReturn(text: string): boolean {
  return /\r(?!\n)/.test(text)
}

/**
 * Adds the block just after the first line, which must be the known header.
 * Refuses (and returns the text unchanged) when the file is not recognised,
 * already has the block, or has mixed line endings.
 */
export function addCableBlock(text: string): BootIniResult {
  if (text.length === 0) return refuse('The file is empty.', text)
  if (hasLoneCarriageReturn(text)) return refuse('The file has stray carriage returns.', text)

  const lines = splitLines(text)
  const eol = lineEnding(lines)
  if (eol === null) return refuse('The file mixes line endings.', text)
  const first = lines[0] ?? ''
  if (!first.endsWith('\n')) return refuse('The file is one line with no line break.', text)
  if (stripEol(first) !== KNOWN_HEADER) return refuse('Not a boot.ini this app knows.', text)
  if (!lines.some((line) => stripEol(line) === KNOWN_IMAGE_LOAD)) {
    return refuse('The file does not load the kernel the way this app expects.', text)
  }
  if (lines.some((line) => stripEol(line) === BLOCK_BEGIN || stripEol(line) === BLOCK_END)) {
    return refuse('The block is already in this file.', text)
  }

  const block = BLOCK_BODY.map((line) => line + eol)
  const result = [first, ...block, ...lines.slice(1)].join('')
  return { ok: true, text: result }
}

/**
 * Takes the block out again. The block must match the one this module adds,
 * byte for byte. An edited block is refused, so nobody's own lines are removed.
 */
export function removeCableBlock(text: string): BootIniResult {
  if (hasLoneCarriageReturn(text)) return refuse('The file has stray carriage returns.', text)

  const lines = splitLines(text)
  const eol = lineEnding(lines)
  if (eol === null) return refuse('The file mixes line endings.', text)

  const begins = lines.flatMap((line, i) => (stripEol(line) === BLOCK_BEGIN ? [i] : []))
  const ends = lines.flatMap((line, i) => (stripEol(line) === BLOCK_END ? [i] : []))
  if (begins.length === 0 && ends.length === 0) return refuse('No block to remove.', text)
  const start = begins[0] ?? -1
  const stop = ends[0] ?? -1
  if (begins.length !== 1 || ends.length !== 1 || stop <= start) {
    return refuse('The block markers are not in one clear place.', text)
  }

  const found = lines.slice(start, stop + 1)
  const expected = BLOCK_BODY.map((line) => line + eol)
  const same = found.length === expected.length && found.every((line, i) => line === expected[i])
  if (!same) return refuse('The block was edited, so it is left in place.', text)

  const result = [...lines.slice(0, start), ...lines.slice(stop + 1)].join('')
  return { ok: true, text: result }
}
