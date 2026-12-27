import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { analyseTheme, scanThemes, themesConf, THEME_LIMITS } from '../src/core/themes'

// The themes below are made up for these tests, following how EmulationStation reads a theme: <theme> with <view>
// elements, <image> children with <path>, <pos> and <size>, <include>, and <variables>. No real theme is copied in.

const IMAGES = new Set(['art/bg.png', 'art/extra.jpg', 'art/gl.png', 'art/other.png'])

function xmlOf(body: string): string {
  return `<?xml version="1.0"?>\n<theme>\n${body}\n</theme>\n`
}

function scan(files: Record<string, string>, images = IMAGES) {
  return analyseTheme('imitation', new Map(Object.entries(files)), images)
}

describe('analyseTheme', () => {
  it('finds a background named "background" that is full size at 0 0 as sure: high', () => {
    const r = scan({
      'theme.xml': xmlOf(`<view name="system">
        <image name="background"><path>./art/bg.png</path><pos>0 0</pos><size>1 1</size></image>
      </view>`)
    })
    expect(r.places).toEqual([{ path: 'art/bg.png', sure: 'high' }])
  })

  it('counts a full-size picture at 0 0 in the gamelist view as likely (medium)', () => {
    const r = scan({
      'theme.xml': xmlOf(`<view name="gamelist"><image><path>./art/gl.png</path><pos>0 0</pos><size>1 1</size></image></view>`)
    })
    expect(r.places).toEqual([{ path: 'art/gl.png', sure: 'medium' }])
  })

  it('ignores views other than system and gamelist', () => {
    const r = scan({
      'theme.xml': xmlOf(`<view name="basic"><image name="background"><path>./art/bg.png</path><pos>0 0</pos><size>1 1</size></image></view>`)
    })
    expect(r.places).toEqual([])
    expect(r.notes.join(' ')).toContain('No background')
  })

  it('ignores a picture that is neither named background nor full size', () => {
    const r = scan({
      'theme.xml': xmlOf(`<view name="system"><image name="logo"><path>./art/other.png</path><pos>0.1 0.1</pos><size>0.5 0.5</size></image></view>`)
    })
    expect(r.places).toEqual([])
  })

  it('follows includes and reads variables; a variable-built path is never sure', () => {
    const r = scan({
      'theme.xml': xmlOf(`<include>./inc/views.xml</include><variables><picture>/art/extra.jpg</picture></variables>`),
      'inc/views.xml': xmlOf(`<view name="system">
        <image name="background"><path>\${picture}</path><pos>0 0</pos><size>1 1</size></image>
        <image name="background"><path>\${themePath}/art/bg.png</path><pos>0 0</pos><size>1 1</size></image>
      </view>`)
    }, new Set(['art/extra.jpg', 'art/bg.png']))
    expect(r.places).toEqual([
      { path: 'art/bg.png', sure: 'medium' },
      { path: 'art/extra.jpg', sure: 'medium' }
    ])
  })

  it('skips a variable that is not defined, and says so', () => {
    const r = scan({
      'theme.xml': xmlOf(`<view name="system"><image name="background"><path>\${nope}/bg.png</path><pos>0 0</pos><size>1 1</size></image></view>`)
    })
    expect(r.places).toEqual([])
    expect(r.notes.join(' ')).toContain('skipped')
  })

  it('skips random and missing files, and paths that leave the theme', () => {
    const r = scan({
      'theme.xml': xmlOf(`<view name="system">
        <image name="background"><path>{random}</path><pos>0 0</pos><size>1 1</size></image>
        <image name="background"><path>./art/missing.png</path><pos>0 0</pos><size>1 1</size></image>
        <image name="background"><path>../../../etc/passwd.png</path><pos>0 0</pos><size>1 1</size></image>
        <image name="background"><path>/etc/shadow.png</path><pos>0 0</pos><size>1 1</size></image>
      </view>`)
    })
    expect(r.places).toEqual([])
  })

  it('refuses a file with a document type or entity declaration', () => {
    const r = scan({
      'theme.xml': `<!DOCTYPE theme [<!ENTITY x "y">]>\n<theme><view name="system"><image name="background"><path>./art/bg.png</path><pos>0 0</pos><size>1 1</size></image></view></theme>`
    })
    expect(r.places).toEqual([])
    expect(r.notes.join(' ')).toContain('Not read')
  })

  it('reads a one-line theme file the same way', () => {
    const r = scan({
      'theme.xml': `<theme><view name="system"><image name="background"><path>./art/bg.png</path><pos>0 0</pos><size>1 1</size></image></view></theme>`
    })
    expect(r.places).toEqual([{ path: 'art/bg.png', sure: 'high' }])
  })
})

describe('themesConf', () => {
  it('writes one place line per picture, and leaves out names with a tab', () => {
    const text = themesConf([
      { theme: 'es-a', places: [{ path: 'art/bg.png', sure: 'high' }], notes: [] },
      { theme: 'bad\tname', places: [{ path: 'x.png', sure: 'high' }], notes: [] }
    ])
    expect(text).toContain('format\t1\n')
    expect(text).toContain('place\tes-a\thigh\tart/bg.png\n')
    expect(text).not.toContain('bad')
  })
})

describe('scanThemes on the card', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'studio-themes-'))
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  async function theme(name: string, files: Record<string, string | Buffer>): Promise<void> {
    for (const [rel, content] of Object.entries(files)) {
      const abs = join(root, name, ...rel.split('/'))
      await mkdir(join(abs, '..'), { recursive: true })
      await writeFile(abs, content)
    }
  }

  it('finds the backgrounds of a theme folder, with the picture bytes not read', async () => {
    await theme('es-good', {
      'theme.xml': xmlOf(`<view name="system"><image name="background"><path>./art/bg.png</path><pos>0 0</pos><size>1 1</size></image></view>`),
      'art/bg.png': Buffer.from([0x89, 0x50, 0x4e, 0x47])
    })
    const scans = await scanThemes(root)
    expect(scans).toHaveLength(1)
    expect(scans[0]!.places).toEqual([{ path: 'art/bg.png', sure: 'high' }])
  })

  it('skips links, and a file that is too big', async () => {
    await theme('es-big', {
      'theme.xml': 'x'.repeat(THEME_LIMITS.maxXmlBytes + 10),
      'art/bg.png': 'p'
    })
    await theme('es-linked', { 'art/bg.png': 'p' })
    await symlink(join(root, 'es-linked', 'art', 'bg.png'), join(root, 'es-linked', 'art', 'link.png')).catch(() => {})
    const scans = await scanThemes(root)
    const big = scans.find((s) => s.theme === 'es-big')!
    expect(big.places).toEqual([])
    expect(big.notes.join(' ')).toContain('Not read')
  })

  it('returns nothing for a missing folder', async () => {
    expect(await scanThemes(join(root, 'nope'))).toEqual([])
  })
})
