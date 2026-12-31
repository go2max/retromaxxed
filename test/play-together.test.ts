import { describe, expect, it } from 'vitest'
import type { EmulatorEntry } from '../src/core/emulator-file'
import {
  compareCore,
  compareGame,
  compareSystem,
  compareWifi,
  readinessChecks,
  readinessSummary,
  type SideReading
} from '../src/core/play-together'

const HASH_A = 'a'.repeat(64)
const HASH_B = 'b'.repeat(64)

describe('game file', () => {
  it('same checksum is yes', () => {
    expect(compareGame({ kind: 'hash', sha256: HASH_A }, { kind: 'hash', sha256: HASH_A }).answer).toBe('yes')
  })
  it('different checksum is no, with a plain fix', () => {
    const check = compareGame({ kind: 'hash', sha256: HASH_A }, { kind: 'hash', sha256: HASH_B })
    expect(check.answer).toBe('no')
    expect(check.found).toContain('exact same file')
  })
  it('missing on one card is no, and says which card', () => {
    expect(compareGame({ kind: 'missing' }, { kind: 'hash', sha256: HASH_A }).found).toBe('This card has no copy of this game.')
    expect(compareGame({ kind: 'hash', sha256: HASH_A }, { kind: 'missing' }).found).toBe('The other card has no copy of this game.')
    expect(compareGame({ kind: 'missing' }, { kind: 'missing' }).found).toBe('Neither card has no copy of this game.')
  })
  it('unreadable is can\'t tell, never yes or no', () => {
    expect(compareGame({ kind: 'unreadable' }, { kind: 'hash', sha256: HASH_A }).answer).toBe('cant-tell')
    expect(compareGame({ kind: 'hash', sha256: HASH_A }, { kind: 'unreadable' }).answer).toBe('cant-tell')
  })
})

const ENTRY_A = 'a'.repeat(64)
const ENTRY_B = 'b'.repeat(64)
const found = (name: string, sha: string, kind: 'program' | 'core' = 'core', version: string | null = null) => ({
  name,
  kind,
  state: 'found' as const,
  size: 10,
  sha256: sha,
  version
})
const list = (...entries: EmulatorEntry[]) => ({ kind: 'file' as const, entries })

describe('emulators and cores', () => {
  it('the same checksums on both is yes, and names what matched', () => {
    const check = compareCore(list(found('retroarch', ENTRY_A, 'program', 'RetroArch 1.19.0')), list(found('retroarch', ENTRY_A, 'program', 'RetroArch 1.19.0')))
    expect(check.answer).toBe('yes')
    expect(check.found).toContain('retroarch RetroArch 1.19.0')
  })
  it('a different file is no, says which one, and says update both handhelds', () => {
    const check = compareCore(list(found('gpsp', ENTRY_A)), list(found('gpsp', ENTRY_B)))
    expect(check.answer).toBe('no')
    expect(check.found).toContain('gpsp')
    expect(check.todo).toContain('Update both handhelds')
  })
  it('a core on one handheld only is no', () => {
    expect(compareCore(list(found('mgba', ENTRY_A)), list()).found).toContain('only on this card')
  })
  it('a card with no list yet is can\'t tell, and says to start the handheld once', () => {
    const check = compareCore({ kind: 'missing' }, list(found('gpsp', ENTRY_A)))
    expect(check.answer).toBe('cant-tell')
    expect(check.found).toContain('no emulator list yet')
    expect(check.todo).toContain('Start the handheld once with this card')
  })
  it('an unreadable list is can\'t tell, never yes', () => {
    expect(compareCore({ kind: 'unreadable' }, list(found('gpsp', ENTRY_A))).answer).toBe('cant-tell')
  })
  it('a core that could not be hashed is can\'t tell', () => {
    const bad = { name: 'gpsp', kind: 'core' as const, state: 'unreadable' as const, size: 0, sha256: null, version: null }
    expect(compareCore(list(bad), list(found('gpsp', ENTRY_A))).answer).toBe('cant-tell')
  })
})

describe('Wi-Fi', () => {
  it('both with Wi-Fi is yes, built-in and adapter alike', () => {
    expect(compareWifi({ kind: 'known', state: 'built-in' }, { kind: 'known', state: 'adapter' }).answer).toBe('yes')
  })
  it('one without Wi-Fi is no', () => {
    const check = compareWifi({ kind: 'known', state: 'built-in' }, { kind: 'known', state: 'none' })
    expect(check.answer).toBe('no')
    expect(check.todo).toContain('USB Wi-Fi adapter')
  })
  it('a check that says unknown is can\'t tell', () => {
    expect(compareWifi({ kind: 'known', state: 'unknown' }, { kind: 'known', state: 'built-in' }).answer).toBe('cant-tell')
  })
  it('an unreadable card is can\'t tell', () => {
    expect(compareWifi({ kind: 'unknown' }, { kind: 'known', state: 'built-in' }).answer).toBe('cant-tell')
  })
})

describe('system folder', () => {
  it('same folder is yes, different is no, unknown is can\'t tell', () => {
    expect(compareSystem({ kind: 'known', folder: 'gba' }, { kind: 'known', folder: 'gba' }).answer).toBe('yes')
    expect(compareSystem({ kind: 'known', folder: 'gba' }, { kind: 'known', folder: 'snes' }).answer).toBe('no')
    expect(compareSystem({ kind: 'unknown' }, { kind: 'known', folder: 'gba' }).answer).toBe('cant-tell')
  })
})

describe('readiness', () => {
  const good: SideReading = {
    game: { kind: 'hash', sha256: HASH_A },
    core: list(found('gpsp', ENTRY_A)),
    system: { kind: 'known', folder: 'gba' },
    wifi: { kind: 'known', state: 'built-in' }
  }

  it('gives four checks in a fixed order', () => {
    expect(readinessChecks(good, good).map((c) => c.id)).toEqual(['game', 'core', 'wifi', 'system'])
  })

  it('is not ready while the emulator list is missing, and says so', () => {
    const summary = readinessSummary(readinessChecks({ ...good, core: { kind: 'missing' } }, good))
    expect(summary.ready).toBe(false)
    expect(summary.line).toContain("Can't tell yet")
  })

  it('is ready only when all four are yes', () => {
    const core: SideReading = { ...good, core: list(found('gpsp', ENTRY_A)) }
    expect(readinessSummary(readinessChecks(core, core))).toEqual({ ready: true, line: expect.any(String) })
  })

  it('a "no" beats a "can\'t tell" in the summary', () => {
    const other: SideReading = { ...good, game: { kind: 'hash', sha256: HASH_B } }
    expect(readinessSummary(readinessChecks(good, other)).line).toContain('Not ready')
  })

  it('a mismatch is caught before anything else is tried', () => {
    const other: SideReading = { ...good, wifi: { kind: 'known', state: 'none' } }
    const checks = readinessChecks(good, other)
    expect(checks.find((c) => c.id === 'wifi')?.answer).toBe('no')
  })
})
