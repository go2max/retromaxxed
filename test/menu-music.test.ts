import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crc32 } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { applyPlan, applyStreamedFiles, listChanges, planFiles, undoChange, type StreamedFile } from '../src/core/changes'
import { checkMusicAdds, listMusic, musicCardPaths, readTrackForPlay, isMusicName, MAX_ADD_FILES } from '../src/core/menu-music'
import type { Drive } from '../src/core/types'

const ID3 = Buffer.concat([Buffer.from('ID3\x04\x00\x00\x00\x00\x00\x00', 'latin1'), Buffer.alloc(200, 7)])
const OGG = Buffer.concat([Buffer.from('OggS\x00\x02', 'latin1'), Buffer.alloc(200, 9)])
const FRAME = Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x64]), Buffer.alloc(200, 3)])
const WAV = Buffer.concat([Buffer.from('RIFF....WAVEfmt ', 'latin1'), Buffer.alloc(100, 1)])

let root: string
let games: string
let drive: Drive

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-music-'))
  games = join(root, 'EASYROMS')
  await mkdir(join(games, 'bgmusic'), { recursive: true })
  drive = cardWith([{ label: 'EASYROMS', mountPath: games }])
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

function cardWith(parts: { label: string; mountPath: string }[], removable = true): Drive {
  return {
    id: 'test-card',
    name: 'Test card',
    size: 32_000_000_000,
    bus: 'usb',
    removable,
    system: false,
    partitions: parts.map((p) => ({ label: p.label, filesystem: 'exFAT', size: 32_000_000_000, mountPath: p.mountPath }))
  }
}

async function put(rel: string, content: Buffer | string): Promise<void> {
  const abs = join(games, ...rel.split('/'))
  await mkdir(join(abs, '..'), { recursive: true })
  await writeFile(abs, content)
}

/**
 * Every file under the card with its bytes, for "looking changes nothing" and undo checks. The app's own
 * .rk3326-studio folder (History records, which undo keeps on purpose) is left out and checked on its own.
 */
async function snapshot(dir = games, base = ''): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (base === '' && entry.name === '.rk3326-studio') continue
    const rel = base ? `${base}/${entry.name}` : entry.name
    const abs = join(dir, entry.name)
    if (entry.isDirectory()) Object.assign(out, await snapshot(abs, rel))
    else out[rel] = createHash('sha256').update(await readFile(abs)).digest('hex')
  }
  return out
}

function streamed(name: string, data: Buffer): StreamedFile {
  return { path: musicCardPaths([name])[0]!, bytes: data.length, crc32: crc32(data), open: async () => (async function* () { yield data })() }
}

describe('listing the menu music folder', () => {
  it('reports a missing folder as missing, not as empty', async () => {
    await rm(join(games, 'bgmusic'), { recursive: true })
    const list = await listMusic(drive)
    expect(list.state).toBe('no-folder')
    expect(list.tracks).toEqual([])
  })

  it('lists tracks with size and flags files that will not load', async () => {
    await put('bgmusic/theme.mp3', ID3)
    await put('bgmusic/loop.ogg', OGG)
    await put('bgmusic/frame.mp3', FRAME)
    await put('bgmusic/wave.wav', WAV)
    await put('bgmusic/empty.mp3', '')
    await put('bgmusic/fake.mp3', 'this is plain text, not music')
    await mkdir(join(games, 'bgmusic', 'nested'))
    const list = await listMusic(drive)
    expect(list.state).toBe('ok')
    const byName = Object.fromEntries(list.tracks.map((t) => [t.name, t]))
    expect(byName['theme.mp3']).toMatchObject({ status: 'ok', bytes: ID3.length })
    expect(byName['loop.ogg']!.status).toBe('ok')
    expect(byName['frame.mp3']!.status).toBe('ok')
    expect(byName['wave.wav']).toMatchObject({ status: 'not-music-type' })
    expect(byName['wave.wav']!.reason).toContain('.mp3 and .ogg')
    expect(byName['empty.mp3']!.status).toBe('wont-load')
    expect(byName['fake.mp3']!.status).toBe('wont-load')
    expect(byName['fake.mp3']!.reason).toContain("Doesn't look like")
    expect(list.notUsed).toBe(1)
  })

  it('says it could not read a card it is not allowed to read', async () => {
    const list = await listMusic(cardWith([{ label: 'EASYROMS', mountPath: games }], false))
    expect(list.state).toBe('refused')
    expect(list.tracks).toEqual([])
  })

  it('refuses when there is more than one games partition', async () => {
    const other = join(root, 'EEROMS')
    await mkdir(join(other, 'bgmusic'), { recursive: true })
    const list = await listMusic(cardWith([{ label: 'EASYROMS', mountPath: games }, { label: 'EEROMS', mountPath: other }]))
    expect(list.state).toBe('refused')
  })

  it('does not follow a link inside bgmusic', async () => {
    await put('bgmusic/real.mp3', ID3)
    try {
      await symlink(join(games, 'bgmusic', 'real.mp3'), join(games, 'bgmusic', 'link.mp3'))
    } catch {
      return // links need rights some Windows accounts lack; the check is still in the code
    }
    const list = await listMusic(drive)
    expect(list.tracks.map((t) => t.name)).toEqual(['real.mp3'])
    expect(list.notUsed).toBe(1)
  })

  it('lists 2,000 tracks in one go', async () => {
    for (let i = 0; i < 2000; i++) await put(`bgmusic/track-${String(i).padStart(4, '0')}.ogg`, OGG)
    const list = await listMusic(drive)
    expect(list.tracks.length).toBe(2000)
    expect(list.totalBytes).toBe(2000 * OGG.length)
  })

  it('leaves the card unchanged by looking', async () => {
    await put('bgmusic/theme.mp3', ID3)
    await put('bgmusic/bad.ogg', 'junk')
    const before = await snapshot()
    await listMusic(drive)
    await readTrackForPlay(drive, 'theme.mp3')
    expect(await snapshot()).toEqual(before)
  })
})

describe('playing a track', () => {
  it('returns the bytes of a listed track', async () => {
    await put('bgmusic/theme.mp3', ID3)
    const got = await readTrackForPlay(drive, 'theme.mp3')
    expect('bytes' in got && got.bytes.equals(ID3)).toBe(true)
  })

  it('refuses names that step out of the folder', async () => {
    await put('bgmusic/theme.mp3', ID3)
    for (const name of ['../theme.mp3', 'x/../theme.mp3', 'a\\b.mp3', 'c:x.mp3', '']) {
      expect(isMusicName(name)).toBe(false)
      expect('reason' in (await readTrackForPlay(drive, name))).toBe(true)
    }
  })
})

describe('checking files to add', () => {
  const ok = (name: string, data: Buffer) => ({ name, data: new Uint8Array(data) })

  it('accepts a real mp3 and ogg', () => {
    const check = checkMusicAdds([ok('a.mp3', ID3), ok('b.OGG', OGG)], new Set())
    expect(check.accepted.map((f) => f.name)).toEqual(['a.mp3', 'b.OGG'])
    expect(check.skipped).toEqual([])
  })

  it('refuses .wav and .flac with a clear reason', () => {
    const check = checkMusicAdds([ok('a.wav', WAV), ok('b.flac', Buffer.from('fLaC....'))], new Set())
    expect(check.accepted).toEqual([])
    expect(check.skipped[0]!.reason).toContain('a .wav file')
    expect(check.skipped[1]!.reason).toContain('a .flac file')
  })

  it('refuses a file with no type, empty files and fake audio', () => {
    const check = checkMusicAdds([ok('noext', ID3), ok('empty.mp3', Buffer.alloc(0)), ok('fake.mp3', Buffer.from('hello world'))], new Set())
    expect(check.accepted).toEqual([])
    expect(check.skipped.map((s) => s.reason)).toEqual([
      'It is a file with no type. Only .mp3 and .ogg play as menu music, so it was left out.',
      'The file is empty.',
      "Doesn't look like a real .mp3 or .ogg file, so it was left out."
    ])
  })

  it('never overwrites: a name already on the card is refused, in any case', () => {
    const check = checkMusicAdds([ok('Theme.MP3', ID3), ok('new.mp3', ID3), ok('NEW.mp3', ID3)], new Set(['theme.mp3']))
    expect(check.accepted.map((f) => f.name)).toEqual(['new.mp3'])
    expect(check.skipped.length).toBe(2)
    expect(check.skipped[0]!.reason).toContain('already on the card')
  })

  it('refuses names Windows or the card would not take, and too many files', () => {
    const check = checkMusicAdds([ok('a\\b.mp3', ID3), ok('c:d.mp3', ID3), ok('e/f.mp3', ID3)], new Set())
    expect(check.accepted).toEqual([])
    expect(check.skipped.length).toBe(3)
    const many = Array.from({ length: MAX_ADD_FILES + 1 }, (_, i) => ok(`t${i}.mp3`, ID3))
    expect(checkMusicAdds(many, new Set()).refused).toContain(`No more than ${MAX_ADD_FILES}`)
  })
})

describe('adding, removing, and undo', () => {
  it('adds real tracks, then undo gives back the identical card', async () => {
    await put('bgmusic/theme.mp3', ID3)
    const before = await snapshot()
    const outcome = await applyStreamedFiles(drive, [streamed('new.ogg', OGG)], 'Add menu music: new.ogg')
    expect(outcome.status).toBe('done')
    expect((await readFile(join(games, 'bgmusic', 'new.ogg'))).equals(OGG)).toBe(true)
    const change = (await listChanges(drive)).find((c) => c.title === 'Add menu music: new.ogg')
    expect(change).toBeTruthy()
    expect(Object.keys(await snapshot())).not.toEqual(Object.keys(before))
    const undone = await undoChange(drive, change!.id)
    expect(undone.status).toBe('done')
    expect(await snapshot()).toEqual(before)
  })

  it('refuses to add over a track that appeared since the check', async () => {
    await put('bgmusic/new.ogg', 'someone else')
    const outcome = await applyStreamedFiles(drive, [streamed('new.ogg', OGG)], 'Clash')
    expect(outcome.status).toBe('failed')
    expect((await readFile(join(games, 'bgmusic', 'new.ogg'))).toString()).toBe('someone else')
  })

  it('sets a track aside with a preview, and undo puts it back byte for byte', async () => {
    await put('bgmusic/theme.mp3', ID3)
    await put('bgmusic/other.ogg', OGG)
    const before = await snapshot()
    const plan = await planFiles(drive, musicCardPaths(['theme.mp3']), 'Set aside 1 menu track')
    expect(plan.steps.length).toBe(1)
    expect(await snapshot()).toEqual(before)
    const outcome = await applyPlan(drive, plan)
    expect(outcome.status).toBe('done')
    expect((await listMusic(drive)).tracks.map((t) => t.name)).toEqual(['other.ogg'])
    const change = (await listChanges(drive)).find((c) => c.id === plan.id)
    expect(change).toBeTruthy()
    expect((await undoChange(drive, plan.id)).status).toBe('done')
    expect(await snapshot()).toEqual(before)
  })
})
