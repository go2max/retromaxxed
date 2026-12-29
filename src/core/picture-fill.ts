import { describeName } from './duplicates'
import type { CropPreset } from './art-crop'

/*
 * Values the app can fill in for pictures, with the reason for each. Electron-free, so the tests can load it.
 * Rules for both ways are in docs/maintainers/filling-in.md. Each function answers "can tell" or "can't tell"; it never
 * guesses. The window shows the value with its reason and a Change button, and a value the person picked is never
 * replaced (see keepFill).
 */

/** The usual longest side for a picture on these handhelds. The same as the shrink tool's default. */
export const USUAL_PICTURE_SIDE = 480

/** Where a filled-in value came from. Shown in the reason line, so the person knows what to trust. */
export type FillSource = 'card' | 'picture' | 'usual' | 'name' | 'none'

export interface SizeFill {
  /** The longest side to use, in pixels. */
  side: number
  /** True when the screen's own size is known. False means the usual size is only suggested. */
  known: boolean
  source: FillSource
  reason: string
}

/**
 * The size to suggest for a picture. Uses the screen's size when the card says it (screenSide), else the usual size,
 * marked as suggested. Never a guess about a screen the app can't see.
 */
export function suggestPictureSide(screenSide: number | null): SizeFill {
  if (screenSide !== null && Number.isInteger(screenSide) && screenSide > 0) {
    return { side: screenSide, known: true, source: 'card', reason: `Your handheld's screen, read from this card, is ${screenSide} pixels across, so this is the size to use.` }
  }
  return {
    side: USUAL_PICTURE_SIDE,
    known: false,
    source: 'usual',
    reason: `The screen size of this handheld isn't known, so the usual size, ${USUAL_PICTURE_SIDE} pixels, is suggested. Change to pick another.`
  }
}

export interface CropFill {
  /** The part to keep, or null when it can't be read: the person chooses. */
  preset: CropPreset | null
  source: FillSource
  reason: string
}

/** The 4:3 shape of the usual screen (640 by 480). A picture already that shape keeps the whole picture. */
const SCREEN_RATIO = 4 / 3

/** Suggests the part to keep: the middle, in the screen's shape. Asked when the picture's size can't be read. */
export function suggestCrop(width: number, height: number, screen: { width: number; height: number } | null = null): CropFill {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    return { preset: null, source: 'none', reason: "The picture's size can't be read, so you choose the part to keep." }
  }
  // The crop choices are 4:3, so a screen of another shape is left to the person. A screen size the card doesn't give is not guessed.
  if (screen && Math.abs(screen.width / screen.height - SCREEN_RATIO) >= 0.02) {
    return { preset: null, source: 'card', reason: `Your handheld's screen, read from this card, is ${screen.width} × ${screen.height}, which isn't 4:3. You choose the part to keep.` }
  }
  if (Math.abs(width / height - SCREEN_RATIO) < 0.02) {
    return { preset: 'whole', source: 'picture', reason: 'This picture already has the screen\u2019s shape, so the whole picture is kept.' }
  }
  return {
    preset: 'screen',
    source: 'picture',
    reason: 'Keeps the middle part, in the screen\u2019s 4:3 shape. Change to keep the whole picture or a square.'
  }
}

export interface GameCandidate {
  id: string
  consoleFolder: string
  fileName: string
}

export type GameFill =
  | { status: 'one'; gameId: string; source: 'name'; reason: string }
  | { status: 'none'; reason: string }
  | { status: 'many'; reason: string }

/**
 * The game a picture belongs to, by its file name. Only when exactly one game in the same console has that clean
 * title. No match, or more than one, is never guessed: the person picks.
 */
export function suggestPictureGame(pictureFileName: string, consoleFolder: string, games: GameCandidate[]): GameFill {
  const wanted = describeName(pictureFileName, consoleFolder)
  if (wanted.titleKey === '') return { status: 'none', reason: "The picture's name doesn't give a title, so you pick the game." }
  const folder = consoleFolder.toLowerCase()
  const matches = games.filter((g) => g.consoleFolder.toLowerCase() === folder && describeName(g.fileName, g.consoleFolder).titleKey === wanted.titleKey)
  if (matches.length === 1) {
    return { status: 'one', gameId: matches[0]!.id, source: 'name', reason: `Its name matches ${matches[0]!.fileName}, the only game with this title here.` }
  }
  if (matches.length === 0) return { status: 'none', reason: 'No game here has this title, so you pick the game.' }
  return { status: 'many', reason: `${matches.length} games here have this title, so you pick one.` }
}

/**
 * Whether a filled-in value may still be shown: the card and the game must be the same as when it was filled in.
 * A change of card or game clears it, so a value from one card never shows on another.
 */
export function keepFill(filled: { cardId: string; gameId: string }, now: { cardId: string; gameIds: ReadonlySet<string> }): boolean {
  return filled.cardId === now.cardId && now.gameIds.has(filled.gameId)
}

/**
 * The screen size from a DTB summary line, "Picture size: 640 × 480 pixels" (see dtb-inspect.ts). Null when no such
 * line is there or the numbers are not usable: the size is then "not known".
 */
export function screenSizeFromSummary(lines: readonly string[]): { width: number; height: number } | null {
  for (const line of lines) {
    const m = /^Picture size: (\d+) × (\d+) pixels$/.exec(line.trim())
    if (!m) continue
    const width = Number(m[1])
    const height = Number(m[2])
    if (Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0) return { width, height }
  }
  return null
}

/**
 * Whether "Do it for me" may fill in the part to keep now. Only once the picture's size is known, the level is
 * "Do it for me", the person has not chosen a part, and it has not been filled in already.
 */
export function shouldFillCrop(state: { level: 'auto' | 'technical' | null; sizeKnown: boolean; personChose: boolean; alreadyFilled: boolean }): boolean {
  // Both ways once answered: the same suggestion. "Let me decide" shows it with its reason and every part to keep.
  return state.level !== null && state.sizeKnown && !state.personChose && !state.alreadyFilled
}
