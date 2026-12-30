import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hashGameFile } from '../src/core/game-file-hash'
import { crc32 } from 'node:zlib'

let dir = ''
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'rk3326-fixes-'))
})
afterAll(() => {
  rmSync(dir, { recursive: true, force: true })
})

function sha1(b: Buffer): string {
  return createHash('sha1').update(b).digest('hex')
}
function crcHex(b: Buffer): string {
  return (crc32(b) >>> 0).toString(16).padStart(8, '0')
}

describe('hashing a game file for the known-fixes list', () => {
  it('hashes the whole file, with no header rule for a plain console', async () => {
    const bytes = Buffer.from('plain game bytes '.repeat(1000), 'latin1')
    const p = join(dir, 'plain.bin')
    writeFileSync(p, bytes)
    const h = await hashGameFile(p, 'gba', bytes.length)
    expect(h.skipped).toBeNull()
    expect(h.full).toEqual({ size: bytes.length, sha1: sha1(bytes), crc32: crcHex(bytes) })
  })

  it('also hashes the file after an iNES header for NES, and leaves the full hash alone', async () => {
    const header = Buffer.concat([Buffer.from('NES\x1a', 'latin1'), Buffer.alloc(12)])
    const body = Buffer.from('prg data '.repeat(500), 'latin1')
    const bytes = Buffer.concat([header, body])
    const p = join(dir, 'game.nes')
    writeFileSync(p, bytes)
    const h = await hashGameFile(p, 'nes', bytes.length)
    expect(h.full.sha1).toBe(sha1(bytes))
    expect(h.skipped).toEqual({ size: body.length, sha1: sha1(body), crc32: crcHex(body) })
  })

  it('handles a file with a header that is bigger than the data, without a skipped hash', async () => {
    const bytes = Buffer.from('NES\x1a', 'latin1')
    const p = join(dir, 'tiny.nes')
    writeFileSync(p, bytes)
    const h = await hashGameFile(p, 'nes', bytes.length)
    expect(h.full.sha1).toBe(sha1(bytes))
    expect(h.skipped).toBeNull()
  })

  it('hashes an empty file as empty, not as a damaged one', async () => {
    const p = join(dir, 'empty.bin')
    writeFileSync(p, Buffer.alloc(0))
    const h = await hashGameFile(p, 'gba', 0)
    expect(h.full).toEqual({ size: 0, sha1: sha1(Buffer.alloc(0)), crc32: '00000000' })
  })

  it('reading does not change the file: same bytes and same time', async () => {
    const bytes = Buffer.from('keep me as I am', 'latin1')
    const p = join(dir, 'keep.bin')
    writeFileSync(p, bytes)
    const before = statSync(p)
    await hashGameFile(p, 'gba', bytes.length)
    expect(readFileSync(p).equals(bytes)).toBe(true)
    expect(statSync(p).mtimeMs).toBe(before.mtimeMs)
  })

  it('a large file is read in pieces and still gives the right checksum', async () => {
    const bytes = Buffer.alloc(3 * 1024 * 1024, 7)
    const p = join(dir, 'big.bin')
    writeFileSync(p, bytes)
    const h = await hashGameFile(p, 'gba', bytes.length)
    expect(h.full.sha1).toBe(sha1(bytes))
  })
})
