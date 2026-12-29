import { describe, expect, it } from 'vitest'
import { cardRoles, emptyFact, TAKE_OUT_HELP, type RoleCard } from '../src/core/card-roles'

const card = (id: string, over: Partial<RoleCard> = {}): RoleCard => ({ id, name: id, size: 64e9, hasSystem: null, empty: null, ...over })

describe('cardRoles', () => {
  it('gives roles only when both facts are known and clear', () => {
    const cards = [card('old', { hasSystem: true, empty: false, size: 64e9 }), card('new', { hasSystem: false, empty: true, size: 32e9 })]
    expect(cardRoles(cards)).toEqual({ status: 'roles', oldId: 'old', newId: 'new' })
  })

  it('asks when a fact is not known, never a guess', () => {
    expect(cardRoles([card('a', { hasSystem: true, empty: false }), card('b', { hasSystem: false })])).toEqual({ status: 'ask', help: null, ids: ['a', 'b'] })
    expect(cardRoles([card('a', { hasSystem: true, empty: false }), card('b')]).status).toBe('ask')
  })

  it('asks when two cards both have a system, or both are empty', () => {
    const both = [card('a', { hasSystem: true, empty: false }), card('b', { hasSystem: true, empty: false, size: 32e9 })]
    expect(cardRoles(both).status).toBe('ask')
    const empties = [card('a', { hasSystem: false, empty: true }), card('b', { hasSystem: false, empty: true, size: 32e9 })]
    expect(cardRoles(empties).status).toBe('ask')
  })

  it('shows the take-out help for two cards that look alike', () => {
    const alike = [card('a', { hasSystem: true, empty: false }), card('b', { hasSystem: true, empty: false })]
    expect(cardRoles(alike)).toEqual({ status: 'ask', help: TAKE_OUT_HELP, ids: ['a', 'b'] })
  })

  it('never answers roles with one card, so the erased card is never chosen for the person', () => {
    expect(cardRoles([card('only', { hasSystem: false, empty: true })]).status).toBe('ask')
    expect(cardRoles([card('only', { hasSystem: true, empty: false })]).status).toBe('ask')
  })

  it('never names the same card as both old and new', () => {
    const same = [card('a', { hasSystem: true, empty: true }), card('b', { hasSystem: false, empty: false })]
    expect(cardRoles(same).status).toBe('ask')
    const bad = [card('a', { hasSystem: true, empty: true }), card('a', { hasSystem: true, empty: true })]
    expect(cardRoles(bad).status).toBe('ask')
  })
})

describe('emptyFact', () => {
  it('is empty when every partition is listed and holds only hidden entries', () => {
    expect(emptyFact([[], ['.Trashes', 'System Volume Information']])).toBe(true)
  })

  it('is not empty when any visible entry is there', () => {
    expect(emptyFact([[], ['roms.txt']])).toBe(false)
    expect(emptyFact([['EASYROMS']])).toBe(false)
  })

  it('is unknown, never empty, when a partition could not be listed or is not mounted', () => {
    expect(emptyFact([[], null])).toBeNull()
    expect(emptyFact([])).toBeNull()
  })
})
