import { describe, expect, it } from 'vitest'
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

describe('emulator core and version', () => {
  it('same name and version is yes', () => {
    expect(compareCore({ kind: 'known', name: 'gpSP', version: '1.2' }, { kind: 'known', name: 'gpSP', version: '1.2' }).answer).toBe('yes')
  })
  it('a different version is no', () => {
    expect(compareCore({ kind: 'known', name: 'gpSP', version: '1.2' }, { kind: 'known', name: 'gpSP', version: '1.3' }).answer).toBe('no')
  })
  it('a side that is not read is can\'t tell', () => {
    expect(compareCore({ kind: 'unknown' }, { kind: 'known', name: 'gpSP', version: '1.2' }).answer).toBe('cant-tell')
    expect(compareCore({ kind: 'unknown' }, { kind: 'unknown' }).answer).toBe('cant-tell')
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
    core: { kind: 'unknown' },
    system: { kind: 'known', folder: 'gba' },
    wifi: { kind: 'known', state: 'built-in' }
  }

  it('gives four checks in a fixed order', () => {
    expect(readinessChecks(good, good).map((c) => c.id)).toEqual(['game', 'core', 'wifi', 'system'])
  })

  it('is not ready while the core is unknown, and says to check it by hand', () => {
    const summary = readinessSummary(readinessChecks(good, good))
    expect(summary.ready).toBe(false)
    expect(summary.line).toContain("Can't tell yet")
  })

  it('is ready only when all four are yes', () => {
    const core: SideReading = { ...good, core: { kind: 'known', name: 'gpSP', version: '1' } }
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
