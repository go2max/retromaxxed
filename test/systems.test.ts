import { describe, expect, it } from 'vitest'
import { SYSTEMS, likelyGroup, normaliseBoard, readSystems, suggestSystems } from '../src/core/systems'
import type { CardReport, ScreenResult } from '../src/core/types'

function screen(over: Partial<ScreenResult> = {}): ScreenResult {
  return { status: 'unknown', panel: null, models: [], mayBeClone: false, evidence: [], ...over }
}

function report(over: Partial<CardReport> = {}): CardReport {
  return {
    driveId: 'test',
    title: 'Test card',
    partitions: [],
    chip: { chip: 'rk3326', found: null, evidence: [] },
    system: { family: 'unknown', evidence: [] },
    cloneHint: null,
    screen: screen(),
    layout: 'system-only',
    dtbs: [],
    otherFiles: [],
    consoles: [],
    notes: [],
    isSample: false,
    ...over
  }
}

const byId = (id: string) => {
  const s = SYSTEMS.find((x) => x.id === id)
  if (!s) throw new Error(`no system ${id}`)
  return s
}

describe('shipped systems data', () => {
  it('lists the four projects, each with a release page, guide and checked date', () => {
    expect(SYSTEMS.map((s) => s.id)).toEqual(['darkosre', 'darkosen', 'darkos', 'arkos4clone'])
    for (const s of SYSTEMS) {
      expect(s.releases).toMatch(/^https:\/\/github\.com\//)
      expect(s.guide).toMatch(/^https:\/\/github\.com\//)
      expect(s.checked).toBe('2026-12-27')
      expect(s.sources.length).toBeGreaterThan(0)
      expect(s.minCardBytes).toBeGreaterThan(0)
    }
  })

  it('takes the dArkOSRE boards and their statuses from its table', () => {
    const boards = byId('darkosre').boards
    expect(boards).toHaveLength(41)
    const tested = boards.filter((b) => b.status === 'tested')
    const beta = boards.filter((b) => b.status === 'beta')
    const untested = boards.filter((b) => b.status === 'untested')
    expect(tested.length + beta.length + untested.length).toBe(41)
    expect(tested.find((b) => b.board === 'R36S-V12 2023-08-18 Panel 4')).toEqual({
      board: 'R36S-V12 2023-08-18 Panel 4',
      group: 'original',
      status: 'tested'
    })
    expect(beta.find((b) => b.board === 'HL-R36H-V20 2024-05-18')?.status).toBe('beta')
    expect(untested.find((b) => b.board === 'R36S-V22 2024-12-18')?.group).toBe('original')
    expect(boards.find((b) => b.board === 'G80CA-MB V1.2-20250423 Panel 8')?.group).toBe('clone')
    expect(boards.find((b) => b.board === 'Y3506_V04_20250529 2537')?.group).toBe('soy-sauce')
  })

  it('lists dArkOSen boards without a status, so each is untested', () => {
    const boards = byId('darkosen').boards
    expect(boards).toHaveLength(54)
    expect(boards.every((b) => b.status === 'untested')).toBe(true)
    expect(boards.filter((b) => b.group === 'original')).toHaveLength(33)
    expect(boards.filter((b) => b.group === 'clone')).toHaveLength(13)
    expect(boards.filter((b) => b.group === 'soy-sauce')).toHaveLength(8)
    expect(byId('darkosen').warnings.join(' ')).toMatch(/Rufus/)
  })

  it('gives dArkOS and arkos4clone no boards, and says so', () => {
    expect(byId('darkos').boards).toEqual([])
    expect(byId('arkos4clone').boards).toEqual([])
    expect(byId('arkos4clone').warnings.join(' ')).toMatch(/device names|not circuit-board/)
  })

  it('warns about the flashing and first-start rules the projects give', () => {
    const all = (id: string) => byId(id).warnings.join('\n')
    expect(all('darkosen')).toMatch(/Rufus/)
    expect(all('darkosen')).toMatch(/balenaEtcher/)
    expect(all('darkosre')).toMatch(/balenaEtcher/)
    expect(all('darkosre')).toMatch(/charger/)
    expect(all('darkosre')).toMatch(/second SD card/)
    expect(all('darkos')).toMatch(/Do not use balenaEtcher/)
  })

  it('records a published hash only where the project publishes one', () => {
    expect(byId('darkosre').publishedHash).toEqual({ kind: 'sha1', of: 'image' })
    expect(byId('darkosen').publishedHash).toBeNull()
    expect(byId('darkos').publishedHash).toBeNull()
    expect(byId('arkos4clone').publishedHash).toBeNull()
  })

  it('skips entries of the wrong shape instead of failing the rest', () => {
    const systems = readSystems({
      systems: [
        { id: 'ok', name: 'OK', summary: 's', releases: 'https://a', guide: 'https://b', publishedHash: null, minCardBytes: 1, checked: '2026-12-27', warnings: [], boards: [{ board: 'X', group: 'clone', status: 'beta' }], sources: [] },
        { id: 'bad-status', name: 'Bad', summary: 's', releases: 'https://a', guide: 'https://b', publishedHash: null, minCardBytes: 1, checked: '2026-12-27', warnings: [], boards: [{ board: 'X', group: 'clone', status: 'great' }], sources: [] },
        { id: 'bad-date', name: 'Bad', summary: 's', releases: 'https://a', guide: 'https://b', publishedHash: null, minCardBytes: 1, checked: 'yesterday', warnings: [], boards: [], sources: [] },
        null
      ]
    })
    expect(systems.map((s) => s.id)).toEqual(['ok'])
  })
})

describe('normaliseBoard', () => {
  it('treats hyphens, underscores, spaces and case as the same', () => {
    expect(normaliseBoard('R36S Plus-V20 2025-03-18 2551')).toBe(normaliseBoard('R36S-Plus-V20 2025-03-18 2551'))
    expect(normaliseBoard('Y3506_v03_20241210')).toBe(normaliseBoard('Y3506_V03_20241210'))
    expect(normaliseBoard('  R36S-V22   2024-12-18 ')).toBe('r36s v22 2024 12 18')
  })
})

describe('likelyGroup', () => {
  it('reads Soy Sauce, then clones, then original from the screen and clone hint', () => {
    expect(likelyGroup(report({ screen: screen({ status: 'known', models: ['R36S clone (Soy Sauce)'], mayBeClone: true }) }))).toBe('soy-sauce')
    expect(likelyGroup(report({ screen: screen({ status: 'known', models: ['R36S clone (type 1)'], mayBeClone: true }) }))).toBe('clone')
    expect(likelyGroup(report({ cloneHint: 'a clone file' }))).toBe('clone')
    expect(likelyGroup(report({ screen: screen({ status: 'known', models: ['R36S', 'R36H'] }) }))).toBe('original')
    expect(likelyGroup(report())).toBeNull()
    expect(likelyGroup(report({ screen: screen({ status: 'conflict' }) }))).toBeNull()
  })
})

describe('suggestSystems', () => {
  it('returns nothing for a card whose chip is another chip', () => {
    const other = report({ chip: { chip: 'other', found: 'an Allwinner chip', evidence: [] } })
    expect(suggestSystems(other, 'R36S-V22 2024-12-18')).toEqual([])
    expect(suggestSystems(other, null)).toEqual([])
  })

  it('for a known board, lists each system that has it, tested before beta before untested', () => {
    // "HL-R36H-V20 2024-05-18" is beta in dArkOSRE, and dArkOSen lists it as untested.
    const out = suggestSystems(report(), 'HL-R36H-V20 2024-05-18')
    expect(out.map((s) => s.system.id)).toEqual(['darkosre', 'darkosen'])
    expect(out[0]!.boards[0]!.status).toBe('beta')
    expect(out[1]!.boards[0]!.status).toBe('untested')
    expect(out.every((s) => s.confirmed)).toBe(true)
    expect(out[0]!.reason).toMatch(/beta testing/)
    expect(out[1]!.reason).toMatch(/untested/)
  })

  it('puts a tested board ahead of an untested one', () => {
    // "R36S-V12 2023-08-18 Panel 4" is tested in dArkOSRE and untested in dArkOSen.
    const out = suggestSystems(report(), 'R36S-V12 2023-08-18 Panel 4')
    expect(out[0]!.system.id).toBe('darkosre')
    expect(out[0]!.boards[0]!.status).toBe('tested')
    expect(out[0]!.reason).toBe('dArkOSRE lists this board as tested.')
  })

  it('matches a board however the project spells its separators', () => {
    const out = suggestSystems(report(), 'R36S-Plus-V20 2025-03-18 2551')
    expect(out.map((s) => s.system.id)).toEqual(['darkosre', 'darkosen'])
  })

  it('matches a board without regard to upper and lower case', () => {
    const lower = suggestSystems(report(), 'Y3506_v03_20241210').map((s) => s.system.id)
    const upper = suggestSystems(report(), 'Y3506_V03_20241210').map((s) => s.system.id)
    expect(lower).toEqual(['darkosre', 'darkosen'])
    expect(upper).toEqual(lower)
  })

  it('returns nothing for a known board that no system lists', () => {
    expect(suggestSystems(report(), 'Not A Real Board 1999')).toEqual([])
  })

  it('with the board unknown, lists systems with boards in the likely group, never as confirmed', () => {
    const soy = report({ screen: screen({ status: 'known', models: ['R36S clone (Soy Sauce)'], mayBeClone: true }) })
    const out = suggestSystems(soy, null)
    expect(out.map((s) => s.system.id)).toEqual(['darkosre', 'darkosen'])
    for (const s of out) {
      expect(s.confirmed).toBe(false)
      expect(s.boards.every((b) => b.group === 'soy-sauce')).toBe(true)
      expect(s.reason).toMatch(/not confirmed/)
      expect(s.reason).not.toMatch(/recommend/i)
    }
  })

  it('with the board unknown and no likely group, still says every listed system is unconfirmed', () => {
    const out = suggestSystems(report(), null)
    expect(out.map((s) => s.system.id)).toEqual(['darkosre', 'darkosen'])
    expect(out.every((s) => s.confirmed === false)).toBe(true)
    expect(out.every((s) => !/recommend/i.test(s.reason))).toBe(true)
  })

  it('treats an empty board string as unknown', () => {
    const out = suggestSystems(report(), '   ')
    expect(out.every((s) => s.confirmed === false)).toBe(true)
  })
})
