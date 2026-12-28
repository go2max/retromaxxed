/**
 * The colour theme choice: follow the computer, or force Light or Dark. Electron-free, so the tests can load it.
 * The main process reads and saves the choice; the window only sends one of these three words.
 */

export const THEME_CHOICES = ['system', 'light', 'dark'] as const
export type ThemeChoice = (typeof THEME_CHOICES)[number]

export const DEFAULT_THEME: ThemeChoice = 'system'

/** Any saved value that is not one of the three words becomes System. */
export function readThemeChoice(value: unknown): ThemeChoice {
  return typeof value === 'string' && (THEME_CHOICES as readonly string[]).includes(value) ? (value as ThemeChoice) : DEFAULT_THEME
}

/** The name of the saved-choice file, kept in the app's own data folder. */
export const THEME_FILE = 'theme.json'
