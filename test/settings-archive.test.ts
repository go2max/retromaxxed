import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  DAMAGE_TEXT,
  LISTING_TEXT,
  MAX_ENTRIES,
  MAX_NAME_BYTES,
  MAX_UNPACKED_BYTES,
  cleanName,
  groupEntries,
  isDamage,
  oldReasons,
  readSettingsArchive,
  type ArchiveEntry
} from '../src/core/settings-archive'
import { makeTarGz, manyEntries, tarBytes } from './tar-fixtures'

/** Every test archive is written here. Names are plain ASCII, so Windows can make them too. */
let dir: string
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'studio-settings-archive-'))
})
afterAll(async () => {
  await rm(dir, { recursive: true, force: true })
})

async function fileWith(name: string, bytes: Buffer): Promise<string> {
  const path = join(dir, name)
  await writeFile(path, bytes)
  return path
}

const RETROARCH = Buffer.from('video_fullscreen = "true"\n')
const SECRET = 'sentinel-7f3a-body-text'

function goodArchive(): Buffer {
  return makeTarGz([
    { name: '.config/retroarch/', type: '5' },
    { name: '.config/retroarch/retroarch.cfg', data: RETROARCH },
    { name: '.config/retroarch/config/Mupen64Plus/Mupen64Plus.cfg', data: Buffer.from('aspect = "4:3"\n') },
    { name: '.emulationstation/es_settings.cfg', data: Buffer.from('<config />') },
    { name: '.config/ppsspp/PSP/SYSTEM/ppsspp.ini', data: Buffer.from('[General]\n') },
    { name: 'etc/wpa_supplicant/wpa_supplicant.conf', data: Buffer.from(SECRET) },
    { name: 'notes.txt', data: Buffer.alloc(0) }
  ])
}

/** Changes one byte of the un-gzipped tar, then gzips it again. */
function tampered(bytes: Buffer, at: number, value: number): Buffer {
  const copy = Buffer.from(bytes)
  copy[at] = value
  return gzipSync(copy)
}

/** Writes a header with a field changed and a valid checksum, so only that field is wrong. */
function withValidChecksum(tar: Buffer, offset: number, text: string): Buffer {
  const copy = Buffer.from(tar)
  copy.fill(0, offset, offset + 12)
  copy.write(text, offset, 'latin1')
  copy.fill(0x20, 148, 156)
  let sum = 0
  for (let i = 0; i < 512; i++) sum += copy[i]!
  copy.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'latin1')
  return gzipSync(copy)
}

describe('readSettingsArchive: archives that are fine', () => {
  it('lists names and sizes, and never returns the contents', async () => {
    const path = await fileWith('good.tar.gz', goodArchive())
    const result = await readSettingsArchive(path)
    expect(result.status).toBe('ok')
    if (result.status !== 'ok') return
    expect(result.entries).toContainEqual({ name: '.config/retroarch/retroarch.cfg', size: RETROARCH.length, kind: 'file' })
    expect(result.entries).toContainEqual({ name: '.config/retroarch', size: 0, kind: 'folder' })
    expect(JSON.stringify(result)).not.toContain(SECRET)
    expect(JSON.stringify(result)).not.toContain('video_fullscreen')
  })

  it('accepts an entry of zero bytes', async () => {
    const path = await fileWith('empty-entry.tar.gz', makeTarGz([{ name: 'empty.cfg', data: Buffer.alloc(0) }]))
    const result = await readSettingsArchive(path)
    expect(result).toEqual({ status: 'ok', entries: [{ name: 'empty.cfg', size: 0, kind: 'file' }], unpackedBytes: 1024 + 512 })
  })

  it('accepts an archive that ends on a block boundary with no end marker', async () => {
    const tar = tarBytes([{ name: 'a.cfg', data: Buffer.from('a') }])
    const path = await fileWith('no-end.tar.gz', gzipSync(tar.subarray(0, tar.length - 1024)))
    expect((await readSettingsArchive(path)).status).toBe('ok')
  })

  it('reads a GNU long name of about 3,000 characters in full', async () => {
    const name = `${'d/'.repeat(1500)}x.cfg`
    const path = await fileWith('long-ok.tar.gz', makeTarGz([{ name, data: Buffer.from('x') }]))
    const result = await readSettingsArchive(path)
    expect(result.status === 'ok' && result.entries[0]?.name).toBe(name)
  })

  it('reads a pax path for a name that the header cannot hold', async () => {
    const full = `.config/retroarch/${'long-folder/'.repeat(12)}setting.cfg`
    const path = await fileWith('pax.tar.gz', makeTarGz([{ name: 'short.cfg', paxPath: full, data: Buffer.from('x') }]))
    const result = await readSettingsArchive(path)
    expect(result.status === 'ok' && result.entries.map((e) => e.name)).toEqual([full])
  })
})

describe('readSettingsArchive: damaged or cut-off archives', () => {
  it('reports an empty file as cut off', async () => {
    const path = await fileWith('zero-bytes.tar.gz', Buffer.alloc(0))
    expect(await readSettingsArchive(path)).toEqual({ status: 'damaged', reason: 'cut-off' })
  })

  it('reports an archive cut off in the middle as cut off', async () => {
    const whole = goodArchive()
    const path = await fileWith('cut.tar.gz', whole.subarray(0, Math.floor(whole.length / 2)))
    expect(await readSettingsArchive(path)).toEqual({ status: 'damaged', reason: 'cut-off' })
  })

  it('reports a tar cut off inside a file as cut off, even when the gzip is whole', async () => {
    const tar = tarBytes([{ name: 'big.cfg', data: Buffer.alloc(4000, 65) }])
    const path = await fileWith('tar-cut.tar.gz', gzipSync(tar.subarray(0, 2000)))
    expect(await readSettingsArchive(path)).toEqual({ status: 'damaged', reason: 'cut-off' })
  })

  it('reports a wrong tar header checksum as a checksum failure', async () => {
    const tar = tarBytes([{ name: 'a.cfg', data: Buffer.from('a') }])
    const path = await fileWith('bad-sum.tar.gz', tampered(tar, 1, 0x58))
    expect(await readSettingsArchive(path)).toEqual({ status: 'damaged', reason: 'checksum' })
  })

  it('reports a wrong gzip checksum as corrupt', async () => {
    const gz = goodArchive()
    gz[gz.length - 8] = gz[gz.length - 8]! ^ 0xff
    const path = await fileWith('bad-crc.tar.gz', gz)
    expect(await readSettingsArchive(path)).toEqual({ status: 'damaged', reason: 'corrupt' })
  })

  it('reports a file that is not gzip', async () => {
    const path = await fileWith('plain.tar.gz', Buffer.from('this is a text file, not an archive\n'))
    expect(await readSettingsArchive(path)).toEqual({ status: 'damaged', reason: 'not-gzip' })
  })

  it('reports a size field that is not a number, when the checksum is right', async () => {
    const tar = tarBytes([{ name: 'a.cfg', data: Buffer.from('a') }])
    const path = await fileWith('bad-size.tar.gz', withValidChecksum(tar, 124, 'zz'))
    expect(await readSettingsArchive(path)).toEqual({ status: 'damaged', reason: 'bad-header' })
  })

  it('lists a size over the unpacked limit as unlisted (copied), without reading it', async () => {
    const tar = tarBytes([{ name: 'huge.cfg', sizeField: MAX_UNPACKED_BYTES + 1024 }])
    const path = await fileWith('huge.tar.gz', gzipSync(tar))
    expect(await readSettingsArchive(path)).toEqual({ status: 'unlisted', reason: 'too-big' })
  })

  it('stops when cancelled, and reports progress while it reads', async () => {
    const path = await fileWith('progress.tar.gz', goodArchive())
    const seen: number[] = []
    const ok = await readSettingsArchive(path, { onProgress: (done) => seen.push(done) })
    expect(ok.status).toBe('ok')
    expect(seen.length).toBeGreaterThan(0)
    expect(seen[seen.length - 1]).toBe((await stat(path)).size)
    const controller = new AbortController()
    controller.abort()
    expect(await readSettingsArchive(path, { signal: controller.signal })).toEqual({ status: 'stopped' })
  })

  it('keeps damage and listing problems apart', () => {
    expect(isDamage('checksum')).toBe(true)
    expect(isDamage('cut-off')).toBe(true)
    expect(isDamage('unsafe-name')).toBe(false)
    expect(isDamage('too-many-entries')).toBe(false)
    expect(isDamage('unreadable')).toBe(false)
  })
})

describe('readSettingsArchive: limits and names', () => {
  it('lets through an archive of exactly the entry limit', async () => {
    const path = await fileWith('limit-ok.tar.gz', makeTarGz(manyEntries(MAX_ENTRIES)))
    const result = await readSettingsArchive(path)
    expect(result.status === 'ok' && result.entries.length).toBe(MAX_ENTRIES)
  }, 120_000)

  it('does not list an archive with one entry more than the limit, but reports it as unlisted', async () => {
    const path = await fileWith('many.tar.gz', makeTarGz(manyEntries(MAX_ENTRIES + 1)))
    expect(await readSettingsArchive(path)).toEqual({ status: 'unlisted', reason: 'too-many-entries' })
  }, 120_000)

  it('does not list a name longer than the limit, but reports it as unlisted', async () => {
    const path = await fileWith('very-long.tar.gz', makeTarGz([{ name: `${'a'.repeat(5000)}.cfg`, data: Buffer.from('x') }]))
    expect(await readSettingsArchive(path)).toEqual({ status: 'unlisted', reason: 'name-too-long' })
  })

  it('lists names with a backslash or a leading slash, as Linux allows them', async () => {
    const path = await fileWith('odd-names.tar.gz', makeTarGz([
      { name: 'back\\slash.cfg', data: Buffer.from('x') },
      { name: '/etc/absolute.cfg', data: Buffer.from('x') }
    ]))
    const result = await readSettingsArchive(path)
    expect(result.status === 'ok' && result.entries.map((e) => e.name)).toEqual(['back\\slash.cfg', 'etc/absolute.cfg'])
  })

  it.each([
    ['../../etc/shadow-like.cfg'],
    ['retroarch/../../outside.cfg']
  ])('does not list a name with ".." in it: %s', async (name) => {
    const path = await fileWith('unsafe.tar.gz', makeTarGz([{ name, data: Buffer.from('x') }]))
    expect(await readSettingsArchive(path)).toEqual({ status: 'unlisted', reason: 'unsafe-name' })
  })

  it('does not list a pax path with "../", but reports it as unlisted', async () => {
    const path = await fileWith('pax-unsafe.tar.gz', makeTarGz([{ name: 'x.cfg', paxPath: '../x.cfg', data: Buffer.from('x') }]))
    expect(await readSettingsArchive(path)).toEqual({ status: 'unlisted', reason: 'unsafe-name' })
  })

  it('cleans "./" from names and skips the bare "./" root entry', () => {
    expect(cleanName('./')).toBeNull()
    expect(cleanName('./.config/x.cfg')).toBe('.config/x.cfg')
    expect(cleanName('a//b')).toBe('a/b')
    expect(() => cleanName('x'.repeat(MAX_NAME_BYTES + 1))).toThrow()
  })

  it('gives every damage and listing reason a plain sentence', () => {
    for (const text of [...Object.values(DAMAGE_TEXT), ...Object.values(LISTING_TEXT)]) {
      expect(text.length).toBeGreaterThan(10)
      expect(text).not.toMatch(/\/home|\/etc/)
    }
  })
})

describe('groupEntries and the date rules', () => {
  const entries: ArchiveEntry[] = [
    { name: '.config/retroarch/retroarch.cfg', size: 10, kind: 'file' },
    { name: '.config/retroarch/config/x.cfg', size: 5, kind: 'file' },
    { name: '.emulationstation/es_settings.cfg', size: 7, kind: 'file' },
    { name: '.config/ppsspp/ppsspp.ini', size: 3, kind: 'file' },
    { name: 'etc/wpa_supplicant/wpa_supplicant.conf', size: 4, kind: 'file' },
    { name: 'misc/readme', size: 2, kind: 'file' },
    { name: '.config/retroarch/', size: 0, kind: 'folder' },
    { name: 'bad\u0001name.cfg', size: 1, kind: 'file' }
  ]

  it('counts files and bytes in each group, and leaves folders out', () => {
    const groups = Object.fromEntries(groupEntries(entries).map((g) => [g.id, g]))
    expect(groups.retroarch).toMatchObject({ files: 2, bytes: 15 })
    expect(groups.menu).toMatchObject({ files: 1, bytes: 7 })
    expect(groups.emulators).toMatchObject({ files: 1, bytes: 3 })
    expect(groups.wifi).toMatchObject({ files: 1, bytes: 4 })
    expect(groups.other).toMatchObject({ files: 2, bytes: 3 })
  })

  it('replaces control characters in shown names', () => {
    const other = groupEntries(entries).find((g) => g.id === 'other')!
    expect(other.names.map((n) => n.name)).toContain('bad?name.cfg')
  })

  it('says a backup is old when it is more than 30 days old', () => {
    const now = Date.UTC(2026, 11, 28)
    const day = 24 * 60 * 60 * 1000
    expect(oldReasons(now - 31 * day, null, now)).toEqual(['older-than-30-days'])
    expect(oldReasons(now - 30 * day, null, now)).toEqual([])
  })

  it('says a backup is old when it is older than the newest save', () => {
    const now = Date.UTC(2026, 11, 28)
    const day = 24 * 60 * 60 * 1000
    expect(oldReasons(now - day, now - day / 2, now)).toEqual(['older-than-newest-save'])
    expect(oldReasons(now - day, now - 2 * day, now)).toEqual([])
    expect(oldReasons(now - 40 * day, now - 39 * day, now)).toEqual(['older-than-30-days', 'older-than-newest-save'])
  })
})
