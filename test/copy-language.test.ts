import { describe, expect, it } from 'vitest'
import { findDuplicates } from '../src/core/duplicates'
import type { Game } from '../src/core/types'

const NAMES: Record<string, string> = { gb: 'Game Boy' }

function game(fileName: string, hasSave = false): Game {
  return {
    id: `gb/${fileName}`,
    consoleFolder: 'gb',
    consoleName: NAMES.gb!,
    fileName,
    title: fileName.replace(/\.[^.]+$/, ''),
    bytes: 1,
    hasSave
  }
}

/* The person's language comes before region and revision, and the reason says which. Language is read from the name only. */
describe('the language step in the suggestion', () => {
  it('keeps the copy in the person\u2019s language over the one in the preferred region', () => {
    const group = findDuplicates(
      [game('Tetra (Europe) (En,Fr,De).gb'), game('Tetra (USA) (Fr).gb')],
      'USA',
      undefined,
      'English'
    )[0]!
    expect(group.copies.find((c) => c.suggestedKeep)!.game.fileName).toBe('Tetra (Europe) (En,Fr,De).gb')
    expect(group.keepReason).toBe('Its name says it is in English, your language.')
  })

  it('keeps the copy in the person\u2019s language over a newer revision', () => {
    const group = findDuplicates(
      [game('Tetra (USA) (Rev 2) (Fr).gb'), game('Tetra (USA) (Rev 1) (En).gb')],
      undefined,
      undefined,
      'English'
    )[0]!
    expect(group.copies.find((c) => c.suggestedKeep)!.game.fileName).toBe('Tetra (USA) (Rev 1) (En).gb')
  })

  it('a region is not a language: a USA mark does not match English', () => {
    const group = findDuplicates([game('Tetra (USA).gb'), game('Tetra (Europe).gb')], undefined, undefined, 'English')[0]!
    expect(group.keepReason).toMatch(/Couldn\u2019t tell|Pick one/)
    expect(group.copies.some((c) => c.suggestedKeep)).toBe(false)
  })

  it('without a language, the region and revision steps decide as before', () => {
    const group = findDuplicates([game('Tetra (Europe).gb'), game('Tetra (USA).gb')], 'Europe')[0]!
    expect(group.copies.find((c) => c.suggestedKeep)!.game.fileName).toBe('Tetra (Europe).gb')
    expect(group.keepReason).toBe('It is from Europe, the region you prefer.')
  })

  it('a save still decides before the language', () => {
    const group = findDuplicates(
      [game('Tetra (Fr).gb', true), game('Tetra (En).gb')],
      undefined,
      undefined,
      'English'
    )[0]!
    expect(group.copies.find((c) => c.suggestedKeep)!.game.fileName).toBe('Tetra (Fr).gb')
  })
})
