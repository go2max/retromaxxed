import { describe, expect, it } from 'vitest'
import { matchFixesForFile, type GameFileFacts } from '../src/core/patches-match'
import { readEntry, type PatchEntry } from '../src/core/patches-list'

// Made-up entries and files. No real game, card or checksum is used.

const SHA = 'a'.repeat(64)
const OTHER = 'b'.repeat(64)

function entry(id: string, over: Record<string, unknown> = {}): PatchEntry {
  const raw = {
    id,
    title: 'Example fix',
    seen: 'The example screen says so.',
    words: ['example screen'],
    cause: 'Most likely the example.',
    proof: 'Checked on a copy.',
    system: 'PlayStation',
    emulator: 'RetroArch',
    file: { name: 'Game (USA).cue', bytes: 1000, sha256: SHA },
    change: { kind: 'open-tool', tool: 'ps1-cards' },
    check: 'Look again.',
    undo: 'Put it back.',
    state: 'confirmed-on-copy',
    sources: [{ title: 'Example source', url: 'https://example.com/source' }],
    ...over
  }
  const read = readEntry(raw)
  if (!('entry' in read)) throw new Error(`test entry refused: ${read.reason}`)
  return read.entry
}

const file: GameFileFacts = { name: 'Game (USA).cue', bytes: 1000, sha256: SHA }

describe('known fixes are matched by file only (#350)', () => {
  it('offers a confirmed fix that fits this exact file', () => {
    const m = matchFixesForFile([entry('one-fix')], file)
    expect(m.offer.map((e) => e.id)).toEqual(['one-fix'])
    expect(m.readOnly).toEqual([])
  })

  it('does not match on a different name, size or checksum', () => {
    const list = [entry('name-x', { file: { name: 'Other.cue', bytes: 1000, sha256: SHA } }), entry('size-x', { file: { name: 'Game (USA).cue', bytes: 999, sha256: SHA } }), entry('sum-x', { file: { name: 'Game (USA).cue', bytes: 1000, sha256: OTHER } })]
    const m = matchFixesForFile(list, file)
    expect(m.offer).toEqual([])
    expect(m.readOnly).toEqual([])
  })

  it('never matches an entry with no file, however like the title is', () => {
    expect(matchFixesForFile([entry('no-file', { file: null })], file)).toEqual({ offer: [], readOnly: [] })
  })

  it('shows an idea for reading only, with no button', () => {
    const m = matchFixesForFile([entry('an-idea', { state: 'idea' })], file)
    expect(m.offer).toEqual([])
    expect(m.readOnly.map((e) => e.id)).toEqual(['an-idea'])
  })

  it('shows a change the panel does not offer as reading only', () => {
    const m = matchFixesForFile([entry('steps-fix', { change: { kind: 'steps', steps: ['Do one plain thing.'] } })], file)
    expect(m.offer).toEqual([])
    expect(m.readOnly.map((e) => e.id)).toEqual(['steps-fix'])
  })

  it('offers nothing when the file was not read', () => {
    expect(matchFixesForFile([entry('one-fix')], { ...file, sha256: null })).toEqual({ offer: [], readOnly: [] })
  })
})
