import { describe, expect, it } from 'vitest'
import { blankHelp, blankPositions, fillBlanks } from '../src/renderer/src/cheatBlanks'
import { filterCodes, groupLists, hasCode, sameCodes } from '../src/renderer/src/cheatDraft'

describe('blank positions', () => {
  it('counts question marks as blanks on any console', () => {
    expect(blankPositions('snes', '80??ED01')).toEqual([2, 3])
    expect(blankPositions('genesis', 'AB??EFGH')).toEqual([2, 3])
  })

  it('counts X as a blank only on hexadecimal consoles', () => {
    expect(blankPositions('snes', '80X5ED01')).toEqual([2])
    expect(blankPositions('snes', '80x5ED01')).toEqual([2])
    expect(blankPositions('gba', '0200XXXX+0001')).toEqual([4, 5, 6, 7])
    expect(blankPositions('gb', '01XXDD1')).toEqual([2, 3])
  })

  it('keeps X as a real letter on NES, Famicom, Genesis and Mega Drive', () => {
    expect(blankPositions('nes', 'SXIOPO')).toEqual([])
    expect(blankPositions('famicom', 'AXXXXXXX')).toEqual([])
    expect(blankPositions('genesis', 'ABXDEFGH')).toEqual([])
    expect(blankPositions('megadrive', 'XXXXXXXX')).toEqual([])
  })

  it('treats the question mark in the NES form AAAA?CC:VV as part of the code', () => {
    expect(blankPositions('nes', '8000?CC:01')).toEqual([])
    expect(blankPositions('nes', '8000?00:01')).toEqual([])
    expect(blankPositions('nes', '8000?0:0?')).toEqual([8])
    expect(blankPositions('nes', '80??:01')).toEqual([2, 3])
    expect(blankPositions('nes', '????:??')).toEqual([0, 1, 2, 3, 5, 6])
  })

  it('finds no blanks in a complete code', () => {
    expect(blankPositions('snes', 'C29B-EF0F')).toEqual([])
    expect(blankPositions('psx', '8008D8FC+0009')).toEqual([])
  })
})

describe('filling blanks', () => {
  it('fills the blanks in order and ignores spaces and dashes', () => {
    expect(fillBlanks('snes', '80??ED01', 'a1')).toEqual({ ok: true, code: '80A1ED01' })
    expect(fillBlanks('snes', '80??ED01', '1 F')).toEqual({ ok: true, code: '801FED01' })
    expect(fillBlanks('snes', '80??ED01', '0-')).toEqual({ ok: false, problem: blankHelp(2) })
  })

  it('needs exactly as many characters as there are blanks, all 0-9 or A-F', () => {
    expect(fillBlanks('snes', '80??ED01', 'A')).toEqual({ ok: false, problem: 'Fill in 2 characters, 0-9 or A-F.' })
    expect(fillBlanks('snes', '80??ED01', 'ABC')).toEqual({ ok: false, problem: 'Fill in 2 characters, 0-9 or A-F.' })
    expect(fillBlanks('snes', '80??ED01', 'GH')).toEqual({ ok: false, problem: 'Fill in 2 characters, 0-9 or A-F.' })
  })

  it('fills a single missing character with the singular wording', () => {
    expect(fillBlanks('snes', '80X5ED01', '7')).toEqual({ ok: true, code: '8075ED01' })
    expect(fillBlanks('snes', '80X5ED01', 'Q')).toEqual({ ok: false, problem: 'Fill in 1 character, 0-9 or A-F.' })
  })

  it('fills the NES blank without touching the form separator', () => {
    expect(fillBlanks('nes', '8000?0:0?', '5')).toEqual({ ok: true, code: '8000?0:05' })
  })
})

describe('draft helpers', () => {
  const a = { description: 'Infinite lives', code: 'AAAA', enabled: true }
  const b = { description: 'Big jump', code: 'BBBB', enabled: false }

  it('compares sets of codes by content and order', () => {
    expect(sameCodes([a, b], [{ ...a }, { ...b }])).toBe(true)
    expect(sameCodes([a, b], [b, a])).toBe(false)
    expect(sameCodes([a], [{ ...a, enabled: false }])).toBe(false)
    expect(sameCodes([], [])).toBe(true)
  })

  it('finds a code already in the list by its stored form', () => {
    expect(hasCode([a], 'AAAA')).toBe(true)
    expect(hasCode([a], 'aaaa')).toBe(false)
  })

  it('filters by description or code, ignoring case and spaces around the text', () => {
    expect(filterCodes([a, b], '  LIVES ')).toEqual([a])
    expect(filterCodes([a, b], 'bbb')).toEqual([b])
    expect(filterCodes([a, b], '')).toEqual([a, b])
    expect(filterCodes([a, b], 'nothing here')).toEqual([])
  })

  it('groups lists by device, with General for lists without one', () => {
    const groups = groupLists([
      { name: 'One (Game Genie)', device: 'Game Genie', url: 'u', exact: true },
      { name: 'Two', device: null, url: 'u', exact: false },
      { name: 'Three (Game Genie)', device: 'Game Genie', url: 'u', exact: true }
    ])
    expect(groups.map((g) => g.label)).toEqual(['Game Genie', 'General'])
    expect(groups[0]!.lists.map((l) => l.index)).toEqual([0, 2])
    expect(groups[1]!.lists.map((l) => l.index)).toEqual([1])
  })
})
