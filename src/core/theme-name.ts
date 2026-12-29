/*
 * A theme folder name as the card may hold it: letters, digits, _ . - and spaces. No leading ".", no slash. The
 * handheld script checks the same shape, and then that the folder and its theme.xml are there at start.
 * Lives here, not in handheld.ts, so changes.ts can use it without loading the handheld's script files.
 */
const THEME_NAME = /^[A-Za-z0-9_][A-Za-z0-9._ -]{0,79}$/

/** A theme name the handheld may be asked to use. */
export function isThemeName(value: unknown): value is string {
  return typeof value === 'string' && THEME_NAME.test(value) && !value.includes('..')
}
