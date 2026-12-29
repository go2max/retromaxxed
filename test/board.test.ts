import { describe, expect, it } from 'vitest'
import { BOARD_SIGNS, identifyBoard, readBoardSigns, type BoardInput } from '../src/core/board'
import { identifyScreen } from '../src/core/identify'
import { readScreens, type ScreenTable } from '../src/core/screens'
import { readSystems, SYSTEMS } from '../src/core/systems'
import type { DtbFile, Partition } from '../src/core/types'

const GENUINE_HASH = 'a'.repeat(64)
const CLONE_NAME = 'rf3536k4ka.dtb'

const SOURCE = { title: 'Test source', url: 'https://example.com/source' }

/** A copy of the data, with one genuine record added. Stands in for a board a public source has checked. */
const WITH_GENUINE = readBoardSigns({
  signs: [
    { id: 'g-test', kind: 'dtb-sha256', value: GENUINE_HASH, points: 'genuine', board: 'Test Genuine Board', note: 'Checked.', source: SOURCE }
  ]
})
const GENUINE_TWO = readBoardSigns({
  signs: [
    { id: 'g-two', kind: 'dtb-sha256', value: 'b'.repeat(64), points: 'genuine', board: 'Other Board', note: 'Checked.', source: SOURCE }
  ]
})

function dtb(name: string, overrides: Partial<DtbFile> = {}): DtbFile {
  return {
    name,
    size: 1000,
    sha256: 'f'.repeat(64),
    compatible: ['rockchip,rk3326'],
    model: null,
    screenKey: null,
    active: true,
    readable: true,
    modified: null,
    problem: null,
    ...overrides
  }
}

function part(label: string | null, mountPath: string | null = '/mnt/card/p1'): Partition {
  return { label, filesystem: 'vfat', size: 1, mountPath }
}

function input(over: Partial<BoardInput> = {}): BoardInput {
  return {
    dtbs: [dtb('rk3326-r35s-linux.dtb', { sha256: 'c'.repeat(64) })],
    partitions: [part('BOOT'), part('EASYROMS', '/mnt/card/p2')],
    hasBootIni: true,
    readFailed: false,
    ...over
  }
}

describe('identifyBoard: the four answers', () => {
  it('names a known genuine board, and lists the file it is based on', () => {
    const result = identifyBoard(
      input({ dtbs: [dtb('rk3326-r35s-linux.dtb', { sha256: GENUINE_HASH })] }),
      WITH_GENUINE
    )
    expect(result.answer).toBe('known')
    expect(result.board).toBe('Test Genuine Board')
    expect(result.basedOn).toEqual(['rk3326-r35s-linux.dtb'])
    expect(result.evidence).toEqual(['rk3326-r35s-linux.dtb matches the record for Test Genuine Board.'])
  })

  it('says likely clone for a known clone file, with the sign and the file it is based on', () => {
    const result = identifyBoard(input({ dtbs: [dtb(CLONE_NAME)] }))
    expect(result.answer).toBe('likely-clone')
    expect(result.board).toBeNull()
    expect(result.basedOn).toEqual([CLONE_NAME])
    expect(result.evidence).toContain(
      `${CLONE_NAME}: This file is usually seen on EmuELEC-type clones.`
    )
    expect(result.evidence[0]).toMatch(/not proof/)
  })

  it('says likely clone for a clone partition label, and lists the label', () => {
    const result = identifyBoard(input({ dtbs: [], partitions: [part('EMUELEC')], hasBootIni: true }))
    expect(result.answer).toBe('likely-clone')
    expect(result.basedOn).toEqual(['partition EMUELEC'])
  })

  it('says can\'t tell when nothing matches, never genuine', () => {
    const result = identifyBoard(input())
    expect(result.answer).toBe('cant-tell')
    expect(result.board).toBeNull()
    expect(result.evidence.join(' ')).toMatch(/does not mean the board is genuine/)
    expect(result.evidence.join(' ')).not.toMatch(/genuine board/i)
  })

  it('says blank for a freshly formatted card with no start-up files or known labels', () => {
    const result = identifyBoard({
      dtbs: [],
      partitions: [part(null)],
      hasBootIni: false,
      readFailed: false
    })
    expect(result.answer).toBe('blank')
    expect(result.basedOn).toEqual([])
  })
})

describe('identifyBoard: conflicts and damaged input', () => {
  it('says can\'t tell when a genuine and a clone sign both match', () => {
    const result = identifyBoard(
      input({ dtbs: [dtb('x.dtb', { sha256: GENUINE_HASH }), dtb(CLONE_NAME)] }),
      [...WITH_GENUINE, ...BOARD_SIGNS]
    )
    expect(result.answer).toBe('cant-tell')
    expect(result.board).toBeNull()
    expect(result.basedOn).toEqual(['x.dtb', CLONE_NAME])
  })

  it('says can\'t tell when two genuine records name different boards', () => {
    const signs = [...WITH_GENUINE, ...GENUINE_TWO]
    const result = identifyBoard(
      input({ dtbs: [dtb('a.dtb', { sha256: GENUINE_HASH }), dtb('b.dtb', { sha256: 'b'.repeat(64) })] }),
      signs
    )
    expect(result.answer).toBe('cant-tell')
    expect(result.board).toBeNull()
  })

  it('says can\'t tell, not blank, when a folder could not be read', () => {
    const result = identifyBoard({ dtbs: [], partitions: [part(null)], hasBootIni: false, readFailed: true })
    expect(result.answer).toBe('cant-tell')
  })

  it('says can\'t tell, not blank, when a partition is not mounted', () => {
    const result = identifyBoard({ dtbs: [], partitions: [part(null, null)], hasBootIni: false, readFailed: false })
    expect(result.answer).toBe('cant-tell')
  })

  it('says can\'t tell, not blank, when the partition list is empty', () => {
    expect(identifyBoard({ dtbs: [], partitions: [], hasBootIni: false, readFailed: false }).answer).toBe('cant-tell')
  })

  it('ignores a spare clone file that is not in use when boot.ini names another file', () => {
    const result = identifyBoard(
      input({ dtbs: [dtb('rk3326-r35s-linux.dtb', { sha256: 'c'.repeat(64) }), dtb(CLONE_NAME, { active: false })] })
    )
    expect(result.answer).toBe('cant-tell')
  })

  it('never treats a file name alone as a genuine match', () => {
    const bad = readBoardSigns({
      signs: [{ id: 'x', kind: 'dtb-name', value: 'rk3326-r35s-linux.dtb', points: 'genuine', board: 'R35S', note: 'n', source: SOURCE }]
    })
    expect(bad).toEqual([])
    expect(identifyBoard(input(), bad).answer).toBe('cant-tell')
  })

  it('matches a listed file name even when its bytes are unreadable, but never a hash it cannot read', () => {
    const result = identifyBoard(input({ dtbs: [dtb(CLONE_NAME, { readable: false, sha256: '' })] }))
    expect(result.answer).toBe('likely-clone')
    const hashOnly = identifyBoard(
      input({ dtbs: [dtb('x.dtb', { readable: false, sha256: GENUINE_HASH })] }),
      WITH_GENUINE
    )
    expect(hashOnly.answer).toBe('cant-tell')
  })

  it('skips malformed signs and keeps the good ones', () => {
    const signs = readBoardSigns({
      signs: [
        'nonsense',
        { id: 'no-source', kind: 'dtb-name', value: 'x.dtb', points: 'clone', note: 'n' },
        { id: 'http', kind: 'dtb-name', value: 'x.dtb', points: 'clone', note: 'n', source: { title: 't', url: 'http://a.b' } },
        { id: 'ok', kind: 'partition-label', value: 'emuelec', points: 'clone', note: 'n', source: SOURCE }
      ]
    })
    expect(signs.map((s) => s.id)).toEqual(['ok'])
    expect(signs[0]!.value).toBe('EMUELEC')
  })
})

describe('the data file needs no code change', () => {
  it('uses the shipped signs by default', () => {
    expect(BOARD_SIGNS.some((s) => s.value === CLONE_NAME.toLowerCase())).toBe(true)
  })

  it('recognises a new clone file added to a copy of the data', () => {
    const copy = readBoardSigns({
      signs: [
        ...BOARD_SIGNS,
        { id: 'new-clone', kind: 'dtb-name', value: 'new-clone-board.dtb', points: 'clone', note: 'A new clone.', source: SOURCE }
      ]
    })
    const result = identifyBoard(input({ dtbs: [dtb('New-Clone-Board.dtb')] }), copy)
    expect(result.answer).toBe('likely-clone')
    expect(result.basedOn).toEqual(['New-Clone-Board.dtb'])
  })

  it('shows a new panel name from a copy of the screen data, without code change', () => {
    const table: ScreenTable = readScreens({
      screens: { ['d'.repeat(64)]: { panel: 'Panel 7', models: ['Test handheld'] } }
    })
    const result = identifyScreen([dtb('panel7.dtb', { screenKey: 'd'.repeat(64) })], table)
    expect(result).toMatchObject({ status: 'known', panel: 'Panel 7', models: ['Test handheld'] })
  })

  it('shows unknown panel, never a nearest guess, for an unlisted screen key', () => {
    const table: ScreenTable = readScreens({ screens: { ['d'.repeat(64)]: { panel: 'Panel 7', models: [] } } })
    const result = identifyScreen([dtb('x.dtb', { screenKey: 'e'.repeat(64) })], table)
    expect(result.status).toBe('unknown')
    expect(result.panel).toBeNull()
  })
})

describe('the speaker warning', () => {
  const V20_SIGN = readBoardSigns({
    signs: [{ id: 'v20', kind: 'dtb-name', value: CLONE_NAME, points: 'clone', v20: true, note: 'V20 clone.', source: SOURCE }]
  })

  it('is given when the signs point to a V20 clone, with the wording from the system data', () => {
    const result = identifyBoard(input({ dtbs: [dtb(CLONE_NAME)] }), V20_SIGN)
    expect(result.v20Clone).toBe(true)
    expect(result.speakerWarning).toBe(SYSTEMS.find((s) => s.cloneWarnings.length > 0)!.cloneWarnings[0])
    expect(result.speakerWarning).toMatch(/speaker damage/)
  })

  it('is not given for a plain clone sign', () => {
    const result = identifyBoard(input({ dtbs: [dtb(CLONE_NAME)] }))
    expect(result.v20Clone).toBe(false)
    expect(result.speakerWarning).toBeNull()
  })

  it('is not given for a known board or a can\'t-tell answer', () => {
    expect(identifyBoard(input({ dtbs: [dtb('x.dtb', { sha256: GENUINE_HASH })] }), WITH_GENUINE).speakerWarning).toBeNull()
    expect(identifyBoard(input()).speakerWarning).toBeNull()
  })

  it('takes the wording from a copy of the system data', () => {
    const systems = readSystems({
      systems: [
        {
          id: 'x', name: 'X', summary: 's', releases: 'https://a.b', guide: 'https://a.b', publishedHash: null,
          minCardBytes: 1, checked: '2026-01-01', warnings: [], boards: [], sources: [], cloneWarnings: ['Copy warning.']
        }
      ]
    })
    const result = identifyBoard(input({ dtbs: [dtb(CLONE_NAME)] }), V20_SIGN, systems)
    expect(result.speakerWarning).toBe('Copy warning.')
  })
})
