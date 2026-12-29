import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { HELPER_VERSION, installHelper } from '../src/core/handheld'
import { tool } from '../src/main/tools/theme-video'
import type { ToolContext } from '../src/core/tool-types'
import type { Drive } from '../src/core/types'

// The Tools tab's theme actions, run as the window runs them: scan first, then the action. Real folders on a fake card.

let base: string
let fs: string
const settings = (): string => join(fs, 'roms', 'rk3326-studio', 'settings.conf')

function drive(): Drive {
  return {
    id: 'card', name: 'Card', size: 16e9, bus: 'usb', removable: true, system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'exfat', size: 15e9, mountPath: join(fs, 'roms') }]
  }
}
function context(): ToolContext {
  return {
    drive: drive(),
    vault: base,
    signal: new AbortController().signal,
    progress: () => {},
    change: async (task) => task(),
    record: async () => {},
    askSave: async () => null,
    askOpen: async () => []
  }
}
function run(action: string, args?: unknown) {
  return (tool.actions[action] as (c: ToolContext, a: unknown) => Promise<unknown>)(context(), args)
}
function themeId(name: string): number {
  return (themesScan.themes as { name: string; id: number }[]).find((t) => t.name === name)!.id
}
let themesScan: { themes: { name: string; id: number }[]; helper: string; chosen: string | null }

async function look(): Promise<void> {
  themesScan = (await run('scan')) as typeof themesScan
}

/** Puts the handheld app in one of the four states the page knows. */
async function setHelper(state: 'not-installed' | 'waiting' | 'ready' | 'outdated'): Promise<void> {
  if (state === 'not-installed') return
  expect((await installHelper(drive(), 'technical')).status).toBe('done')
  const toolFile = join(fs, 'roms', 'tools', 'RK3326 Studio.sh')
  if (state === 'outdated') writeFileSync(toolFile, readFileSync(toolFile, 'utf8').replace(/^# Version: \S+/m, '# Version: 0.0.1'))
  if (state === 'ready') {
    mkdirSync(join(fs, 'roms', 'rk3326-studio'), { recursive: true })
    writeFileSync(join(fs, 'roms', 'rk3326-studio', 'helper.json'), JSON.stringify({ format: 1, version: HELPER_VERSION }))
  }
}

beforeEach(async () => {
  base = mkdtempSync(join(tmpdir(), 'rk3326-theme-tool-'))
  fs = join(base, 'fs')
  for (const name of ['es-theme-two', 'es-theme-three']) {
    mkdirSync(join(fs, 'roms', 'themes', name), { recursive: true })
    writeFileSync(join(fs, 'roms', 'themes', name, 'theme.xml'), '<theme/>\n')
  }
  mkdirSync(join(fs, 'roms', 'tools'), { recursive: true })
  mkdirSync(join(fs, 'roms', 'snes'), { recursive: true })
  writeFileSync(join(fs, 'roms', 'snes', 'Game.sfc'), 'game')
})

afterEach(() => {
  rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

describe('the handheld app states on the Tools page', () => {
  it('not installed: scan says so, and a choice is refused', async () => {
    await look()
    expect(themesScan.helper).toBe('not-installed')
    expect(await run('useTheme', { id: themeId('es-theme-two') })).toEqual({
      status: 'refused',
      reason: 'The handheld app is not on the card yet.'
    })
    expect(() => readFileSync(settings(), 'utf8')).toThrow()
  })

  it('waiting: a choice is saved, and the scan still says waiting', async () => {
    await setHelper('waiting')
    await look()
    expect(themesScan.helper).toBe('waiting')
    expect(await run('useTheme', { id: themeId('es-theme-two') })).toEqual({ status: 'done' })
    await look()
    expect(themesScan.chosen).toBe('es-theme-two')
    expect(readFileSync(settings(), 'utf8')).toContain('theme=es-theme-two')
  })

  it('outdated: the scan says outdated, and a choice is still saved', async () => {
    await setHelper('outdated')
    await look()
    expect(themesScan.helper).toBe('outdated')
    expect(await run('useTheme', { id: themeId('es-theme-two') })).toEqual({ status: 'done' })
  })

  it('ready: the scan says ready', async () => {
    await setHelper('ready')
    await look()
    expect(themesScan.helper).toBe('ready')
  })
})

describe('the chosen theme on the Tools page', () => {
  it('a chosen theme cannot be set aside, and the refusal is shown as text, with nothing moved', async () => {
    await setHelper('ready')
    await look()
    await run('useTheme', { id: themeId('es-theme-two') })
    await look()
    const preview = (await run('previewTheme', { id: themeId('es-theme-two'), confirmed: true })) as {
      planId: string | null
      skipped: string[]
    }
    expect(preview.planId).toBeNull()
    expect(preview.skipped).toEqual(['es-theme-two is the theme the handheld is set to use, so it stays.'])
    expect(readFileSync(join(fs, 'roms', 'themes', 'es-theme-two', 'theme.xml'), 'utf8')).toBe('<theme/>\n')
  })

  it('giving back the menu\'s own theme removes the choice', async () => {
    await setHelper('ready')
    await look()
    await run('useTheme', { id: themeId('es-theme-two') })
    expect(await run('useMenuTheme')).toEqual({ status: 'done' })
    await look()
    expect(themesScan.chosen).toBeNull()
  })

  it('a theme with no readable theme.xml is refused', async () => {
    await setHelper('ready')
    await look()
    rmSync(join(fs, 'roms', 'themes', 'es-theme-three', 'theme.xml'))
    expect(await run('useTheme', { id: themeId('es-theme-three') })).toEqual({
      status: 'refused',
      reason: 'es-theme-three has no theme.xml that the handheld can read, so it can\'t be used.'
    })
  })
})
