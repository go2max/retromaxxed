import { describe, expect, it } from 'vitest'
import { countsAsGame } from '../src/core/game-import'

// A set (a .cue and its .bin) is one game: the sheet counts, its tracks do not. A file on its own counts.
describe('countsAsGame', () => {
  it('counts a file on its own', () => {
    expect(countsAsGame({ group: null, name: 'Mario.gba' })).toBe(true)
  })
  it('counts the sheet of a set, and not its track', () => {
    expect(countsAsGame({ group: 'disc', name: 'Disc.cue' })).toBe(true)
    expect(countsAsGame({ group: 'disc', name: 'Disc.bin' })).toBe(false)
  })
  it('counts a playlist and a multi-disc sheet', () => {
    expect(countsAsGame({ group: 'set', name: 'Game.m3u' })).toBe(true)
    expect(countsAsGame({ group: 'set', name: 'Game.GDI' })).toBe(true)
  })
})
