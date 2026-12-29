import { describe, expect, it } from 'vitest'
import { cardMatches, sortCards, type FindableCard } from '../src/core/card-find'

// Twenty made-up cards: a few names repeated, several consoles, dates spread over three months.
const CONSOLES = [['gba', 'snes'], ['psp'], ['gba'], ['arcade', 'nes'], ['megadrive']]
const NAMES = ['Travel card', 'Games card', 'Kids card', 'Spare', 'Car card']
const cards: (FindableCard & { id: string })[] = Array.from({ length: 20 }, (_, i) => ({
  id: `card-${i + 1}`,
  name: i % 4 === 0 ? 'Travel card' : NAMES[i % NAMES.length]!,
  note: i === 7 ? 'In the drawer' : null,
  kind: i % 2 ? 'games' : 'system and games',
  consoles: CONSOLES[i % CONSOLES.length]!,
  lastSeen: i === 13 ? null : `2026-${String((i % 3) + 10).padStart(2, '0')}-${String((i % 27) + 1).padStart(2, '0')}T09:00:00.000Z`
}))

describe('finding one card among twenty', () => {
  it('shows every card for an empty search', () => {
    expect(cards.filter((c) => cardMatches(c, '   '))).toHaveLength(20)
  })

  it('finds cards by name, ignoring case', () => {
    const hits = cards.filter((c) => cardMatches(c, 'travel'))
    expect(hits.map((c) => c.id)).toEqual(['card-1', 'card-5', 'card-6', 'card-9', 'card-11', 'card-13', 'card-16', 'card-17'])
  })

  it('finds cards by console folder', () => {
    const hits = cards.filter((c) => cardMatches(c, 'PSP'))
    expect(hits.length).toBe(4)
    expect(hits.every((c) => c.consoles.includes('psp'))).toBe(true)
  })

  it('finds cards by the month or day last seen', () => {
    expect(cards.filter((c) => cardMatches(c, '2026-11')).length).toBeGreaterThan(0)
    expect(cards.filter((c) => cardMatches(c, '2026-11')).every((c) => c.lastSeen?.startsWith('2026-11'))).toBe(true)
    expect(cards.filter((c) => cardMatches(c, '2026-10-01')).map((c) => c.id)).toEqual(
      cards.filter((c) => c.lastSeen?.startsWith('2026-10-01')).map((c) => c.id)
    )
  })

  it('needs every word typed to match, so a name and a date narrow the list', () => {
    const hits = cards.filter((c) => cardMatches(c, 'travel 2026-10'))
    expect(hits.every((c) => c.name === 'Travel card' && c.lastSeen?.startsWith('2026-10'))).toBe(true)
    expect(cards.filter((c) => cardMatches(c, 'travel nothere'))).toHaveLength(0)
  })

  it('finds a note the person wrote', () => {
    expect(cards.filter((c) => cardMatches(c, 'drawer')).map((c) => c.id)).toEqual(['card-8'])
  })

  it('never matches a card on a word that is not in it', () => {
    expect(cards.filter((c) => cardMatches(c, 'megadrive'))).toHaveLength(4)
    expect(cards.filter((c) => cardMatches(c, 'zzz'))).toHaveLength(0)
  })
})

describe('ordering', () => {
  it('orders by name, A to Z', () => {
    const names = sortCards(cards, 'name').map((c) => c.name)
    expect([...names].sort((a, b) => a.localeCompare(b))).toEqual(names)
  })

  it('orders by last seen, newest first, with never-seen cards last', () => {
    const out = sortCards(cards, 'lastSeen')
    expect(out.at(-1)?.id).toBe('card-14')
    const dated = out.filter((c) => c.lastSeen !== null).map((c) => c.lastSeen as string)
    expect([...dated].sort().reverse()).toEqual(dated)
  })

  it('does not change the list it was given', () => {
    const before = cards.map((c) => c.id).join()
    sortCards(cards, 'lastSeen')
    expect(cards.map((c) => c.id).join()).toBe(before)
  })
})
