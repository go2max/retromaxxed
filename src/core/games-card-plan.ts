/**
 * Whether the system uses one card or two, and the name a second (games) card should have. Electron-free.
 *
 * Read from the system's own warnings (data/systems.json): a system that tells you to take out "the second SD card"
 * runs with two cards. Only then is a name suggested, ROMS2, the name the dArkOS guide gives a second card, so the two
 * cards are not mixed up. Any other system: nothing is suggested, and the person is asked.
 */
export const SECOND_CARD_NAME_SUGGESTED = 'ROMS2'

export type CardPlan =
  | { cards: 'two'; suggestedName: string; reason: string }
  | { cards: 'ask' }

export function cardPlanFor(warnings: readonly string[]): CardPlan {
  const says = warnings.some((w) => /second sd card/i.test(w))
  if (!says) return { cards: 'ask' }
  return {
    cards: 'two',
    suggestedName: SECOND_CARD_NAME_SUGGESTED,
    reason: 'This system runs with two cards. The dArkOS guide names the second one ROMS2, so the two cards are not mixed up.'
  }
}

/**
 * The name the Format screen suggests for a games card. From the chosen system when there is one (its warnings give the
 * name and the reason); without a system, or one that doesn't say, ROMS2 is still suggested, with the general reason.
 * The person can change it. The main process checks any name with normalizeLabel (src/core/flash/format-plan.ts).
 */
export const USUAL_SECOND_CARD_REASON = 'ROMS2 is the usual name for a second card, so the two cards are not mixed up. Change it if your system needs another.'

export interface GamesCardName {
  name: string
  reason: string
  from: 'system' | 'usual'
}

export function gamesCardNameFor(warnings: readonly string[] | null): GamesCardName {
  if (warnings === null) return { name: SECOND_CARD_NAME_SUGGESTED, reason: USUAL_SECOND_CARD_REASON, from: 'usual' }
  const plan = cardPlanFor(warnings)
  if (plan.cards === 'two') return { name: plan.suggestedName, reason: plan.reason, from: 'system' }
  return { name: SECOND_CARD_NAME_SUGGESTED, reason: USUAL_SECOND_CARD_REASON, from: 'usual' }
}

/** The name in the field after a suggestion arrives: the suggestion, unless the person has typed in the field. */
export function nameAfterSuggestion(current: string, suggested: string, typedByPerson: boolean): string {
  return typedByPerson ? current : suggested
}
