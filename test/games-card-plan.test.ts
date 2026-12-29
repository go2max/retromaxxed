import { describe, expect, it } from 'vitest'
import { cardPlanFor, SECOND_CARD_NAME_SUGGESTED } from '../src/core/games-card-plan'
import { SYSTEMS } from '../src/core/systems'

describe('cardPlanFor', () => {
  it('suggests ROMS2 for a system that says to take out the second SD card', () => {
    const plan = cardPlanFor(['Remove the second SD card before the first start-up, and put it back only after the installation has finished.'])
    expect(plan).toMatchObject({ cards: 'two', suggestedName: SECOND_CARD_NAME_SUGGESTED })
  })

  it('asks, with no name, when the warnings say nothing about a second card', () => {
    expect(cardPlanFor([])).toEqual({ cards: 'ask' })
    expect(cardPlanFor(['Flash with Rufus on Windows.'])).toEqual({ cards: 'ask' })
  })

  it('matches the real systems data: dArkOSRE is two cards, its warnings say so', () => {
    const darkosre = SYSTEMS.find((s) => s.id === 'darkosre')
    expect(darkosre).toBeDefined()
    expect(cardPlanFor(darkosre!.warnings).cards).toBe('two')
  })
})
