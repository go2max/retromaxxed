import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { EFFECT_FILE, formatSettings, parseEffectList, parseFull, readHandheld, saveSettings } from '../src/core/handheld'
import { catalogueProblems, EFFECT_SETTINGS, isEffectName, type SettingsCatalogue } from '../src/core/handheld-catalogue'
import catalogueJson from '../data/handheld-settings.json'
import type { Drive } from '../src/core/types'
import type { HandheldSettings } from '../src/core/handheld-types'

// The desktop side of the screen effect: the names the handheld lists, the choices saved on the card, and the check that a
// choice is one the handheld listed. Uses a fake games partition only; nothing is run on a handheld.

const SETTINGS: HandheldSettings = { startupVolume: null, timeZone: null, backgrounds: 'off', screensaver: false, recordGames: false, saveCopies: false, setClock: false }
const LIST = [
  'format=1',
  'folders=2',
  'effect=scanline.glslp|1|64 32',
  'effect=only32.slangp|2|32',
  'effect=crt/crt-geom.glslp|6|64',
  'effect=lcd/grid.glslp|?|64 32',
  'skipped=1',
  ''
].join('\n')

let root: string
let games: string

function drive(): Drive {
  return {
    id: 'test-card',
    name: 'Test card',
    size: 16_000_000_000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'exFAT', size: 16_000_000_000, mountPath: games }]
  }
}

async function listCard(): Promise<string[]> {
  const out: string[] = []
  const walk = async (dir: string, rel: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const next = rel ? `${rel}/${entry.name}` : entry.name
      out.push(next)
      if (entry.isDirectory()) await walk(join(dir, entry.name), next)
    }
  }
  await walk(games, '')
  return out.sort()
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-effects-'))
  games = join(root, 'EASYROMS')
  await mkdir(join(games, 'rk3326-studio'), { recursive: true })
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('screen effect names', () => {
  it('accepts plain preset paths of up to three parts', () => {
    for (const name of ['scanline.glslp', 'crt/crt-geom.glslp', 'Scan Lines 2x.glslp', 'a/b/c.slangp']) expect(isEffectName(name)).toBe(true)
  })

  it('refuses paths, odd characters, hidden or empty parts, other extensions and long names', () => {
    const refused = [
      '../x.glslp',
      '/abs/x.glslp',
      'a//b.glslp',
      'a/',
      'a/b/c/d.glslp',
      '.hidden.glslp',
      'a/.y.glslp',
      'CRT (v2).glslp',
      'x.glslp;rm',
      'a\nb.glslp',
      'x.txt',
      `${'a'.repeat(121)}.glslp`,
      42,
      null
    ]
    for (const name of refused) expect(isEffectName(name)).toBe(false)
  })
})

describe('the list the handheld writes', () => {
  it('reads the names, pass counts and folders, lightest first as written', () => {
    const list = parseEffectList(LIST)
    expect(list).toEqual({
      folders: 2,
      skipped: 1,
      options: [
        { name: 'scanline.glslp', passes: 1, builds: ['64', '32'] },
        { name: 'only32.slangp', passes: 2, builds: ['32'] },
        { name: 'crt/crt-geom.glslp', passes: 6, builds: ['64'] },
        { name: 'lcd/grid.glslp', passes: null, builds: ['64', '32'] }
      ]
    })
  })

  it('is not used unless it carries the format line', () => {
    expect(parseEffectList('effect=scanline.glslp|1|64\n')).toBeNull()
  })

  it('drops any line whose name the app cannot use, and counts it', () => {
    const list = parseEffectList('format=1\nfolders=1\neffect=../../etc/x.glslp|1|64\neffect=ok.glslp|1|64\neffect=ok2.glslp|1|nope\n')
    expect(list?.options.map((o) => o.name)).toEqual(['ok.glslp'])
    expect(list?.skipped).toBe(2)
  })

  it('reads a list with no folders as "not found"', () => {
    expect(parseEffectList('format=1\nfolders=0\nskipped=0\n')).toEqual({ folders: 0, skipped: 0, options: [] })
  })
})

describe('the choices in the settings file', () => {
  it('reads effect lines for the four consoles, and keeps any other effect line as it is', () => {
    const parsed = parseFull('format=1\neffect.shader_snes=crt/crt-geom.glslp\neffect.shader_nes=../x.glslp\neffect.shader_xx=a.glslp\n')
    expect(parsed.choices).toEqual({ shader_snes: 'crt/crt-geom.glslp' })
    expect(parsed.kept).toEqual(['effect.shader_nes=../x.glslp', 'effect.shader_xx=a.glslp'])
  })

  it('writes a choice back as an effect line, and round-trips', () => {
    const text = formatSettings(SETTINGS, false, { shader_gb: 'scanline.glslp', shader_md: 'bad name.txt' })
    expect(text).toContain('effect.shader_gb=scanline.glslp\n')
    expect(text).not.toContain('shader_md')
    expect(parseFull(text).choices).toEqual({ shader_gb: 'scanline.glslp' })
  })
})

describe('the catalogue entry', () => {
  it('lists the four consoles with values that come from the handheld, so the list is empty and still valid', () => {
    expect(EFFECT_SETTINGS.map((e) => e.id)).toEqual(['shader_nes', 'shader_snes', 'shader_gb', 'shader_md'])
    for (const entry of EFFECT_SETTINGS) expect(entry.values).toEqual([])
    expect(catalogueProblems(catalogueJson as SettingsCatalogue)).toEqual([])
  })

  it('a card-valued entry that lists values is refused', () => {
    const broken = structuredClone(catalogueJson) as SettingsCatalogue
    broken.effect![0]!.values = [{ value: 'on', label: 'On' }]
    expect(catalogueProblems(broken).join(' ')).toMatch(/values come from the handheld/)
  })
})

describe('saving an effect choice', () => {
  it('is refused, and nothing is written, while the handheld has not listed any effects', async () => {
    const before = await listCard()
    const first = await readHandheld(drive(), { refreshThemes: false })
    expect(first.effects).toBeNull()
    expect(await saveSettings(drive(), SETTINGS, first.version, { shader_snes: 'scanline.glslp' })).toEqual({ status: 'failed', reason: 'effect-not-listed' })
    expect(await listCard()).toEqual(before)
  })

  it('is saved when the handheld listed the name, and the listed names come back on the next read', async () => {
    await writeFile(join(games, 'rk3326-studio', EFFECT_FILE), LIST)
    const first = await readHandheld(drive(), { refreshThemes: false })
    expect(first.effects?.options.length).toBe(4)
    expect(await saveSettings(drive(), SETTINGS, first.version, { shader_snes: 'crt/crt-geom.glslp' })).toEqual({ status: 'done' })
    const second = await readHandheld(drive(), { refreshThemes: false })
    expect(second.choices).toEqual({ shader_snes: 'crt/crt-geom.glslp' })
  })

  it('is refused for a name the handheld did not list, and for a name with a path', async () => {
    await writeFile(join(games, 'rk3326-studio', EFFECT_FILE), LIST)
    const first = await readHandheld(drive(), { refreshThemes: false })
    expect(await saveSettings(drive(), SETTINGS, first.version, { shader_snes: 'gone.glslp' })).toEqual({ status: 'failed', reason: 'effect-not-listed' })
    expect(await saveSettings(drive(), SETTINGS, first.version, { shader_snes: '../etc/x.glslp' })).toEqual({ status: 'failed', reason: 'invalid' })
  })

  it('reading the card changes nothing on it', async () => {
    await writeFile(join(games, 'rk3326-studio', EFFECT_FILE), LIST)
    const before = await listCard()
    const text = await readFile(join(games, 'rk3326-studio', EFFECT_FILE), 'utf8')
    await readHandheld(drive(), { refreshThemes: false })
    expect(await listCard()).toEqual(before)
    expect(await readFile(join(games, 'rk3326-studio', EFFECT_FILE), 'utf8')).toBe(text)
  })
})
