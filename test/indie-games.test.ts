import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import {
  checkIndieFile, checkIndieForm, countsAsTester, indieTestersOpen, INDIE_MAX_BYTES, isDuplicate, looksCommercial,
  nextNudge, ownsSource, testerVerdict, weeklyActions, type IndieConsole, type TesterMarks
} from '../src/core/indie-games'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

/* Made-up game files with the right headers. None is a real game; the bytes are zeros with the header filled in. */

function gb(size = 0x8000, broken = false): Uint8Array {
  const rom = new Uint8Array(size)
  let x = 0
  for (let i = 0x134; i <= 0x14c; i++) x = (x - rom[i]! - 1) & 0xff
  rom[0x14d] = broken ? (x + 1) & 0xff : x
  return rom
}
function gba(size = 0x2000, broken = false): Uint8Array {
  const rom = new Uint8Array(size)
  rom[0xb2] = 0x96
  let sum = 0
  for (let i = 0xa0; i <= 0xbc; i++) sum = (sum + rom[i]!) & 0xff
  rom[0xbd] = broken ? 0x00 : ((-(sum + 0x19)) & 0xff)
  return rom
}
function nes(size = 0x4000): Uint8Array {
  const rom = new Uint8Array(size)
  rom.set([0x4e, 0x45, 0x53, 0x1a])
  return rom
}
function md(size = 0x400): Uint8Array {
  const rom = new Uint8Array(size)
  rom.set([0x53, 0x45, 0x47, 0x41], 0x100)
  return rom
}

const facts = (console: IndieConsole, whole: Uint8Array, bytes = whole.length) => ({ console, bytes, head: whole.subarray(0, 512), whole })
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')

const goodForm = {
  console: 'Game Boy Advance', title: 'Test Game', players: 1, licence: 'MIT', source: 'https://github.com/someone/test-game',
  statementsTicked: { mine: true, open: true, complete: true, noAds: true }
}

describe('indie games: the form', () => {
  it('accepts a complete form', () => {
    expect(checkIndieForm(goodForm)).toBeNull()
  })
  it('refuses a console not taken yet, a closed licence, a bad source link and a missing statement', () => {
    expect(checkIndieForm({ ...goodForm, console: 'PS2' })).toBe('console')
    expect(checkIndieForm({ ...goodForm, licence: 'Proprietary' })).toBe('licence')
    expect(checkIndieForm({ ...goodForm, source: 'http://github.com/a/b' })).toBe('source')
    expect(checkIndieForm({ ...goodForm, source: 'https://github.com/a/b/tree/main' })).toBe('source')
    expect(checkIndieForm({ ...goodForm, statementsTicked: { ...goodForm.statementsTicked, noAds: false } })).toBe('statements')
  })
  it('refuses a player count out of range and a title that is too long', () => {
    expect(checkIndieForm({ ...goodForm, players: 0 })).toBe('form')
    expect(checkIndieForm({ ...goodForm, players: 1.5 })).toBe('form')
    expect(checkIndieForm({ ...goodForm, title: 'x'.repeat(201) })).toBe('form')
  })
  it('the form file lists the same consoles and licences as the rules', () => {
    const yml = readFileSync(fileURLToPath(new URL('../library/issue-template/game.yml', import.meta.url)), 'utf8')
    for (const c of ['Game Boy', 'Game Boy Color', 'Game Boy Advance', 'NES', 'Mega Drive']) expect(yml).toContain(`- ${c}\n`)
    for (const l of ['MIT', 'GPL-3.0-only', 'CC0-1.0']) expect(yml).toContain(`- ${l}\n`)
  })
})

describe('indie games: the file checks', () => {
  it('passes a Game Boy, a Game Boy Advance, a NES and a Mega Drive file with the right headers', () => {
    expect(checkIndieFile(facts('Game Boy', gb()))).toBeNull()
    expect(checkIndieFile(facts('Game Boy Advance', gba()))).toBeNull()
    expect(checkIndieFile(facts('NES', nes()))).toBeNull()
    expect(checkIndieFile(facts('Mega Drive', md()))).toBeNull()
  })
  it('refuses a damaged header on Game Boy and Game Boy Advance', () => {
    expect(checkIndieFile(facts('Game Boy', gb(0x8000, true)))).toBe('header')
    expect(checkIndieFile(facts('Game Boy Advance', gba(0x2000, true)))).toBe('header')
  })
  it('refuses a file of the wrong kind for its console', () => {
    expect(checkIndieFile(facts('NES', gba()))).toBe('type')
    expect(checkIndieFile(facts('Mega Drive', nes()))).toBe('type')
    expect(checkIndieFile(facts('Game Boy', new Uint8Array(10)))).toBe('type')
  })
  it('refuses a file over its console size before reading it, and a file whose size does not match what was read', () => {
    const big = new Uint8Array(0x10)
    expect(checkIndieFile({ console: 'Game Boy', bytes: INDIE_MAX_BYTES['Game Boy'] + 1, head: big, whole: big })).toBe('size')
    expect(checkIndieFile({ console: 'NES', bytes: 0x4000, head: big, whole: big })).toBe('header')
  })
  it('refuses a file that is already listed, by its SHA-256', () => {
    const file = gba()
    expect(isDuplicate(sha(file), [sha(file)])).toBe(true)
    expect(isDuplicate(sha(file), [sha(gba(0x2000, false).map((b, i) => (i === 0 ? 1 : b)))])).toBe(false)
  })
})

describe('indie games: titles and owners', () => {
  it('refuses a known commercial title whatever its case or punctuation', () => {
    expect(looksCommercial('POKEMON red!')).toBe(true)
    expect(looksCommercial('Super Mario Bros.')).toBe(true)
    expect(looksCommercial('Pixel Quest')).toBe(false)
  })
  it('asks a person when the account does not match the source owner; a maintainer can say yes', () => {
    expect(ownsSource('someone', 'https://github.com/someone/test-game')).toBe('owner')
    expect(ownsSource('SOMEONE', 'https://github.com/someone/test-game')).toBe('owner')
    expect(ownsSource('stranger', 'https://github.com/someone/test-game')).toBe('ask')
    expect(ownsSource('stranger', 'https://github.com/someone/test-game', true)).toBe('owner')
  })
})

const mark = (o: Partial<TesterMarks> = {}): TesterMarks => ({
  login: 'tester', accountDays: 200, isDeveloper: false, minutesPlayed: 30, starts: true, complete: true,
  advertOrDemo: false, looksStolen: false, crashed: '', fun: true, notes: '', ...o
})

describe('indie games: testers', () => {
  it('counts only a tester who is not the developer, is 90 days old and played 20 minutes', () => {
    expect(countsAsTester(mark())).toBe(true)
    expect(countsAsTester(mark({ isDeveloper: true }))).toBe(false)
    expect(countsAsTester(mark({ accountDays: 89 }))).toBe(false)
    expect(countsAsTester(mark({ minutesPlayed: 19 }))).toBe(false)
  })
  it('passes with two different counted testers who say yes, and waits with one', () => {
    expect(testerVerdict([mark({ login: 'a' }), mark({ login: 'b' })])).toBe('passed')
    expect(testerVerdict([mark({ login: 'a' })])).toBe('waiting')
    expect(testerVerdict([mark({ login: 'a' }), mark({ login: 'a' })])).toBe('waiting')
  })
  it('an advert, a demo or a stolen mark stops it for a maintainer', () => {
    expect(testerVerdict([mark({ login: 'a' }), mark({ login: 'b', advertOrDemo: true })])).toBe('stopped-for-maintainer')
    expect(testerVerdict([mark({ login: 'a', looksStolen: true })])).toBe('stopped-for-maintainer')
  })
  it('reminds testers at 12 hours, maintainers at 48 and tells the developer at 72, and never gives up silently', () => {
    expect(nextNudge(11)).toBe('none')
    expect(nextNudge(12)).toBe('remind-testers')
    expect(nextNudge(48)).toBe('remind-maintainers')
    expect(nextNudge(72)).toBe('tell-developer-still-waiting')
  })
  it('the indie switch is off until the library address is set', () => {
    expect(indieTestersOpen('')).toBe(false)
    expect(indieTestersOpen('owner/rk3326-library')).toBe(true)
  })
})

describe('indie games: the weekly check', () => {
  const clean = { sha256Matches: true, virusMalicious: 0, sourceGone: false, licenceGone: false, textHits: [], reportsFromDifferentPlayers: 0 }
  it('keeps a clean game', () => {
    expect(weeklyActions(clean)).toEqual(['keep'])
  })
  it('hides a game with a virus result or a source that is gone, and asks about text hits and licences', () => {
    expect(weeklyActions({ ...clean, virusMalicious: 1 })).toEqual(['hide-virus'])
    expect(weeklyActions({ ...clean, sourceGone: true })).toEqual(['hide-source-gone'])
    expect(weeklyActions({ ...clean, licenceGone: true, textHits: ['buy now'] })).toEqual(['ask-licence', 'ask-text-hit'])
  })
  it('hides until a person looks when the copy no longer matches, and when two players report it', () => {
    expect(weeklyActions({ ...clean, sha256Matches: false })).toEqual(['hide-until-looked-at'])
    expect(weeklyActions({ ...clean, reportsFromDifferentPlayers: 2 })).toEqual(['hide-reports'])
    expect(weeklyActions({ ...clean, reportsFromDifferentPlayers: 1 })).toEqual(['keep'])
  })
})

import { nextSourceMisses } from '../src/core/indie-games'

describe('indie games: the weekly source check', () => {
  it('marks a source only after two weeks in a row, and clears when it comes back', () => {
    const w1 = nextSourceMisses({}, ['a'], ['b'])
    expect(w1.marked).toEqual([])
    const w2 = nextSourceMisses(w1.misses, ['a'], ['b'])
    expect(w2.marked).toEqual(['a'])
    const back = nextSourceMisses(w2.misses, [], ['a', 'b'])
    expect(back.misses).toEqual({})
    expect(back.marked).toEqual([])
  })
})
