import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { autosaveLineShown, autosaveToInstall, AUTOSAVE_CHOICE, AUTOSAVE_LABEL, AUTOSAVE_OPTIONS, AUTOSAVE_REASON, isAutosaveValue } from '../src/core/autosave-offer'
import { installHelper, readHandheld, readHandheldReport } from '../src/core/handheld'
import { readAsks, setAsk } from '../src/core/clock-asks'
import type { Drive } from '../src/core/types'

// "Write in-game saves to the card" (#383). Fake card only: nothing here is a real handheld, and no real card is touched.

let base: string
let fs: string

function drive(): Drive {
  return {
    id: 'card', name: 'Card', size: 16e9, bus: 'usb', removable: true, system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'exfat', size: 15e9, mountPath: join(fs, 'roms') }]
  }
}

function put(rel: string, text: string): void {
  const path = join(fs, rel)
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, text)
}

function settingsText(): string {
  return readFileSync(join(fs, 'roms', 'rk3326-studio', 'settings.conf'), 'utf8')
}

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'rk3326-autosave-offer-'))
  fs = join(base, 'fs')
  mkdirSync(join(fs, 'roms', 'tools'), { recursive: true })
})

afterEach(() => {
  rmSync(base, { recursive: true, force: true })
})

describe('the offer on a new card: yes, not now, earlier choice, changed value, damaged input', () => {
  it('yes: the value offered is sent with the install and written to the card in the same step', async () => {
    expect(autosaveToInstall({}, '60')).toBe('60')
    expect(await installHelper(drive(), null, '60')).toEqual({ status: 'done' })
    expect(settingsText()).toContain(`set.${AUTOSAVE_CHOICE}=60`)
    expect((await readHandheld(drive(), { refreshThemes: false })).choices[AUTOSAVE_CHOICE]).toBe('60')
  })

  it('not now: nothing is sent, so the install writes no save setting', async () => {
    expect(autosaveToInstall({}, null)).toBeNull()
    expect(await installHelper(drive(), null, null)).toEqual({ status: 'done' })
    expect(settingsText()).not.toContain(AUTOSAVE_CHOICE)
  })

  it('earlier choice: a save setting already on the card wins over the offer', async () => {
    put('roms/rk3326-studio/settings.conf', `format=1\nset.${AUTOSAVE_CHOICE}=600\nvolume=40\n`)
    expect(autosaveToInstall({ [AUTOSAVE_CHOICE]: '600' }, '60')).toBeNull()
    expect(await installHelper(drive(), null, '60')).toEqual({ status: 'done' })
    const text = settingsText()
    expect(text).toContain(`set.${AUTOSAVE_CHOICE}=600`)
    expect(text).not.toContain(`set.${AUTOSAVE_CHOICE}=60\n`)
    expect(text).toContain('volume=40\n')
  })

  it('changed value: the value the person picks is the one written', async () => {
    expect(autosaveToInstall({}, '300')).toBe('300')
    expect(await installHelper(drive(), null, '300')).toEqual({ status: 'done' })
    expect(settingsText()).toContain(`set.${AUTOSAVE_CHOICE}=300`)
  })

  it('damaged input: a value that is not one of the four is never sent or written', async () => {
    expect(isAutosaveValue('7')).toBe(false)
    expect(isAutosaveValue('1')).toBe(false)
    expect(autosaveToInstall({}, '7')).toBeNull()
    expect(autosaveToInstall(null, '60')).toBeNull()
  })

  it('the picker offers off, every minute, every 5 and every 10 minutes, and the fill says why', () => {
    expect(AUTOSAVE_OPTIONS.map((o) => o.value)).toEqual(['0', '60', '300', '600'])
    expect(AUTOSAVE_OPTIONS.map((o) => o.label)).toEqual(['off', 'every minute', 'every 5 minutes', 'every 10 minutes'])
    expect(AUTOSAVE_LABEL).toBe('Write in-game saves to the card')
    expect(AUTOSAVE_REASON).toBe('so a flat battery loses at most a minute')
  })
})

describe('the one quiet line on the Saves tab for an older card', () => {
  it('shows when the report says saves are written only on closing', async () => {
    put('roms/rk3326-studio/settings.conf', 'format=1\n')
    put('roms/rk3326-studio/helper.json', '{"autosave":0}')
    const report = await readHandheldReport(drive())
    expect(report?.savesOnClose).toBe(true)
    expect(autosaveLineShown(report, false)).toBe(true)
  })

  it('no report: no line', async () => {
    expect(await readHandheldReport(drive())).toBeNull()
    expect(autosaveLineShown(null, false)).toBe(false)
  })

  it('already on: no line', async () => {
    put('roms/rk3326-studio/settings.conf', 'format=1\n')
    put('roms/rk3326-studio/helper.json', '{"autosave":60}')
    const report = await readHandheldReport(drive())
    expect(report?.savesOnClose).toBe(false)
    expect(autosaveLineShown(report, false)).toBe(false)
  })

  it('damaged report: a helper.json that cannot be read gives no line', async () => {
    put('roms/rk3326-studio/settings.conf', 'format=1\n')
    put('roms/rk3326-studio/helper.json', '{"autosave": ')
    const report = await readHandheldReport(drive())
    expect(report?.savesOnClose).toBeNull()
    expect(autosaveLineShown(report, false)).toBe(false)
    put('roms/rk3326-studio/helper.json', '{"autosave":"soon"}')
    expect((await readHandheldReport(drive()))?.savesOnClose).toBeNull()
  })

  it('dismissed: "Not for this card" hides the line', async () => {
    put('roms/rk3326-studio/settings.conf', 'format=1\n')
    put('roms/rk3326-studio/helper.json', '{"autosave":0}')
    const report = await readHandheldReport(drive())
    expect(autosaveLineShown(report, true)).toBe(false)
  })

  it('two cards: dismissing one card leaves the other card asking', async () => {
    const file = join(base, 'autosave-asks.json')
    await setAsk(file, '0123456789ab', true)
    const asks = await readAsks(file)
    expect(asks.has('0123456789ab')).toBe(true)
    expect(asks.has('ba9876543210')).toBe(false)
    const report = { savesOnClose: true }
    expect(autosaveLineShown(report, asks.has('0123456789ab'))).toBe(false)
    expect(autosaveLineShown(report, asks.has('ba9876543210'))).toBe(true)
  })
})
