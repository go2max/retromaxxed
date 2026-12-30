import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { discIdOf, readDiscBoot, regionOfDiscId } from '../src/core/ps1-disc'
import { readReleaseOfGame } from '../src/core/game-release-read'
import type { ByteSource } from '../src/core/rom-header'
import type { Drive } from '../src/core/types'

// Made-up discs: the sector layout a PlayStation disc uses (ISO 9660 at sector 16, root folder at 20, SYSTEM.CNF at 21).
// The boot name is a real-shaped id, not a game's.

function disc(options: { raw: boolean; mode?: 1 | 2; boot: string | null }): Buffer {
  const sector = options.raw ? 2352 : 2048
  const dataOffset = options.raw ? (options.mode === 1 ? 16 : 24) : 0
  const b = Buffer.alloc(sector * 40)
  if (options.raw) {
    b.set([0x00, ...Array(10).fill(0xff), 0x00], 0)
    b[15] = options.mode ?? 2
  }
  const at = (lba: number) => lba * sector + dataOffset
  // Primary volume descriptor at sector 16.
  b[at(16)] = 1
  b.write('CD001', at(16) + 1, 'latin1')
  b[at(16) + 6] = 1
  b.writeUInt32LE(40, at(16) + 80)
  // Root folder record, at byte 156 of the descriptor: sector 20, one sector long, a folder.
  const root = at(16) + 156
  b[root] = 34
  b.writeUInt32LE(20, root + 2)
  b.writeUInt32LE(2048, root + 10)
  b[root + 25] = 2
  b[root + 32] = 1
  // Root folder: "." then SYSTEM.CNF.
  const dir = at(20)
  b[dir] = 34
  b[dir + 32] = 1
  const cnfText = options.boot === null ? 'VER = 1.0\r\n' : `BOOT = cdrom:\\${options.boot};1\r\nTCB = 4\r\n`
  const name = 'SYSTEM.CNF;1'
  const rec = dir + 34
  b[rec] = 33 + name.length + ((33 + name.length) % 2)
  b.writeUInt32LE(21, rec + 2)
  b.writeUInt32LE(cnfText.length, rec + 10)
  b[rec + 25] = 0
  b[rec + 32] = name.length
  b.write(name, rec + 33, 'latin1')
  b.write(cnfText, at(21), 'latin1')
  return b
}

function sourceOf(bytes: Buffer): ByteSource {
  return {
    size: bytes.length,
    async read(offset, length) {
      return bytes.subarray(offset, offset + length)
    }
  }
}

describe('the disc id and its region', () => {
  it('reads the id as printed, and says the region only for the prefixes it lists', () => {
    expect(discIdOf('slus_000.01')).toBe('SLUS_000.01')
    expect(discIdOf('../etc/passwd')).toBeNull()
    expect(discIdOf(null)).toBeNull()
    expect(regionOfDiscId('SLUS_000.01')).toBe('USA')
    expect(regionOfDiscId('SLES_000.01')).toBe('Europe')
    expect(regionOfDiscId('SLPS_000.01')).toBe('Japan')
    expect(regionOfDiscId('SXYZ_000.01')).toBeNull()
  })

  it('reads SYSTEM.CNF from a raw disc (mode 2 and mode 1) and from a plain 2048-byte image', async () => {
    expect(await readDiscBoot(sourceOf(disc({ raw: true, mode: 2, boot: 'SLUS_000.01' })))).toBe('SLUS_000.01')
    expect(await readDiscBoot(sourceOf(disc({ raw: true, mode: 1, boot: 'SCES_000.02' })))).toBe('SCES_000.02')
    expect(await readDiscBoot(sourceOf(disc({ raw: false, boot: 'SLPS_000.03' })))).toBe('SLPS_000.03')
  })

  it('gives nothing for a disc with no SYSTEM.CNF, or a file that is not a disc', async () => {
    expect(await readDiscBoot(sourceOf(disc({ raw: false, boot: null })))).toBeNull()
    expect(await readDiscBoot(sourceOf(Buffer.alloc(2048 * 40, 0x41)))).toBeNull()
  })
})

let card: string
let games: string
let drive: Drive

beforeEach(async () => {
  card = await mkdtemp(join(tmpdir(), 'studio-ps1-id-'))
  games = join(card, 'EASYROMS')
  await mkdir(join(games, 'psx'), { recursive: true })
  await writeFile(join(games, 'psx', 'Racer (USA).iso'), disc({ raw: false, boot: 'SLUS_000.01' }))
  await writeFile(join(games, 'psx', 'Racer (Europe).bin'), disc({ raw: true, mode: 2, boot: 'SCES_000.02' }))
  await writeFile(join(games, 'psx', 'Racer (Europe).cue'), 'FILE "Racer (Europe).bin" BINARY\r\n  TRACK 01 MODE2/2352\r\n    INDEX 01 00:00:00\r\n')
  await writeFile(join(games, 'psx', 'Escape.cue'), 'FILE "../secret.bin" BINARY\r\n  TRACK 01 MODE2/2352\r\n')
  await writeFile(join(games, 'psx', 'Blank.iso'), disc({ raw: false, boot: null }))
  drive = {
    id: 'ps1-card',
    name: 'PS1 card',
    size: 16_000_000_000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'FAT32', size: 16_000_000_000, mountPath: games }]
  } as unknown as Drive
})

afterEach(async () => {
  await rm(card, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

describe('the details of a PlayStation game', () => {
  it('shows the region the disc id is usually sold for, with the id, from an .iso', async () => {
    const read = await readReleaseOfGame(drive, 'psx/Racer (USA).iso')
    expect(read).toMatchObject({ status: 'read', lines: { region: 'USA (from the name and from the game itself)' } })
    expect(read.status === 'read' && read.note).toContain('Disc ID SLUS_000.01')
  })

  it('reads the .bin that a .cue names, in the same folder', async () => {
    const read = await readReleaseOfGame(drive, 'psx/Racer (Europe).cue')
    expect(read).toMatchObject({ status: 'read', lines: { region: 'Europe (from the name and from the game itself)' } })
    expect(read.status === 'read' && read.note).toContain('SCES_000.02')
  })

  it('does not follow a .cue that names a file outside its folder', async () => {
    const read = await readReleaseOfGame(drive, 'psx/Escape.cue')
    expect(read).toMatchObject({ status: 'read', lines: { region: 'not stated' } })
    expect(read.status === 'read' && read.note).toContain('no reader')
  })

  it('says "not stated" when the disc has no SYSTEM.CNF to name an id', async () => {
    const read = await readReleaseOfGame(drive, 'psx/Blank.iso')
    expect(read).toMatchObject({ status: 'read', lines: { region: 'not stated', version: 'not stated' } })
  })
})
