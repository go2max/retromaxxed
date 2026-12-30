import { describe, expect, it } from 'vitest'
import {
  checkGameFixes,
  fixReportText,
  GAME_FIXES_FORMAT,
  matchKnownFixes,
  titleKey,
  viewOf,
  type EmulatorCheck,
  type GameFileFacts,
  type GameFixEntry
} from '../src/core/game-fixes'

const SHA = 'a'.repeat(40)
const SHA2 = 'b'.repeat(40)
const emulatorOk: EmulatorCheck = (c, e, core) => c === 'gba' && e === 'mGBA' && core === null

function entry(over: Partial<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    console: 'gba',
    title: 'Example Game',
    system: 'Game Boy Advance',
    size: 1048576,
    sha1: SHA,
    crc32: null,
    breaks: 'Freezes at stage 2',
    helps: { emulator: 'mGBA', core: null },
    source: 'https://github.com/libretro/docs/blob/master/docs/example.md',
    date: '2026-12-30',
    confirmedBy: 0,
    ...over
  }
}

function list(entries: unknown[]): unknown {
  return { format: GAME_FIXES_FORMAT, version: 1, entries }
}

function errorsOf(raw: unknown): string[] {
  const r = checkGameFixes(raw, emulatorOk)
  if (r.ok) throw new Error('expected errors')
  return r.errors
}

describe('the shared list checker', () => {
  it('accepts an empty list and a clean entry', () => {
    expect(checkGameFixes(list([]), emulatorOk)).toEqual({ ok: true, entries: [] })
    const r = checkGameFixes(list([entry(), entry({ console: 'gba', sha1: null, crc32: '1a2b3c4d', size: 99, title: 'Other' })]), emulatorOk)
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.entries).toHaveLength(2)
  })

  it('refuses a wrong format, version, or extra top-level field', () => {
    expect(errorsOf({ format: 'other', version: 1, entries: [] })[0]).toContain('format')
    expect(errorsOf({ format: GAME_FIXES_FORMAT, version: 2, entries: [] })[0]).toContain('version')
    expect(errorsOf({ ...(list([]) as object), extra: 1 })).toContain('extra: not a known field')
    expect(errorsOf(null)).toEqual(['The file must hold one object.'])
    expect(errorsOf({ format: GAME_FIXES_FORMAT, version: 1, entries: 'x' })).toEqual(['entries: must be a list'])
  })

  it('refuses a missing field, an unknown field and a wrong type', () => {
    const missing = entry()
    delete missing.breaks
    expect(errorsOf(list([missing]))).toContain('entries[0].breaks: missing')
    expect(errorsOf(list([entry({ surprise: 1 })]))).toContain('entries[0].surprise: not a known field')
    expect(errorsOf(list([entry({ size: '1048576' })]))[0]).toContain('entries[0].size')
    expect(errorsOf(list([entry({ size: 0 })]))[0]).toContain('entries[0].size')
    expect(errorsOf(list([entry({ size: 1.5 })]))[0]).toContain('entries[0].size')
  })

  it('needs a SHA-1 or a CRC-32 in the exact form, and never both empty', () => {
    expect(errorsOf(list([entry({ sha1: 'A'.repeat(40) })]))[0]).toContain('entries[0].sha1')
    expect(errorsOf(list([entry({ sha1: 'abc' })]))[0]).toContain('entries[0].sha1')
    expect(errorsOf(list([entry({ sha1: null, crc32: 'XYZ' })]))[0]).toContain('entries[0].crc32')
    expect(errorsOf(list([entry({ sha1: null, crc32: null })]))).toContain('entries[0]: needs a sha1 or a crc32')
  })

  it('refuses a source that is not a public https link on an allowed host', () => {
    for (const source of [
      'http://github.com/libretro/docs',
      'https://example.com/page',
      'https://user:pw@github.com/x',
      'https://github.com:8443/x',
      'https://github.com.evil.example/x',
      'not a link'
    ]) {
      expect(errorsOf(list([entry({ source })]))[0]).toContain('entries[0].source')
    }
  })

  it('refuses a date that is not a real day', () => {
    expect(errorsOf(list([entry({ date: '2026-02-30' })]))[0]).toContain('entries[0].date')
    expect(errorsOf(list([entry({ date: '30/12/2026' })]))[0]).toContain('entries[0].date')
  })

  it('refuses an emulator or core the app does not list for that console', () => {
    expect(errorsOf(list([entry({ helps: { emulator: 'Unknown', core: null } })]))[0]).toContain('does not list "Unknown"')
    expect(errorsOf(list([entry({ console: 'nes', helps: { emulator: 'mGBA', core: null } })]))[0]).toContain('does not list')
    expect(errorsOf(list([entry({ helps: { emulator: 'mGBA', core: 'x', extra: 1 } })])).join(' ')).toContain('helps.extra')
  })

  it('refuses text with links, paths, control characters or words that look like a secret', () => {
    expect(errorsOf(list([entry({ title: 'C:\\Games\\x' })]))[0]).toContain('entries[0].title')
    expect(errorsOf(list([entry({ title: 'see https://x.example' })]))[0]).toContain('entries[0].title')
    expect(errorsOf(list([entry({ title: 'a\u0007b' })]))[0]).toContain('entries[0].title')
    expect(errorsOf(list([entry({ breaks: 'the api_key is here' })]))[0]).toContain('entries[0].breaks')
    expect(errorsOf(list([entry({ breaks: 'see www.example.org' })]))[0]).toContain('entries[0].breaks')
    expect(errorsOf(list([entry({ title: 'x'.repeat(121) })]))[0]).toContain('entries[0].title')
  })

  it('refuses the same exact file twice, and names where it was first', () => {
    const errs = errorsOf(list([entry(), entry({ title: 'Again' })]))
    expect(errs).toEqual(['entries[1]: the same file is already in entries[0]'])
  })

  it('reports every problem in one go, and never returns part of a list', () => {
    const errs = errorsOf(list([entry({ date: 'x' }), entry({ sha1: 'bad' }), 'nope']))
    expect(errs.length).toBeGreaterThanOrEqual(3)
    expect(errs.some((e) => e.startsWith('entries[2]'))).toBe(true)
    const r = checkGameFixes(list([entry({ date: 'x' }), entry({ title: 'Good', sha1: SHA2 })]), emulatorOk)
    expect(r.ok).toBe(false)
  })

  it('gives a clear message for a list over the limit', () => {
    const many = Array.from({ length: 5001 }, () => entry())
    expect(errorsOf(list(many))[0]).toContain('at most 5000')
  })
})

function facts(over: Partial<GameFileFacts> = {}): GameFileFacts {
  return { console: 'gba', title: 'Example Game (USA) [!]', full: { size: 1048576, sha1: SHA, crc32: '0badf00d' }, skipped: null, ...over }
}

function good(over: Partial<GameFixEntry> = {}): GameFixEntry {
  return {
    console: 'gba',
    title: 'Example Game',
    system: 'Game Boy Advance',
    size: 1048576,
    sha1: SHA,
    crc32: null,
    breaks: 'Freezes at stage 2',
    helps: { emulator: 'mGBA', core: null },
    source: 'https://github.com/libretro/docs/blob/master/docs/example.md',
    date: '2026-12-30',
    confirmedBy: 0,
    ...over
  }
}

describe('matching a known fix to one exact file', () => {
  it('matches by SHA-1 and size, and only in the same console', () => {
    const e = good()
    expect(matchKnownFixes([e], facts()).exact).toEqual([e])
    expect(matchKnownFixes([good({ console: 'nes' })], facts()).exact).toEqual([])
  })

  it('matches by CRC-32 when the entry has no SHA-1, and needs the same size', () => {
    const e = good({ sha1: null, crc32: '0badf00d' })
    expect(matchKnownFixes([e], facts()).exact).toEqual([e])
    expect(matchKnownFixes([good({ sha1: null, crc32: '0badf00d', size: 5 })], facts()).exact).toEqual([])
  })

  it('does not match when any given hash differs, even if the other one agrees', () => {
    expect(matchKnownFixes([good({ sha1: SHA2 })], facts()).exact).toEqual([])
    expect(matchKnownFixes([good({ sha1: SHA, crc32: '00000000' })], facts()).exact).toEqual([])
  })

  it('matches the file after its header, when there is one', () => {
    const e = good({ sha1: SHA2, size: 1000 })
    const f = facts({ skipped: { size: 1000, sha1: SHA2, crc32: '11111111' } })
    expect(matchKnownFixes([e], f).exact).toEqual([e])
    expect(matchKnownFixes([e], facts()).exact).toEqual([])
  })

  it('never matches by title: a same title with another checksum is only a note', () => {
    const other = good({ sha1: SHA2, title: 'Example Game (Europe)' })
    const m = matchKnownFixes([other], facts())
    expect(m.exact).toEqual([])
    expect(m.otherVersion).toEqual([other])
  })

  it('gives no note when there is an exact match, or no usable title', () => {
    const same = good({ sha1: SHA2, title: 'Example Game' })
    expect(matchKnownFixes([good(), same], facts()).otherVersion).toEqual([])
    expect(matchKnownFixes([same], facts({ title: '(USA)' })).otherVersion).toEqual([])
  })

  it('title words ignore brackets and punctuation', () => {
    expect(titleKey('Example Game (USA) [!]')).toBe('example game')
    expect(titleKey("Zelda: Link's Awakening (Europe)")).toBe('zelda link s awakening')
  })

  it('a view holds words only: no checksum and no size', () => {
    const v = viewOf(good({ confirmedBy: 2 }))
    expect(v).toEqual({
      title: 'Example Game',
      breaks: 'Freezes at stage 2',
      emulator: 'mGBA',
      core: null,
      source: 'https://github.com/libretro/docs/blob/master/docs/example.md',
      date: '2026-12-30',
      seen: 'confirmed by 2'
    })
    expect(viewOf(good()).seen).toBe('reported')
  })
})

describe('the text to give a fix back', () => {
  it('holds console, checksum, emulator and option, and no title or path', () => {
    const text = fixReportText({ console: 'gba', system: 'Game Boy Advance', size: 1048576, sha1: SHA, crc32: '0badf00d', emulator: 'mGBA', core: null, breaks: 'stage 2' })
    expect(text).toContain('Console: gba')
    expect(text).toContain(`SHA-1: ${SHA}`)
    expect(text).toContain('CRC-32: 0badf00d')
    expect(text).toContain('Emulator: mGBA')
    expect(text).toContain('Core: none')
    expect(text).not.toMatch(/[\\/]|Example|\.gba/)
  })

  it('says "not set" when no emulator was chosen', () => {
    const text = fixReportText({ console: 'gba', system: 'x', size: 1, sha1: SHA, crc32: '00000000', emulator: null, core: null, breaks: '' })
    expect(text).toContain('Emulator: not set')
    expect(text).toContain('What breaks: not written')
  })
})
