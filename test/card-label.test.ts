import { describe, expect, it } from 'vitest'
import { labelsFor, suggestName, sizeWords, type NamedCard } from '../src/core/card-label'

const card = (over: Partial<NamedCard> & { id: string }): NamedCard => ({ name: null, layout: null, sizeBytes: null, since: null, ...over })

describe('plain suggestions from what a card holds', () => {
  it('says the kind and the size, in words a person reads', () => {
    expect(suggestName('games-only', 125e9)).toBe('Games card, 125 GB')
    expect(suggestName('system-only', 16e9)).toBe('System card, 16 GB')
    expect(suggestName('system-and-games', 64e9)).toBe('System and games card, 64 GB')
  })

  it('says only the kind when the size is not known, and "Card" when nothing is known', () => {
    expect(suggestName('games-only', null)).toBe('Games card')
    expect(suggestName(null, null)).toBe('Card')
    expect(suggestName('unknown', 0)).toBe('Card')
  })

  it('uses MB for a small card and never shows a blank size', () => {
    expect(sizeWords(512e6)).toBe('512 MB')
    expect(sizeWords(0.4e6)).toBe('1 MB')
    expect(sizeWords(null)).toBeNull()
  })
})

describe('labels for cards', () => {
  it('uses the friendly name the person chose, not the disk name', () => {
    const out = labelsFor([card({ id: 'a', name: 'Travel card', sizeBytes: 32e9 })])
    expect(out.get('a')).toBe('Travel card')
  })

  it('tells two cards with the same name apart by size', () => {
    const out = labelsFor([card({ id: 'a', name: 'Travel', sizeBytes: 32e9 }), card({ id: 'b', name: 'Travel', sizeBytes: 128e9 })])
    expect(out.get('a')).toBe('Travel · 32 GB')
    expect(out.get('b')).toBe('Travel · 128 GB')
  })

  it('tells apart by the day remembered when the size is the same', () => {
    const out = labelsFor([
      card({ id: 'a', name: 'Travel', sizeBytes: 32e9, since: '2026-01-02' }),
      card({ id: 'b', name: 'Travel', sizeBytes: 32e9, since: '2026-03-04' })
    ])
    expect(out.get('a')).toBe('Travel · added 2026-01-02')
    expect(out.get('b')).toBe('Travel · added 2026-03-04')
  })

  it('numbers cards that stay the same, and gives every id a label', () => {
    const out = labelsFor([card({ id: 'a', sizeBytes: 64e9 }), card({ id: 'b', sizeBytes: 64e9 }), card({ id: 'c', name: 'Other', sizeBytes: 64e9 })])
    expect(out.get('a')).toBe('Card, 64 GB (1)')
    expect(out.get('b')).toBe('Card, 64 GB (2)')
    expect(out.get('c')).toBe('Other')
    expect(out.size).toBe(3)
  })

  it('suggests a name for a card with no name, from its content', () => {
    expect(labelsFor([card({ id: 'a', layout: 'games-only', sizeBytes: 125e9 })]).get('a')).toBe('Games card, 125 GB')
  })
})
