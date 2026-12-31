import { describe, expect, it } from 'vitest'
import { parseEmulators } from '../src/core/emulator-file'

const sum = 'd'.repeat(64)
const good = `format=1\ntime=2026-12-30T10:00:00Z\nretroarch program found 9 ${sum} RetroArch 1.19.0 (Git 1a2b)\ngpsp core found 4 ${sum} -\nmgba core unreadable 0 - -\n`

describe('the emulator list file', () => {
  it('reads a whole list, and keeps spaces in the version', () => {
    const read = parseEmulators(good)
    expect(read.kind).toBe('file')
    if (read.kind === 'file') {
      expect(read.entries[0]).toEqual({ name: 'retroarch', kind: 'program', state: 'found', size: 9, sha256: sum, version: 'RetroArch 1.19.0 (Git 1a2b)' })
      expect(read.entries[1]?.version).toBeNull()
      expect(read.entries[2]?.state).toBe('unreadable')
    }
  })
  it('an empty list of programs is still a list', () => {
    expect(parseEmulators('format=1\ntime=2026-12-30T10:00:00Z\n')).toEqual({ kind: 'file', time: '2026-12-30T10:00:00Z', entries: [] })
  })
  it('the wrong format, time or a CRLF ending is unreadable', () => {
    expect(parseEmulators('format=2\n').kind).toBe('unreadable')
    expect(parseEmulators('format=1\ntime=yesterday\n').kind).toBe('unreadable')
    expect(parseEmulators(good.replace(/\n/g, '\r\n')).kind).toBe('unreadable')
  })
  it('one bad line makes the whole file unreadable, never a partial answer', () => {
    expect(parseEmulators(good + 'gpsp core found 4 short -\n').kind).toBe('unreadable')
    expect(parseEmulators(good + 'retroarch core found 4 ' + sum + ' -\n').kind).toBe('unreadable')
    expect(parseEmulators(good + '../evil core found 4 ' + sum + ' -\n').kind).toBe('unreadable')
  })
  it('a missing entry must have no hash or version', () => {
    expect(parseEmulators('format=1\ntime=2026-12-30T10:00:00Z\ngpsp core missing 0 ' + sum + ' -\n').kind).toBe('unreadable')
  })
  it('a line with a path in it is unreadable: only names, sizes and hashes are written', () => {
    expect(parseEmulators(good + 'gpsp core found 4 ' + sum + ' /home/ark/x\n').kind).toBe('file')
    expect(parseEmulators('format=1\ntime=2026-12-30T10:00:00Z\n/opt/x core found 4 ' + sum + ' -\n').kind).toBe('unreadable')
  })
})
