/**
 * The colour theme choice: follow the computer, force Light or Dark, or one of the "More looks" (#371).
 * Electron-free, so the tests can load it. The main process reads and saves the choice; the window only sends one word.
 */
import { findLook, LOOK_IDS } from './looks'

/** The three choices that were always there. Their colours stay in styles.css. */
export const THEME_CHOICES = ['system', 'light', 'dark'] as const
/** The choices under "More looks". Each one is a set of colours in looks.ts. */
export const LOOK_CHOICES: readonly string[] = LOOK_IDS
export type ThemeChoice = (typeof THEME_CHOICES)[number] | (typeof LOOK_CHOICES)[number]

export const DEFAULT_THEME: ThemeChoice = 'system'

/** Any saved value that is not one of the known words becomes System. */
export function readThemeChoice(value: unknown): ThemeChoice {
  if (typeof value !== 'string') return DEFAULT_THEME
  if ((THEME_CHOICES as readonly string[]).includes(value) || findLook(value)) return value as ThemeChoice
  return DEFAULT_THEME
}

/** The name of the saved-choice file, kept in the app's own data folder. */
export const THEME_FILE = 'theme.json'
