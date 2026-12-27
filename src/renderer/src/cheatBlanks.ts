/**
 * Blanks in public cheat codes: "??", or runs of "X" or "?" where a digit should be. A code with blanks is never
 * added as it is. The person fills the blanks in, in order, with hexadecimal digits.
 *
 * "X" is a blank only on consoles whose codes are hexadecimal. On consoles whose codes use letters (NES, Famicom,
 * Genesis, Mega Drive) an X is a real letter, so only "?" counts there.
 */

/** Consoles whose codes use letters as well as digits. Only "?" is a blank on these. */
const LETTER_CODE_CONSOLES = new Set(['nes', 'famicom', 'genesis', 'megadrive'])
/** Consoles whose codes use "?" as a real separator, as in the NES form AAAA?CC:VV. */
const SEPARATOR_CONSOLES = new Set(['nes', 'famicom'])
const NES_SEPARATOR = /^[0-9A-F]{4}\?/i

/** Places in the code (by character index) where a value is still missing. Empty when the code is complete. */
export function blankPositions(consoleFolder: string, code: string): number[] {
  const folder = String(consoleFolder).toLowerCase()
  const hexCodes = !LETTER_CODE_CONSOLES.has(folder)
  // On NES the "?" after four digits is part of the code's form, not a blank.
  const separator = SEPARATOR_CONSOLES.has(folder) && NES_SEPARATOR.test(code) ? 4 : -1
  const found: number[] = []
  for (let i = 0; i < code.length; i++) {
    const ch = code[i]
    if (ch === '?') {
      if (i !== separator) found.push(i)
    } else if (hexCodes && (ch === 'X' || ch === 'x')) {
      found.push(i)
    }
  }
  return found
}

/** The muted hint for a number of missing characters. */
export function blankHelp(count: number): string {
  return `Fill in ${count} ${count === 1 ? 'character' : 'characters'}, 0-9 or A-F.`
}

/**
 * Puts the typed characters into the blanks, in order. Spaces and dashes in the typed text are ignored. Returns the
 * filled code, which still needs checkCode. Nothing is filled when the count is wrong or a character isn't 0-9 or A-F.
 */
export function fillBlanks(consoleFolder: string, code: string, typed: string): { ok: true; code: string } | { ok: false; problem: string } {
  const positions = blankPositions(consoleFolder, code)
  const fill = Array.from(String(typed).replace(/[\s-]/g, '').toUpperCase())
  if (positions.length === 0 || fill.length !== positions.length || !fill.every((ch) => /^[0-9A-F]$/.test(ch))) {
    return { ok: false, problem: blankHelp(positions.length) }
  }
  // Split by UTF-16 unit, the same units the positions were counted in.
  const chars = code.split('')
  positions.forEach((at, i) => {
    chars[at] = fill[i]!
  })
  return { ok: true, code: chars.join('') }
}
