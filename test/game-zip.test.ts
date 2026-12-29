import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateRawSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readInnerHeaders, type InnerGame } from '../src/core/game-inner'
import { inspectZip, isGameEntry, ZIP_READ_LIMIT } from '../src/core/game-zip'

/*
 * Real zip files written by the test (stored and deflated entries, with the password bit where a test needs it).
 * The headers inside are the ones the rom-header tests build, so each zip's game is read the same way.
 */

let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-zip-'))
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})
function crc32(bytes: Buffer): number {
  let c = 0xffffffff
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

interface Entry {
  name: string
  data: Buffer
  deflate?: boolean
  encrypted?: boolean
}

/** A zip file: local headers, data, central directory, end record. Names and sizes are as given. */
function makeZip(entries: Entry[]): Buffer {
  const parts: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8')
    // An encrypted entry starts with a 12-byte encryption header, so its packed size is that much larger.
    const packed = e.encrypted ? Buffer.concat([Buffer.alloc(12, 7), e.data]) : e.deflate ? deflateRawSync(e.data) : e.data
    const method = e.deflate ? 8 : 0
    const flags = (e.encrypted ? 1 : 0) | 0x800
    const crc = crc32(e.data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(flags, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(packed.length, 18)
    local.writeUInt32LE(e.data.length, 22)
    local.writeUInt16LE(name.length, 26)
    parts.push(local, name, packed)
    const dir = Buffer.alloc(46)
    dir.writeUInt32LE(0x02014b50, 0)
    dir.writeUInt16LE(20, 4)
    dir.writeUInt16LE(20, 6)
    dir.writeUInt16LE(flags, 8)
    dir.writeUInt16LE(method, 10)
    dir.writeUInt32LE(crc, 16)
    dir.writeUInt32LE(packed.length, 20)
    dir.writeUInt32LE(e.data.length, 24)
    dir.writeUInt16LE(name.length, 28)
    dir.writeUInt32LE(offset, 42)
    central.push(dir, name)
    offset += local.length + name.length + packed.length
  }
  const dirBytes = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(dirBytes.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...parts, dirBytes, end])
}

function gbRom(title: string): Buffer {
  const LOGO = Buffer.from('CEED6666CC0D000B03730083000C000D0008111F8889000EDCCC6EE6DDDDD999BBBB67636E0EECCCDDDC999FBBB9333E', 'hex')
  const b = Buffer.alloc(0x8000)
  LOGO.copy(b, 0x104)
  b.write(title, 0x134, 'latin1')
  let x = 0
  for (let i = 0x134; i <= 0x14c; i++) x = (x - b[i]! - 1) & 0xff
  b[0x14d] = x
  b[0x14a] = 0
  return b
}

function hiromRom(title: string): Buffer {
  const b = Buffer.alloc(0x10000, 0x20)
  const h = Buffer.alloc(0x20, 0x20)
  h.write(title, 0, 'latin1')
  h[0x15] = 0x21
  const checksum = 0x1234
  h.writeUInt16LE(0xffff - checksum, 0x1c)
  h.writeUInt16LE(checksum, 0x1e)
  h.copy(b, 0xffc0)
  return b
}

async function zipPath(name: string, bytes: Buffer): Promise<string> {
  const path = join(root, name)
  await writeFile(path, bytes)
  return path
}

const signal = () => new AbortController().signal

describe('reading the one game inside a zip', () => {
  it('reads a Game Boy title from a zip with a text file beside the game', async () => {
    const path = await zipPath('gb.zip', makeZip([{ name: 'readme.txt', data: Buffer.from('hello') }, { name: 'TEST.gb', data: gbRom('ZIPTITLE') }]))
    expect(await inspectZip(path, 'gb', signal())).toMatchObject({ state: 'read', header: { title: 'ZIPTITLE' } })
  })

  it('reads a deflated entry the same way as a stored one', async () => {
    const path = await zipPath('gbz.zip', makeZip([{ name: 'A.gb', data: gbRom('DEFLATED'), deflate: true }]))
    expect(await inspectZip(path, 'gb', signal())).toMatchObject({ state: 'read', header: { title: 'DEFLATED' } })
  })

  it('reads a SNES HiROM title that sits 64 KB into the game, within the read limit', async () => {
    const path = await zipPath('hirom.zip', makeZip([{ name: 'big.sfc', data: hiromRom('HI ROM ZIP') }]))
    expect(ZIP_READ_LIMIT).toBeGreaterThan(0x10000 + 0x20)
    expect(await inspectZip(path, 'snes', signal())).toMatchObject({ state: 'read', header: { title: 'HI ROM ZIP' } })
  })

  it('a zip with two games is "two-games", not a guess', async () => {
    const path = await zipPath('two.zip', makeZip([{ name: 'A.gb', data: gbRom('ONE') }, { name: 'B.gb', data: gbRom('TWO') }]))
    expect(await inspectZip(path, 'gb', signal())).toEqual({ state: 'skipped', why: 'two-games' })
  })

  it('a zip with no game file is "no-game"', async () => {
    const path = await zipPath('txt.zip', makeZip([{ name: 'notes.txt', data: Buffer.from('x') }]))
    expect(await inspectZip(path, 'gb', signal())).toEqual({ state: 'skipped', why: 'no-game' })
  })

  it('a password-protected game is "password" and its data is not read', async () => {
    const path = await zipPath('secret.zip', makeZip([{ name: 'A.gb', data: gbRom('SECRET'), encrypted: true }]))
    expect(await inspectZip(path, 'gb', signal())).toEqual({ state: 'skipped', why: 'password' })
  })

  it('a damaged zip is "bad", never a title', async () => {
    const path = await zipPath('bad.zip', Buffer.from('this is not a zip file at all'))
    expect(await inspectZip(path, 'gb', signal())).toEqual({ state: 'bad' })
  })

  it('a game whose header fails its own check is "bad" inside the zip too', async () => {
    const rom = gbRom('BROKEN')
    rom[0x104] = 0
    const path = await zipPath('broken.zip', makeZip([{ name: 'A.gb', data: rom }]))
    expect(await inspectZip(path, 'gb', signal())).toEqual({ state: 'bad' })
  })

  it('a folder without headers is "folder" and the zip is not opened', async () => {
    const path = await zipPath('x.zip', makeZip([{ name: 'A.gb', data: gbRom('X') }]))
    expect(await inspectZip(path, 'unknownfolder', signal())).toEqual({ state: 'skipped', why: 'folder' })
  })

  it('a game ending in a folder name or a macOS extra does not count as the game', () => {
    expect(isGameEntry('dir.gb/', ['.gb'])).toBe(false)
    expect(isGameEntry('__MACOSX/._A.gb', ['.gb'])).toBe(false)
    expect(isGameEntry('A.gb', ['.gb'])).toBe(true)
    expect(isGameEntry('A.GB', ['.gb'])).toBe(true)
  })
})

describe('the walk over zips and 7z files', () => {
  it('a 7z file is counted as "seven-zip", not as an error', async () => {
    const path = await zipPath('game.7z', Buffer.from('7z\xbc\xaf\x27\x1c'))
    const run = await readInnerHeaders([{ id: 'gb/game.7z', consoleFolder: 'gb', bytes: 6, modified: 1, path }], { signal: signal() })
    expect(run!.counts.reasons['seven-zip']).toBe(1)
    expect(run!.counts.unreadable).toBe(0)
  })

  it('a zip in the walk gets its own reasons in the counts', async () => {
    const two = await zipPath('two.zip', makeZip([{ name: 'A.gb', data: gbRom('ONE') }, { name: 'B.gb', data: gbRom('TWO') }]))
    const good = await zipPath('ok.zip', makeZip([{ name: 'A.gb', data: gbRom('OK') }]))
    const games: InnerGame[] = [
      { id: 'gb/two.zip', consoleFolder: 'gb', bytes: 1, modified: 1, path: two },
      { id: 'gb/ok.zip', consoleFolder: 'gb', bytes: 1, modified: 1, path: good }
    ]
    const run = await readInnerHeaders(games, { signal: signal() })
    expect(run!.counts.read).toBe(1)
    expect(run!.counts.reasons['two-games']).toBe(1)
  })

  it('5,000 zip games: a cancel part way stops the walk and gives nothing', async () => {
    const one = await zipPath('many.zip', makeZip([{ name: 'A.gb', data: gbRom('MANY') }]))
    const games: InnerGame[] = Array.from({ length: 5000 }, (_, i) => ({ id: `gb/M${i}.zip`, consoleFolder: 'gb', bytes: 1, modified: 1, path: one }))
    const controller = new AbortController()
    const run = await readInnerHeaders(games, {
      signal: controller.signal,
      progress: (done) => {
        if (done >= 400) controller.abort()
      }
    })
    expect(run).toBeNull()
  }, 120_000)
})
