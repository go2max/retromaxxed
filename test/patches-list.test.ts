import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { findEntries, readEntry, readPatchList } from '../src/core/patches-list'

const realList = readFileSync(join(__dirname, '..', 'data', 'patches.json'), 'utf8')

const good = {
  id: 'example-fix',
  title: 'Example fix',
  seen: 'The example screen says so.',
  words: ['example screen'],
  cause: 'Most likely the example.',
  proof: 'Checked on a copy.',
  system: 'PlayStation',
  emulator: 'RetroArch',
  file: null,
  change: { kind: 'steps', steps: ['Do one plain thing.'] },
  check: 'Look again.',
  undo: 'Put it back.',
  state: 'repaired-on-copy',
  sources: [{ title: 'Reference', url: 'https://example.org/reference' }]
}

const withChange = (change: unknown) => ({ ...good, change })

describe('the real list', () => {
  it('reads every entry in data/patches.json, with nothing refused', () => {
    const list = readPatchList(realList)
    expect(list.refused).toEqual([])
    expect(list.entries.map((e) => e.id)).toEqual([
      'ps1-memory-card-screen',
      'portmaster-needs-wifi',
      'mac-hidden-files',
      'same-game-two-names',
      'psp-game-in-psx',
      'ports-not-complete'
    ])
  })

  it('marks idea entries as read only, and the entries confirmed on a copy as not read only', () => {
    const list = readPatchList(realList)
    const confirmed = list.entries.filter((e) => e.state === 'confirmed-on-copy')
    expect(confirmed.map((e) => e.id).sort()).toEqual(['ports-not-complete', 'ps1-memory-card-screen', 'psp-game-in-psx', 'same-game-two-names'])
    expect(list.entries.filter((e) => e.state === 'idea').every((e) => e.readOnly)).toBe(true)
    expect(confirmed.every((e) => !e.readOnly)).toBe(true)
  })

  it('finds the ports entry from a black screen that goes back to the menu', () => {
    const list = readPatchList(realList)
    expect(findEntries(list.entries, 'black screen, then back to the menu').map((e) => e.id)).toContain('ports-not-complete')
  })

  it('finds the PS1 menu entry from words on the screen', () => {
    const list = readPatchList(realList)
    for (const typed of ['memory card', 'memory card screen', 'cd player', "won't start"]) {
      expect(findEntries(list.entries, typed).map((e) => e.id)).toContain('ps1-memory-card-screen')
    }
  })
})

describe('refusing bad entries', () => {
  it('reads an entry confirmed on a copy', () => {
    expect('entry' in readEntry({ ...good, state: 'confirmed-on-copy' })).toBe(true)
  })

  it('reads a good entry', () => {
    expect('entry' in readEntry(good)).toBe(true)
  })

  it('refuses an unknown kind of change', () => {
    const result = readEntry(withChange({ kind: 'run-script', script: 'x' }))
    expect('reason' in result && result.reason).toMatch(/not one the app knows/)
  })

  it('refuses a SHA-256 that is not 64 lower-case hex characters', () => {
    const result = readEntry({ ...good, file: { name: 'a.bin', bytes: 10, sha256: 'ABC' } })
    expect('reason' in result && result.reason).toMatch(/SHA-256/)
  })

  it('accepts a correct SHA-256 form', () => {
    const result = readEntry({ ...good, file: { name: 'a.bin', bytes: 10, sha256: 'a'.repeat(64) } })
    expect('entry' in result).toBe(true)
  })

  it('refuses text that is too long', () => {
    const result = readEntry({ ...good, cause: 'x'.repeat(401) })
    expect('reason' in result).toBe(true)
  })

  it('refuses hidden or direction-changing characters in words', () => {
    expect('reason' in readEntry({ ...good, seen: 'Save\u202eok' })).toBe(true)
    expect('reason' in readEntry({ ...good, seen: 'Save\u0007ok' })).toBe(true)
  })

  it('refuses a link that is not https', () => {
    const result = readEntry({ ...good, sources: [{ title: 'Old', url: 'http://example.org/x' }] })
    expect('reason' in result).toBe(true)
  })

  it('refuses an unknown state', () => {
    expect('reason' in readEntry({ ...good, state: 'approved' })).toBe(true)
  })

  it('refuses a setting change with no value', () => {
    expect('reason' in readEntry(withChange({ kind: 'setting', setting: 'autosave_interval' }))).toBe(true)
  })

  it('refuses steps with too many sentences', () => {
    const steps = Array.from({ length: 13 }, (_, i) => `Step ${i}.`)
    expect('reason' in readEntry(withChange({ kind: 'steps', steps }))).toBe(true)
  })

  it('refuses a tool id that is not a plain id', () => {
    expect('reason' in readEntry(withChange({ kind: 'open-tool', tool: '../etc' }))).toBe(true)
  })

  it('refuses a file that is not a list at all, and says so once', () => {
    const list = readPatchList('{"format": 2, "patches": []}')
    expect(list.entries).toEqual([])
    expect(list.refused).toHaveLength(1)
  })

  it('refuses text that is not JSON', () => {
    expect(readPatchList('not json').refused[0]!.reason).toMatch(/JSON/)
  })

  it('keeps the good entries when one is bad, and refuses a repeated id', () => {
    const text = JSON.stringify({ format: 1, patches: [good, { ...good, change: { kind: 'bad' } }, good] })
    const list = readPatchList(text)
    expect(list.entries).toHaveLength(1)
    expect(list.refused.map((r) => r.reason).join(' ')).toMatch(/used twice|not one the app knows/)
  })
})

describe('finding entries from words', () => {
  it('finds nothing for words that match no entry', () => {
    expect(findEntries(readPatchList(realList).entries, 'quarterly revenue')).toEqual([])
  })

  it('finds nothing for an empty search', () => {
    expect(findEntries(readPatchList(realList).entries, '   ')).toEqual([])
  })
})
