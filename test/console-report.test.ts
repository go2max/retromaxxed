import { describe, expect, it } from 'vitest'
import { checkConsoleChoice, formatChoiceFile, parseConsoleReport, testedNote } from '../src/core/console-report'

const OK = [
  'format=1',
  'status=ok',
  'os=dArkOS 2 (test)',
  'listed=snes\tretroarch\tsnes9x',
  'listed=snes\tretroarch\tsnes9x2010',
  'listed=snes\tstandalone\tmednafen',
  'listed=psx\tretroarch\tpcsx_rearmed',
  'current=snes\tretroarch\tsnes9x',
  'current=psx\t-\t-',
].join('\n')

describe('parseConsoleReport', () => {
  it('reads consoles, emulators, cores and the current values', () => {
    const r = parseConsoleReport(OK)
    expect(r.status).toBe('ok')
    if (r.status !== 'ok') return
    expect(r.os).toBe('dArkOS 2 (test)')
    expect(r.consoles.map((c) => c.system)).toEqual(['snes', 'psx'])
    expect(r.consoles[0]!.emulators).toEqual([
      { name: 'retroarch', cores: ['snes9x', 'snes9x2010'] },
      { name: 'standalone', cores: ['mednafen'] },
    ])
    expect(r.consoles[0]!.current).toEqual({ emulator: 'retroarch', core: 'snes9x' })
    expect(r.consoles[1]!.current).toBeNull()
  })

  it('says unreadable when the handheld could not read its system list, never as an empty list', () => {
    const r = parseConsoleReport('format=1\nstatus=unreadable\nos=x')
    expect(r).toEqual({ status: 'unreadable', os: 'x', consoles: [] })
  })

  it('refuses damaged reports with a reason: wrong format, no status, bad names, unknown lines, too big', () => {
    expect(parseConsoleReport('format=2\nstatus=ok').status).toBe('damaged')
    expect(parseConsoleReport('format=1\nos=x').status).toBe('damaged')
    expect(parseConsoleReport('format=1\nstatus=ok\nlisted=snes\tretro arch\tsnes9x').status).toBe('damaged')
    expect(parseConsoleReport('format=1\nstatus=ok\nlisted=snes\tretroarch').status).toBe('damaged')
    expect(parseConsoleReport('format=1\nstatus=ok\nsomething=else').status).toBe('damaged')
    expect(parseConsoleReport('').status).toBe('damaged')
    expect(parseConsoleReport('format=1\nstatus=ok\n' + 'x'.repeat(70000)).status).toBe('damaged')
  })

  it('drops odd characters from the OS name and keeps it short', () => {
    const r = parseConsoleReport('format=1\nstatus=ok\nos=<b>dArk;OS</b> ' + 'v'.repeat(200))
    expect(r.status === 'ok' && r.os.length).toBe(80)
    expect(r.status === 'ok' && r.os.startsWith('bdArkOSb ')).toBe(true)
  })
})

describe('checkConsoleChoice', () => {
  const report = parseConsoleReport(OK)
  if (report.status !== 'ok') throw new Error('fixture')

  it('accepts a pair the report lists', () => {
    expect(checkConsoleChoice(report, { system: 'snes', emulator: 'standalone', core: 'mednafen' })).toEqual({ ok: true })
  })

  it('gives a reason for a system, an emulator or a core it does not list', () => {
    expect(checkConsoleChoice(report, { system: 'nes', emulator: 'retroarch', core: 'fceumm' })).toEqual({
      ok: false,
      reason: 'nes is not on this card\'s system list.',
    })
    expect(checkConsoleChoice(report, { system: 'snes', emulator: 'mame', core: 'x' }).ok).toBe(false)
    expect(checkConsoleChoice(report, { system: 'snes', emulator: 'retroarch', core: 'mednafen' }).ok).toBe(false)
  })
})

describe('formatChoiceFile', () => {
  it('writes one tab-separated line per console, and nothing for an empty list', () => {
    expect(formatChoiceFile([{ system: 'snes', emulator: 'retroarch', core: 'snes9x2010' }])).toBe('snes\tretroarch\tsnes9x2010\n')
    expect(formatChoiceFile([])).toBe('')
  })

  it('refuses names that are not plain, a console named twice, and too many lines', () => {
    expect(formatChoiceFile([{ system: '../x', emulator: 'retroarch', core: 'a' }])).toBeNull()
    expect(formatChoiceFile([{ system: 'snes', emulator: 'retro arch', core: 'a' }])).toBeNull()
    expect(formatChoiceFile([{ system: 'snes', emulator: 'a', core: 'b' }, { system: 'snes', emulator: 'a', core: 'c' }])).toBeNull()
    const many = Array.from({ length: 201 }, (_, i) => ({ system: `s${i}`, emulator: 'a', core: 'b' }))
    expect(formatChoiceFile(many)).toBeNull()
  })
})

describe('testedNote', () => {
  const tested = [{ system: 'snes', emulator: 'retroarch', core: 'snes9x', version: 'dArkOS 2', tester: 'Test person' }]
  it('shows a tested note only for the same system, emulator, core and handheld version', () => {
    expect(testedNote(tested, 'snes', { emulator: 'retroarch', core: 'snes9x' }, 'dArkOS 2')).toEqual({ version: 'dArkOS 2', tester: 'Test person' })
    expect(testedNote(tested, 'snes', { emulator: 'retroarch', core: 'snes9x' }, 'ArkOS 9')).toBeNull()
    expect(testedNote(tested, 'snes', { emulator: 'retroarch', core: 'snes9x2010' }, 'dArkOS 2')).toBeNull()
  })
  it('shows nothing when the list is empty', () => {
    expect(testedNote([], 'snes', { emulator: 'retroarch', core: 'snes9x' }, 'dArkOS 2')).toBeNull()
  })
})
