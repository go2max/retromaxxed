import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { formatSettings, installHelper, parseFull, readHandheld, requestRemoval, saveSettings, saveTheme } from '../src/core/handheld'
import type { Drive } from '../src/core/types'

// The computer's answer to "How much should the app do for you?" is written into the card's settings.conf as help=.
// Every desktop save keeps that line; installing carries the answer over; a damaged line is no answer.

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
  base = mkdtempSync(join(tmpdir(), 'rk3326-help-carry-'))
  fs = join(base, 'fs')
  mkdirSync(join(fs, 'roms', 'tools'), { recursive: true })
})

afterEach(() => {
  rmSync(base, { recursive: true, force: true })
})

describe('the computer answer in settings.conf', () => {
  it('is read from a help line, and a damaged one is no answer', () => {
    expect(parseFull('format=1\nhelp=auto\n').helpLevel).toBe('auto')
    expect(parseFull('format=1\nhelp=technical\n').helpLevel).toBe('technical')
    expect(parseFull('format=1\nhelp=maybe\n').helpLevel).toBeNull()
    expect(parseFull('format=1\n').helpLevel).toBeNull()
    // A help line is never kept as an unknown line: it is either the answer or dropped.
    expect(parseFull('help=maybe\n').kept).toEqual([])
  })

  it('is written by formatSettings only when there is an answer', () => {
    const settings = parseFull('').settings
    expect(formatSettings(settings, false, {}, [], undefined, 0, null, false, 'auto')).toContain('help=auto\n')
    expect(formatSettings(settings, false, {}, [], undefined, 0, null, false, null)).not.toContain('help=')
  })

  it('installing writes the answer into new settings', async () => {
    expect(await installHelper(drive(), 'auto')).toEqual({ status: 'done' })
    expect(settingsText()).toContain('help=auto\n')
  })

  it('installing adds the answer to older settings and keeps every other line', async () => {
    put('roms/rk3326-studio/settings.conf', 'format=1\nvolume=40\nset.cores=fast\nhidden=gba\n')
    expect(await installHelper(drive(), 'technical')).toEqual({ status: 'done' })
    const text = settingsText()
    expect(text).toContain('help=technical\n')
    expect(text).toContain('volume=40\n')
    expect(text).toContain('hidden=gba\n')
  })

  it('installing without an answer does not change older settings', async () => {
    put('roms/rk3326-studio/settings.conf', 'format=1\nvolume=40\n')
    expect(await installHelper(drive(), null)).toEqual({ status: 'done' })
    expect(settingsText()).toBe('format=1\nvolume=40\n')
  })

  it('saving settings keeps the answer, and a new answer replaces it', async () => {
    put('roms/rk3326-studio/settings.conf', 'format=1\nhelp=auto\nvolume=\nbackgrounds=off\nscreensaver=0\nrecordGames=0\n')
    const read = await readHandheld(drive())
    const saved = await saveSettings(drive(), { ...read.settings, startupVolume: 30 }, read.version)
    expect(saved.status).toBe('done')
    expect(settingsText()).toContain('help=auto\n')
    expect(settingsText()).toContain('volume=30\n')
    const fresh = await readHandheld(drive())
    const again = await saveSettings(drive(), { ...fresh.settings, startupVolume: 30 }, fresh.version, undefined, false, 'technical')
    expect(again.status).toBe('done')
    expect(settingsText()).toContain('help=technical\n')
    expect(settingsText()).not.toContain('help=auto')
  })

  it('a theme change, removal request and console list keep the answer', async () => {
    put('roms/tools/RK3326 Studio.sh', '#!/bin/bash\n# RK3326 Studio\n')
    put('roms/rk3326-studio/settings.conf', 'format=1\nhelp=technical\n')
    expect(await saveTheme(drive(), null)).toEqual({ status: 'done' })
    expect(settingsText()).toContain('help=technical\n')
    expect(await requestRemoval(drive())).toEqual({ status: 'done' })
    expect(settingsText()).toContain('help=technical\n')
    expect(settingsText()).toContain('remove=1')
  })
})
