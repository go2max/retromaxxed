import { describe, expect, it } from 'vitest'
import {
  chooseFormFields,
  draftDeviceReport,
  DEVICE_FORM_BASE,
  formUrl,
  needsDeviceReport,
  pick,
  privateWordsFrom,
  browserFallbackNote,
  copyText,
  reportAsText,
  scrubPrivate,
  type DeviceFields,
  FORM_FIELDS
} from '../src/core/device-report'
import type { CardReport, DtbFile, ScreenResult } from '../src/core/types'
import { openDeviceForm } from '../src/main/device-report'

const USER = 'jsmith-test'
const HOST = 'bench-pc-test'
const HOME = '/home/jsmith-test'

function dtb(overrides: Partial<DtbFile> = {}): DtbFile {
  return {
    name: 'rk3326-r36s-linux.dtb',
    size: 40960,
    sha256: 'a'.repeat(64),
    compatible: ['rockchip,rk3326', 'vendor,panel-x'],
    model: 'R36S Test',
    screenKey: 'b'.repeat(64),
    active: true,
    readable: true,
    modified: null,
    problem: null,
    ...overrides
  } as DtbFile
}

function report(overrides: Partial<CardReport> = {}, dtbs: DtbFile[] = [dtb()]): CardReport {
  const screen: ScreenResult = { status: 'unknown', panel: null, models: [], mayBeClone: false, evidence: [] }
  return {
    driveId: 'x',
    title: 'x',
    partitions: [],
    chip: { chip: 'rk3326', found: null } as CardReport['chip'],
    system: { family: 'arkos-family', evidence: [] } as CardReport['system'],
    cloneHint: null,
    screen,
    layout: 'system-and-games',
    dtbs,
    otherFiles: [],
    consoles: [],
    notes: [],
    isSample: false,
    ...overrides
  } as CardReport
}

const privateWords = privateWordsFrom({ username: USER, hostname: HOST, home: HOME })

function draft(r: CardReport = report()): DeviceFields {
  return draftDeviceReport({ report: r, appVersion: '1.4.0', privateWords })
}

describe('draftDeviceReport', () => {
  it('lists each file with its size, hash, screen fingerprint and names', () => {
    const d = draft()
    expect(d.dtb_files).toBe('rk3326-r36s-linux.dtb, 40960 bytes, in use')
    expect(d.dtb_sha256).toBe(`rk3326-r36s-linux.dtb: ${'a'.repeat(64)}`)
    expect(d.extra).toContain(`rk3326-r36s-linux.dtb: ${'b'.repeat(64)}`)
    expect(d.extra).toContain('model R36S Test; names rockchip,rk3326, vendor,panel-x')
    expect(d.extra).toContain('System found: unknown')
    expect(d.extra).toContain('App version: 1.4.0')
    expect(d.title).toBe('Device report: rk3326-r36s-linux.dtb')
  })

  it('leaves the answers empty for the person to type', () => {
    const d = draft()
    expect([d.seller, d.board_marking, d.screen_status, d.sound_status]).toEqual(['', '', '', ''])
  })

  it('says could not be read for an unreadable file, never none or empty', () => {
    const d = draft(report({}, [dtb({ readable: false, sha256: '', screenKey: null, problem: 'unreadable', size: 9 })]))
    expect(d.dtb_files).toContain('9 bytes, could not be read')
    expect(d.dtb_sha256).toBe('rk3326-r36s-linux.dtb: could not be read')
    expect(d.extra).toContain('rk3326-r36s-linux.dtb: not known')
  })

  it('gives the reason for a file that is not a hardware file', () => {
    const d = draft(report({}, [dtb({ readable: false, problem: 'cut-off', compatible: [], model: null, screenKey: null })]))
    expect(d.dtb_files).toContain('cut off')
  })

  it('shows the system only when it was found with a status the app can state', () => {
    const named = report({
      systemName: { status: 'most-likely', system: 'Test OS', candidates: [], evidence: ['A marker.'] }
    })
    expect(draft(named).extra).toMatch(/System found: .*Test OS/)
    const unsure = report({ systemName: { status: 'unknown', system: null, candidates: [], evidence: [] } })
    expect(draft(unsure).extra).toContain('System found: unknown')
    const cannot = report({ systemName: { status: 'couldnt-tell', system: null, candidates: [], evidence: [] } })
    expect(draft(cannot).extra).toContain('System found: unknown')
    const split = report({ systemName: { status: 'cant-tell', system: null, candidates: ['A', 'B'], evidence: [] } })
    expect(draft(split).extra).toContain("System found: Can't tell between A and B")
  })

  it('removes the computer user name, host name, home folder and drive letters from what the app adds', () => {
    const r = report({}, [
      dtb({
        name: `E:\\Users\\${USER}\\rk3326.dtb`,
        model: `Made by ${USER} on ${HOST}`,
        compatible: [`${HOME}/vendor`]
      })
    ])
    const d = draft(r)
    const added = [d.title, d.dtb_files, d.dtb_sha256, d.extra].join('\n')
    expect(added.toLowerCase()).not.toContain(USER)
    expect(added.toLowerCase()).not.toContain(HOST)
    expect(added).not.toContain('/')
    expect(added).not.toContain('\\')
    expect(added).not.toContain('E:')
  })

  it('keeps the words out of the form link and the copied text too', () => {
    const r = report({}, [dtb({ name: `${USER}.dtb`, model: USER })])
    const d = draft(r)
    const link = formUrl(d).toLowerCase()
    expect(link).not.toContain(USER)
    expect(reportAsText(d).toLowerCase()).not.toContain(USER)
  })

  it('does not change the answers the person typed', () => {
    const typed = { ...draft(), seller: `${USER} shop`, board_marking: 'R36S-V21 2024' }
    expect(formUrl(typed)).toContain(encodeURIComponent(`${USER} shop`))
    expect(formUrl(typed)).toContain(encodeURIComponent('R36S-V21 2024'))
  })
})

describe('scrubPrivate and privateWordsFrom', () => {
  it('leaves very short words alone', () => {
    expect(scrubPrivate('ab cat', ['ab'])).toBe('ab cat')
  })
  it('drops words that are too short or empty from the list', () => {
    expect(privateWordsFrom({ username: 'al', hostname: '', home: '/home/al' })).toEqual([])
  })
  it('keeps the last folder of a Windows home folder', () => {
    expect(privateWordsFrom({ username: '', hostname: '', home: 'C:\\Users\\Sam Ray' })).toEqual(['Sam Ray'])
  })
})

describe('form link', () => {
  it('encodes & # and line breaks exactly', () => {
    const url = formUrl({ title: 'A & B #1', extra: 'line one\nline two & more' })
    expect(url).toBe(`${DEVICE_FORM_BASE}?template=device-report.yml&title=A%20%26%20B%20%231&extra=line%20one%0Aline%20two%20%26%20more`)
  })

  it('uses only the fixed project address', () => {
    expect(formUrl({ seller: 'x' }).startsWith('https://github.com/go2max/rk3326-studio/issues/new?')).toBe(true)
  })

  it('uses the form field ids of device-report.yml', () => {
    expect(FORM_FIELDS).toEqual(
      expect.arrayContaining(['screen_status', 'sound_status', 'seller', 'board_marking', 'dtb_files', 'dtb_sha256', 'extra'])
    )
  })

  it('leaves out answers that are empty', () => {
    expect(formUrl({ seller: '', board_marking: 'x' })).toBe(`${DEVICE_FORM_BASE}?template=device-report.yml&board_marking=x`)
  })

  it('keeps every answer in the link when it fits', () => {
    const d = draft()
    const plan = chooseFormFields(d)
    expect(plan.leftOut).toEqual([])
    expect(plan.inUrl).toEqual(['title', 'dtb_files', 'dtb_sha256', 'extra'])
  })

  it('takes a very long file list to the clipboard instead of breaking the link', () => {
    const many = Array.from({ length: 400 }, (_, i) => dtb({ name: `variant-${i}-${'x'.repeat(30)}.dtb` }))
    const d = draft(report({}, many))
    const plan = chooseFormFields(d)
    expect(plan.leftOut.length).toBeGreaterThan(0)
    expect(formUrl(pick(d, plan.inUrl)).length).toBeLessThanOrEqual(7000)
    expect(plan.inUrl).toContain('title')
    expect(plan.leftOut).toContain('dtb_files')
    // The whole report still has every file.
    expect(reportAsText(d)).toContain(`variant-399-`)
  })

  it('refuses a link over the limit from the window', async () => {
    const big = 'q'.repeat(2900)
    let opened = false
    const result = await openDeviceForm(
      { extra: big, dtb_files: big, dtb_sha256: big, seller: big, board_marking: big, title: big },
      async () => {
        opened = true
      }
    )
    expect(result).toEqual({ status: 'refused' })
    expect(opened).toBe(false)
  })
})

describe('browser fallback', () => {
  it('copies the same report text when the browser refuses to open', async () => {
    const written: string[] = []
    const result = await openDeviceForm({ title: 'T' }, async () => {
      throw new Error('no browser')
    })
    expect(result.status).toBe('failed')
    const copied = await copyText(reportAsText(draft()), async (text) => {
      written.push(text)
    })
    expect(copied).toBe(true)
    expect(written).toEqual([reportAsText(draft())])
  })

  it('says the report is on the clipboard when the copy works', () => {
    expect(browserFallbackNote(true)).toContain('on the clipboard')
  })

  it('says to copy by hand when the clipboard also fails, without throwing', async () => {
    const copied = await copyText('x', async () => {
      throw new Error('clipboard refused')
    })
    expect(copied).toBe(false)
    expect(browserFallbackNote(false)).toContain('copy it yourself')
  })

  it('never says the report was sent', () => {
    for (const copied of [true, false]) expect(browserFallbackNote(copied).toLowerCase()).not.toMatch(/\bsent\b/)
  })
})

describe('openDeviceForm', () => {
  it('opens the built address with a fake opener, never the real one', async () => {
    const seen: string[] = []
    const result = await openDeviceForm({ title: 'T & #', seller: 'Shop\nline' }, async (url) => {
      seen.push(url)
    })
    expect(result).toEqual({ status: 'opened' })
    expect(seen).toEqual([`${DEVICE_FORM_BASE}?template=device-report.yml&title=T%20%26%20%23&seller=Shop%0Aline`])
  })

  it('reports a failing browser and still lets the report be copied', async () => {
    const result = await openDeviceForm({ title: 'T' }, async () => {
      throw new Error('no browser')
    })
    expect(result).toEqual({ status: 'failed' })
    expect(reportAsText(draft())).toContain('Hardware files, sizes:')
  })

  it('refuses unknown keys, non-text values, and text over the field limit', async () => {
    const opener = async () => {
      throw new Error('must not open')
    }
    await expect(openDeviceForm({ url: 'https://example.org' }, opener)).resolves.toEqual({ status: 'refused' })
    await expect(openDeviceForm({ seller: 5 }, opener)).resolves.toEqual({ status: 'refused' })
    await expect(openDeviceForm({ seller: 'x'.repeat(3001) }, opener)).resolves.toEqual({ status: 'refused' })
    await expect(openDeviceForm(['x'], opener)).resolves.toEqual({ status: 'refused' })
    await expect(openDeviceForm(null, opener)).resolves.toEqual({ status: 'refused' })
  })
})

describe('needsDeviceReport', () => {
  it('prompts for an unknown hardware file on a real card', () => {
    expect(needsDeviceReport(report())).toBe(true)
  })
  it('does not prompt for a known screen, a sample, a games-only card or no hardware file', () => {
    const known = report({ screen: { status: 'known', panel: 'Panel 4', models: ['X'], mayBeClone: false, evidence: [] } })
    expect(needsDeviceReport(known)).toBe(false)
    expect(needsDeviceReport(report({ isSample: true }))).toBe(false)
    expect(needsDeviceReport(report({ layout: 'games-only' }))).toBe(false)
    expect(needsDeviceReport(report({}, []))).toBe(false)
  })
})
