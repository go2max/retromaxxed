import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { applyEdits, listChanges, undoChange } from '../src/core/changes'
import { analyseSounds, checkWav, listThemeSounds, readSoundForPlay, resolvePath, silentWav, soundKind, MAX_SOUND_BYTES } from '../src/core/theme-sounds'
import type { Drive } from '../src/core/types'

/** A plain 16-bit mono PCM .wav with `frames` samples of a tone. */
function wav(frames = 400, { channels = 1, bits = 16, format = 1, rate = 22050 } = {}): Buffer {
  const bytesPer = (bits / 8) * channels
  const data = Buffer.alloc(frames * bytesPer, 3)
  const head = Buffer.alloc(44)
  head.write('RIFF', 0, 'latin1')
  head.writeUInt32LE(36 + data.length, 4)
  head.write('WAVE', 8, 'latin1')
  head.write('fmt ', 12, 'latin1')
  head.writeUInt32LE(16, 16)
  head.writeUInt16LE(format, 20)
  head.writeUInt16LE(channels, 22)
  head.writeUInt32LE(rate, 24)
  head.writeUInt32LE(rate * bytesPer, 28)
  head.writeUInt16LE(bytesPer, 32)
  head.writeUInt16LE(bits, 34)
  head.write('data', 36, 'latin1')
  head.writeUInt32LE(data.length, 40)
  return Buffer.concat([head, data])
}

const THEME_XML = `<?xml version="1.0"?>
<theme>
  <view name="system">
    <sound name="scroll" extra="true"><path>./sounds/scroll.wav</path></sound>
    <sound name="back"><path>./sounds/back.wav</path></sound>
    <sound name="menu open"><path>./sounds/open.ogg</path></sound>
  </view>
  <view name="basic">
    <textlist name="gamelist"><scrollSound>./sounds/scroll.wav</scrollSound></textlist>
  </view>
  <view name="detailed">
    <sound name="launch"><path>\${themePath}/sounds/launch.wav</path></sound>
    <sound name="gone"><path>./sounds/missing.wav</path></sound>
    <sound name="escape"><path>../../other/x.wav</path></sound>
    <sound name="vars"><path>\${hidden}/x.wav</path></sound>
  </view>
</theme>`

describe('soundKind', () => {
  it('sorts names into plain groups', () => {
    expect(soundKind('gamelist scroll sound')).toBe('scroll')
    expect(soundKind('back')).toBe('back')
    expect(soundKind('launch game')).toBe('launch')
    expect(soundKind('menu open')).toBe('open')
    expect(soundKind('weird')).toBe('other')
  })
})

describe('resolvePath', () => {
  it('works from the XML file folder, the theme folder, and refuses escapes', () => {
    expect(resolvePath('basic/view.xml', './s/a.wav')).toEqual({ path: 'basic/s/a.wav', reason: null })
    expect(resolvePath('theme.xml', '/s/a.wav')).toEqual({ path: 's/a.wav', reason: null })
    expect(resolvePath('theme.xml', '${themePath}/s/a.wav')).toEqual({ path: 's/a.wav', reason: null })
    expect(resolvePath('theme.xml', '../x.wav').path).toBeNull()
    expect(resolvePath('theme.xml', '${other}/x.wav').path).toBeNull()
    expect(resolvePath('theme.xml', null).path).toBeNull()
  })
})

describe('analyseSounds', () => {
  it('finds sound elements and scroll sounds, and says what is missing or not usable', () => {
    const xml = new Map([['theme.xml', THEME_XML]])
    const files = new Map<string, number>([
      ['theme.xml', 100],
      ['sounds/scroll.wav', 500],
      ['sounds/back.wav', 400],
      ['sounds/open.ogg', 300],
      ['sounds/launch.wav', 600]
    ])
    const scan = analyseSounds('Demo', xml, files)
    const by = Object.fromEntries(scan.sounds.map((s) => [s.label, s]))
    expect(scan.state).toBe('ok')
    expect(by['scroll']).toMatchObject({ status: 'ok', kind: 'scroll', path: 'sounds/scroll.wav', bytes: 500 })
    expect(by['scroll']!.alsoUsedBy).toEqual(['gamelist scroll sound'])
    expect(by['gamelist scroll sound']).toMatchObject({ status: 'ok', kind: 'scroll' })
    expect(by['back']).toMatchObject({ status: 'ok', kind: 'back' })
    expect(by['menu open']).toMatchObject({ status: 'not-wav', kind: 'open' })
    expect(by['launch']).toMatchObject({ status: 'ok', kind: 'launch', path: 'sounds/launch.wav' })
    expect(by['gone']).toMatchObject({ status: 'missing', reason: "The file isn't on the card." })
    expect(by['escape']).toMatchObject({ status: 'unresolved' })
    expect(by['vars']).toMatchObject({ status: 'unresolved' })
  })

  it('says a theme with no sounds has none, and reports an unreadable XML file', () => {
    expect(analyseSounds('Plain', new Map([['theme.xml', '<theme><view name="system"/></theme>']]), new Map()).notes).toContain(
      'No menu sound is named in this theme.'
    )
    const bad = analyseSounds('Bad', new Map([['theme.xml', '<!DOCTYPE theme [<!ENTITY a "b">]><theme/>']]), new Map())
    expect(bad.state).toBe('unreadable')
    expect(bad.notes.some((n) => n.includes('theme.xml'))).toBe(true)
  })
})

describe('checkWav', () => {
  it('accepts plain 8 and 16 bit mono and stereo sounds, and the silent sound', () => {
    expect(checkWav(wav())).toBeNull()
    expect(checkWav(wav(400, { bits: 8 }))).toBeNull()
    expect(checkWav(wav(400, { channels: 2 }))).toBeNull()
    expect(checkWav(silentWav())).toBeNull()
  })

  it('refuses damaged, compressed, odd-format and large input with a plain reason', () => {
    expect(checkWav(Buffer.from('not a sound file at all, just words'))).toMatch(/doesn't look like a .wav/)
    expect(checkWav(wav().subarray(0, 30))).toMatch(/too short/)
    expect(checkWav(wav(400, { format: 3 }))).toMatch(/uncompressed PCM/)
    expect(checkWav(wav(400, { channels: 6 }))).toMatch(/mono or stereo/)
    expect(checkWav(wav(400, { bits: 24 }))).toMatch(/8-bit or 16-bit/)
    expect(checkWav(wav(400, { rate: 96000 }))).toMatch(/8 kHz and 48 kHz/)
    const noData = Buffer.concat([wav().subarray(0, 36), Buffer.from('junk\0\0\0\0', 'latin1')])
    expect(checkWav(noData)).toMatch(/no sound data/)
    const big = Buffer.alloc(MAX_SOUND_BYTES + 1)
    big.write('RIFF', 0, 'latin1')
    expect(checkWav(big)).toMatch(/too large/)
  })
})

describe('card', () => {
  let root: string
  let games: string
  let drive: Drive

  const sha = async (rel: string) => createHash('sha256').update(await readFile(join(games, rel))).digest('hex')
  const everything = async () => {
    const out: string[] = []
    const walk = async (rel: string) => {
      for (const e of await readdir(join(games, rel), { withFileTypes: true })) {
        const child = rel ? `${rel}/${e.name}` : e.name
        if (e.isDirectory()) await walk(child)
        else out.push(`${child}:${createHash('sha256').update(await readFile(join(games, child))).digest('hex')}`)
      }
    }
    await walk('')
    return out.sort()
  }

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'studio-sounds-'))
    games = join(root, 'EASYROMS')
    const theme = join(games, 'themes', 'Demo')
    await mkdir(join(theme, 'sounds'), { recursive: true })
    await writeFile(join(theme, 'theme.xml'), THEME_XML)
    await writeFile(join(theme, 'sounds', 'scroll.wav'), wav(400))
    await writeFile(join(theme, 'sounds', 'back.wav'), wav(300, { channels: 2 }))
    await writeFile(join(theme, 'sounds', 'open.ogg'), Buffer.from('OggS....'))
    await writeFile(join(theme, 'sounds', 'launch.wav'), wav(200))
    const other = join(games, 'themes', 'Other')
    await mkdir(other, { recursive: true })
    await writeFile(join(other, 'theme.xml'), '<theme><view name="system"/></theme>')
    drive = {
      id: 'test-card',
      name: 'Test card',
      size: 32_000_000_000,
      bus: 'usb',
      removable: true,
      system: false,
      partitions: [{ label: 'EASYROMS', filesystem: 'exFAT', size: 32_000_000_000, mountPath: games }]
    }
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('lists each theme, and looking changes nothing on the card', async () => {
    const before = await everything()
    const listing = await listThemeSounds(drive)
    expect(listing.state).toBe('ok')
    expect(listing.themes.map((t) => t.theme)).toEqual(['Demo', 'Other'])
    expect(listing.themes[1]!.notes).toContain('No menu sound is named in this theme.')
    expect(await everything()).toEqual(before)
  })

  it('plays a sound and refuses one that is not a checked file', async () => {
    const got = await readSoundForPlay(drive, 'Demo', 'sounds/scroll.wav')
    expect('bytes' in got && got.bytes.length).toBe(844)
    expect(await readSoundForPlay(drive, 'Demo', 'sounds/nope.wav')).toHaveProperty('reason')
  })

  it('replaces one sound, keeps the original, and undo gives back identical bytes', async () => {
    const original = await readFile(join(games, 'themes/Demo/sounds/scroll.wav'))
    const expectSha = await sha('themes/Demo/sounds/scroll.wav')
    const next = wav(600, { rate: 11025 })
    const outcome = await applyEdits(drive, {
      label: 'EASYROMS',
      title: 'Replace theme sound: Demo themes/Demo/sounds/scroll.wav',
      edits: [{ path: 'themes/Demo/sounds/scroll.wav', next, expectSha }]
    })
    expect(outcome.status).toBe('done')
    expect(await readFile(join(games, 'themes/Demo/sounds/scroll.wav'))).toEqual(next)
    expect(await readFile(join(games, '.rk3326-studio/originals/themes/Demo/sounds/scroll.wav'))).toEqual(original)

    const changes = await listChanges(drive)
    expect(changes).toHaveLength(1)
    expect(await undoChange(drive, changes[0]!.id)).toEqual({ status: 'done', files: 1 })
    expect(await readFile(join(games, 'themes/Demo/sounds/scroll.wav'))).toEqual(original)
  })

  it('refuses a replacement when the file changed after it was looked at', async () => {
    const outcome = await applyEdits(drive, {
      label: 'EASYROMS',
      title: 'Replace theme sound: Demo x',
      edits: [{ path: 'themes/Demo/sounds/scroll.wav', next: wav(), expectSha: 'a'.repeat(64) }]
    })
    expect(outcome).toEqual({ status: 'failed', reason: 'changed-since-preview' })
  })

  it('does not accept a sound replacement outside a themes folder', async () => {
    const outcome = await applyEdits(drive, {
      label: 'EASYROMS',
      title: 'Replace theme sound: x',
      edits: [{ path: 'gba/game.wav', next: wav(), expectSha: null }]
    })
    expect(outcome).toEqual({ status: 'failed', reason: 'other' })
  })
})
