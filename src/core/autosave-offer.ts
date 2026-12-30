/**
 * "Write in-game saves to the card": the setting the app offers for a new card, and the one quiet line on the Saves
 * tab for an older card whose handheld writes saves only when a game closes. Pure rules; the main process reads the
 * card and passes the facts in. Rules for filled-in values are in docs/maintainers/filling-in.md.
 */

/** The handheld setting's id, as in data/handheld-settings.json (RetroArch's autosave_interval, in seconds). */
export const AUTOSAVE_CHOICE = 'autosave_interval'

export const AUTOSAVE_VALUES = ['0', '60', '300', '600'] as const
export type AutosaveValue = (typeof AUTOSAVE_VALUES)[number]

export const AUTOSAVE_DEFAULT: AutosaveValue = '60'
export const AUTOSAVE_LABEL = 'Write in-game saves to the card'
export const AUTOSAVE_REASON = 'so a flat battery loses at most a minute'

export const AUTOSAVE_WORDS: Record<AutosaveValue, string> = {
  '0': 'off',
  '60': 'every minute',
  '300': 'every 5 minutes',
  '600': 'every 10 minutes'
}

/** The values the Change button offers, in the order the setting lists them. */
export const AUTOSAVE_OPTIONS: { value: AutosaveValue; label: string }[] = AUTOSAVE_VALUES.map((value) => ({
  value,
  label: AUTOSAVE_WORDS[value]
}))

export function isAutosaveValue(value: unknown): value is AutosaveValue {
  return typeof value === 'string' && (AUTOSAVE_VALUES as readonly string[]).includes(value)
}

/**
 * The value to send with the handheld app's install. Only when the person said yes (the caller passes null otherwise),
 * and never over a choice already on the card: the card's own choice wins. Null means "write nothing".
 */
export function autosaveToInstall(cardChoices: Record<string, string> | null, chosen: string | null): AutosaveValue | null {
  if (!isAutosaveValue(chosen)) return null
  if (cardChoices === null) return null
  return cardChoices[AUTOSAVE_CHOICE] === undefined ? chosen : null
}

/**
 * The Saves tab's one quiet line. Shown only when the handheld's own report says saves are written only on closing,
 * and the person has not said "Not for this card" for this card. No report, a damaged report, or "already on": no line.
 */
export function autosaveLineShown(report: { savesOnClose: boolean | null } | null, dismissed: boolean): boolean {
  if (report === null || report.savesOnClose !== true) return false
  return !dismissed
}
