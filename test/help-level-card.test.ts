import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, formatSettings, parseFull, readHandheld, saveSettings } from '../src/core/handheld'
import type { Drive } from '../src/core/types'

function drive(mountPath: string): Drive {
  return {
    id: 'card', name: 'Card', size: 16e9, bus: 'usb', removable: true, system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'exfat', size: 15e9, mountPath }]
  }
}

const mounts: string[] = []
afterEach(() => {
  for (const mount of mounts.splice(0)) rmSync(mount, { recursive: true, force: true })
})

describe('the answer on the card (settings.conf)', () => {
  it('reads a valid answer, and treats a missing or unknown one as not answered', () => {
    expect(parseFull('format=1\nhelp=technical\n').helpLevel).toBe('technical')
    expect(parseFull('format=1\nhelp=auto\n').helpLevel).toBe('auto')
    expect(parseFull('format=1\n').helpLevel).toBeNull()
    expect(parseFull('format=1\nhelp=someday\n').helpLevel).toBeNull()
    expect(parseFull('format=1\nhelp=\n').helpLevel).toBeNull()
  })

  it('writes the answer only when there is one', () => {
    expect(formatSettings(DEFAULT_SETTINGS, false, {}, [], undefined, 1, null, 'auto')).toContain('\nhelp=auto\n')
    expect(formatSettings(DEFAULT_SETTINGS, false)).not.toMatch(/^help=/m)
  })

  it('keeps the answer when the settings are written again, and the value round-trips', () => {
    const first = formatSettings(DEFAULT_SETTINGS, false, {}, [], undefined, 1, null, 'technical')
    const parsed = parseFull(first)
    expect(parsed.helpLevel).toBe('technical')
    const again = formatSettings(parsed.settings, parsed.removeRequested, parsed.choices, parsed.kept, parsed.menu, 2, parsed.theme, parsed.helpLevel)
    expect(parseFull(again).helpLevel).toBe('technical')
    expect(again.match(/^help=/gm)).toHaveLength(1)
  })

  it('a write that does not carry the answer drops it, so every writer must pass it on', () => {
    const parsed = parseFull(formatSettings(DEFAULT_SETTINGS, false, {}, [], undefined, 1, null, 'auto'))
    expect(parseFull(formatSettings(parsed.settings, false)).helpLevel).toBeNull()
  })
})

describe('saving the card settings with the answer', () => {
  /** A fake card with the helper's settings file holding `text`. Returns the folder's mount path. */
  function cardWith(text: string): string {
    const mount = mkdtempSync(join(tmpdir(), 'rk3326-help-card-'))
    mounts.push(mount)
    mkdirSync(join(mount, 'rk3326-studio'), { recursive: true })
    writeFileSync(join(mount, 'rk3326-studio', 'settings.conf'), text)
    return mount
  }
  const settingsText = (mount: string) => readFileSync(join(mount, 'rk3326-studio', 'settings.conf'), 'utf8')

  it('keeps the card\'s answer through an ordinary save, and writes the app\'s answer when it is given', async () => {
    const mount = cardWith('format=1\nhelp=technical\nvolume=\n')
    const first = await readHandheld(drive(mount))
    expect(await saveSettings(drive(mount), first.settings, first.version)).toEqual({ status: 'done' })
    expect(settingsText(mount)).toContain('\nhelp=technical\n')

    const again = await readHandheld(drive(mount))
    expect(await saveSettings(drive(mount), again.settings, again.version, undefined, 'auto')).toEqual({ status: 'done' })
    expect(settingsText(mount)).toContain('\nhelp=auto\n')
    expect(settingsText(mount).match(/^help=/gm)).toHaveLength(1)
  })

  it('an unknown answer on the card is read as not answered, and is not written back as a choice', async () => {
    const mount = cardWith('format=1\nhelp=someday\n')
    const first = await readHandheld(drive(mount))
    expect(await saveSettings(drive(mount), first.settings, first.version)).toEqual({ status: 'done' })
    expect(settingsText(mount)).not.toMatch(/^help=/m)
  })
})
