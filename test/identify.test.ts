import { describe, expect, it } from 'vitest'
import { identifyLayout, identifyScreen, screenCloneHint } from '../src/core/identify'
import { readScreens, SCREENS, type ScreenTable } from '../src/core/screens'
import type { DtbFile, ScreenResult } from '../src/core/types'

const KEY_R35S = 'a'.repeat(64)
const KEY_RG351MP = 'b'.repeat(64)
const KEY_CLONE = 'c'.repeat(64)
const KEY_MIXED = 'd'.repeat(64)
const KEY_NOBODY = 'e'.repeat(64)

/** A small table in place of data/screens.json, so the tests don't depend on the real hashes. */
const TABLE: ScreenTable = readScreens({
  screens: {
    [KEY_R35S]: { panel: 'Panel 4', models: ['R36S', 'R36H'] },
    [KEY_RG351MP]: { panel: null, models: ['Anbernic RG351MP'] },
    [KEY_CLONE]: { panel: 'Panel 6', models: ['R36S clone (Soy Sauce)'], clone: true },
    [KEY_MIXED]: { panel: null, models: ['R36 Pro', 'R36S clone (type 1)'], clone: true }
  }
})

function dtb(name: string, screenKey: string | null, active: boolean): DtbFile {
  return {
    name,
    size: 1000,
    sha256: 'f'.repeat(64),
    compatible: ['rockchip,rk3326'],
    model: null,
    screenKey,
    active,
    readable: true,
    modified: null,
    problem: null
  }
}

describe('identifyScreen', () => {
  it('names the screen the start-up file in use drives', () => {
    const result = identifyScreen([dtb('rk3326-r35s-linux.dtb', KEY_R35S, true)], TABLE)
    expect(result).toEqual<ScreenResult>({
      status: 'known',
      panel: 'Panel 4',
      models: ['R36S', 'R36H'],
      mayBeClone: false,
      evidence: ['rk3326-r35s-linux.dtb holds the start-up commands for Panel 4.']
    })
  })

  it('ignores a spare file that is not in use, even when it names a screen', () => {
    const result = identifyScreen(
      [dtb('rk3326-r35s-linux.dtb', KEY_R35S, true), dtb('rk3326-rg351mp-linux.dtb', KEY_RG351MP, false)],
      TABLE
    )
    expect(result.status).toBe('known')
    expect(result.panel).toBe('Panel 4')
    expect(result.models).toEqual(['R36S', 'R36H'])
  })

  it('ignores files not in use when the file in use has no readable sequence', () => {
    const result = identifyScreen(
      [dtb('rk3326-r35s-linux.dtb', null, true), dtb('rk3326-rg351mp-linux.dtb', KEY_RG351MP, false)],
      TABLE
    )
    expect(result.status).toBe('unknown')
    expect(result.models).toEqual([])
  })

  it('considers every file when boot.ini names none that exist', () => {
    const result = identifyScreen(
      [dtb('rk3326-r35s-linux.dtb', KEY_R35S, false), dtb('rk3326-rg351mp-linux.dtb', KEY_RG351MP, false)],
      TABLE
    )
    expect(result.status).toBe('conflict')
  })

  it('reports a conflict when the files in use name different screens', () => {
    const result = identifyScreen(
      [dtb('a.dtb', KEY_R35S, true), dtb('b.dtb', KEY_RG351MP, true)],
      TABLE
    )
    expect(result).toMatchObject({ status: 'conflict', panel: null, models: [], mayBeClone: false })
    expect(result.evidence[0]).toBe('The hardware files in use hold start-up commands for different screens.')
    expect(result.evidence).toContain('a.dtb holds the start-up commands for Panel 4.')
  })

  it('is known when two files in use hold the same screen', () => {
    const result = identifyScreen([dtb('a.dtb', KEY_R35S, true), dtb('b.dtb', KEY_R35S, true)], TABLE)
    expect(result.status).toBe('known')
    expect(result.evidence).toHaveLength(2)
  })

  it('says unknown when the key is not in the list', () => {
    const result = identifyScreen([dtb('a.dtb', KEY_NOBODY, true)], TABLE)
    expect(result).toMatchObject({ status: 'unknown', panel: null, models: [], mayBeClone: false })
    expect(result.evidence).toEqual(['The hardware files in use match no screen we know yet.'])
  })

  it('says unknown when no file has a sequence it can read', () => {
    const result = identifyScreen([dtb('a.dtb', null, true)], TABLE)
    expect(result.status).toBe('unknown')
    expect(result.evidence).toEqual(['None of the hardware files in use has a start-up sequence we can read.'])
  })

  it('says unknown with no files at all', () => {
    expect(identifyScreen([], TABLE).status).toBe('unknown')
  })

  it('marks a screen used by clones', () => {
    const result = identifyScreen([dtb('a.dtb', KEY_CLONE, true)], TABLE)
    expect(result).toMatchObject({ status: 'known', panel: 'Panel 6', mayBeClone: true })
  })

  it('names a screen with no panel number in plain words', () => {
    const result = identifyScreen([dtb('a.dtb', KEY_RG351MP, true)], TABLE)
    expect(result.panel).toBeNull()
    expect(result.evidence).toEqual(['a.dtb holds the start-up commands for a screen with no panel number.'])
  })

  it('uses the shipped table by default, so the sample screen is known', () => {
    const sample = dtb('rk3326-r35s-linux.dtb', 'b6cb1dea14b2929d86831af7f395beaad975fd943af8b493dcb38dd5d1507e23', true)
    expect(identifyScreen([sample])).toMatchObject({ status: 'known', panel: 'Sample panel', models: ['Sample handheld'] })
  })
})

describe('screenCloneHint', () => {
  it('says so when every handheld known to use the screen is a clone', () => {
    const screen = identifyScreen([dtb('a.dtb', KEY_CLONE, true)], TABLE)
    expect(screenCloneHint(screen)).toBe(
      'This screen is used in R36S clone (Soy Sauce), a clone. Standard ArkOS images may not start on this handheld.'
    )
  })

  it('says nothing when only some of the handhelds are clones', () => {
    expect(screenCloneHint(identifyScreen([dtb('a.dtb', KEY_MIXED, true)], TABLE))).toBeNull()
  })

  it('says nothing for a screen that is not known', () => {
    expect(screenCloneHint(identifyScreen([dtb('a.dtb', KEY_NOBODY, true)], TABLE))).toBeNull()
  })
})

describe('identifyLayout', () => {
  it('reads each combination of start-up and games partitions', () => {
    expect(identifyLayout(true, true)).toBe('system-and-games')
    expect(identifyLayout(true, false)).toBe('system-only')
    expect(identifyLayout(false, true)).toBe('games-only')
    expect(identifyLayout(false, false)).toBe('unknown')
  })
})

describe('readScreens', () => {
  it('skips notes and malformed entries', () => {
    const table = readScreens({
      $comment: 'note',
      screens: {
        [KEY_R35S]: { panel: 'Panel 4', models: ['R36S'] },
        [KEY_RG351MP]: { panel: 'Broken' },
        [KEY_CLONE]: 'nonsense'
      }
    })
    expect([...table.keys()]).toEqual([KEY_R35S])
    expect(table.get(KEY_R35S)).toEqual({ panel: 'Panel 4', models: ['R36S'], clone: false })
  })

  it('loads the shipped table with the sample entry', () => {
    expect(SCREENS.get('b6cb1dea14b2929d86831af7f395beaad975fd943af8b493dcb38dd5d1507e23')?.panel).toBe('Sample panel')
  })
})
