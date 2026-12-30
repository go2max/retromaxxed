import { describe, expect, it } from 'vitest'
import { extrasOf, findDuplicates, ticksFor } from '../src/core/duplicates'
import type { Game } from '../src/core/types'

function game(fileName: string, hasSave = false): Game {
  return { id: `gb/${fileName}`, consoleFolder: 'gb', consoleName: 'Game Boy', fileName, title: fileName, bytes: 1, hasSave }
}

const group = findDuplicates([game('Tetra (USA).gb'), game('Tetra (Europe).gb'), game('Tetra (Japan).gb')], 'Europe')[0]!
const keep = 'gb/Tetra (Europe).gb'
const usa = 'gb/Tetra (USA).gb'
const japan = 'gb/Tetra (Japan).gb'

describe('only the copies the person ticked may be set aside', () => {
  it('gives back exactly the ticked copies, in the group order', () => {
    expect(ticksFor(group, keep, [japan])).toEqual([japan])
    expect(ticksFor(group, keep, [japan, usa])).toEqual([japan, usa])
  })

  it('gives nothing when nothing is ticked: an unticked copy never moves', () => {
    expect(ticksFor(group, keep, [])).toBeNull()
  })

  it('refuses the kept copy, a copy from another group, and a repeated copy', () => {
    expect(ticksFor(group, keep, [keep])).toBeNull()
    expect(ticksFor(group, keep, ['gb/Other (USA).gb'])).toBeNull()
    expect(ticksFor(group, keep, [usa, usa])).toBeNull()
  })

  it('refuses a kept copy that is not in the group', () => {
    expect(ticksFor(group, 'gb/Other (USA).gb', [usa])).toBeNull()
  })
})

describe('which copy stays is the person\'s choice, and the app suggests only on facts', () => {
  it('suggests nothing when both copies have a save, and says the person chooses', () => {
    const both = findDuplicates([game('Tetra (USA).gb', true), game('Tetra (Europe).gb', true)], 'Europe')[0]!
    expect(both.copies.some((c) => c.suggestedKeep)).toBe(false)
    expect(both.keepReason).toMatch(/Both copies have a save.*Pick the one to keep/)
  })

  it('still suggests the one copy that has a save', () => {
    const one = findDuplicates([game('Tetra (USA).gb', true), game('Tetra (Europe).gb')], 'Europe')[0]!
    expect(one.copies[0]!.game.fileName).toBe('Tetra (USA).gb')
    expect(one.copies[0]!.suggestedKeep).toBe(true)
  })

  it('takes the copy the person chose as the kept one: the others are the extras, and those with a save are left out', () => {
    const group = findDuplicates([game('Tetra (USA).gb'), game('Tetra (Europe).gb', true), game('Tetra (Japan).gb')])[0]!
    expect(extrasOf(group, 'gb/Tetra (Japan).gb').map((c) => c.game.fileName)).toEqual(['Tetra (USA).gb'])
    expect(extrasOf(group, null)).toEqual([])
  })
})
