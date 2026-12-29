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
