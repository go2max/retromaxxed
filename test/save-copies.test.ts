import { describe, expect, it } from 'vitest'
import { aboutWhen, decodeSaveHex, parseSaveCopyList } from '../src/core/save-copies'

const hex = (s: string) => Buffer.from(s, 'utf8').toString('hex')

describe('the save copy list the handheld writes', () => {
  it('reads each version and groups them by save, newest counter first', () => {
    const text = [
      `roms\troms\t${hex('gba/Zelda.srm')}\t1\t1\t10\t1700000000`,
      `roms\troms\t${hex('gba/Zelda.srm')}\t1\t3\t12\t`,
      `roms2\troms\t${hex('gba/Zelda.srm')}\t1\t2\t11\t1700000100`
    ].join('\n')
    const { games, skipped } = parseSaveCopyList(text)
    expect(skipped).toBe(0)
    expect(games).toHaveLength(1)
    expect(games[0]!.path).toBe('gba/Zelda.srm')
    expect(games[0]!.versions.map((v) => v.counter)).toEqual([3, 2, 1])
    expect(games[0]!.versions[0]).toEqual({ store: 'roms', source: 'roms', path: 'gba/Zelda.srm', counter: 3, bytes: 12, seconds: null })
  })

  it('keeps the same path on two cards apart', () => {
    const name = hex('gba/Game.srm')
    const { games } = parseSaveCopyList(`roms\troms\t${name}\t1\t1\t4\t0\nroms2\troms2\t${name}\t2\t1\t4\t0`)
    expect(games.map((g) => g.source).sort()).toEqual(['roms', 'roms2'])
  })

  it('names with spaces, quotes, dollar signs and new lines come back exactly', () => {
    const tricky = 'Super "Game" $HOME it\'s\nnew.srm'
    expect(decodeSaveHex(hex(tricky))).toBe(tricky)
    const { games } = parseSaveCopyList(`roms\troms\t${hex(tricky)}\t1\t1\t3\t0`)
    expect(games[0]!.path).toBe(tricky)
  })

  it('skips damaged lines, and never reads a name that is not plain', () => {
    const text = [
      'not a line at all',
      `roms\troms\t${hex('../etc/passwd')}\t1\t1\t3\t0`,
      `roms\troms\t${hex('/abs.srm')}\t1\t1\t3\t0`,
      `roms\troms\tzz\t1\t1\t3\t0`,
      `roms3\troms\t${hex('a.srm')}\t1\t1\t3\t0`,
      `roms\troms\t${hex('ok.srm')}\t1\t1\t3\t0`
    ].join('\n')
    const { games, skipped } = parseSaveCopyList(text)
    expect(skipped).toBe(5)
    expect(games.map((g) => g.path)).toEqual(['ok.srm'])
  })

  it('a name that is not valid UTF-8 is refused, not guessed', () => {
    expect(decodeSaveHex('ff')).toBeNull()
  })

  it('shows a file time only as "about", and a missing one as not known', () => {
    expect(aboutWhen(null)).toBe('date not known')
    expect(aboutWhen(1_700_000_000)).toMatch(/^about \d+ \w+ 20\d\d$/)
  })
})
