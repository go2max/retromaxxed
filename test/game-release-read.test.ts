import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Drive } from '../src/core/types'
import { readReleaseOfGame } from '../src/core/game-release-read'

// A real-shaped card: one games partition labelled EASYROMS, with a Game Boy file whose header passes its check.

const GB_LOGO = Buffer.from(
  'CEED6666CC0D000B03730083000C000D0008111F8889000EDCCC6EE6DDDDD999BBBB67636E0EECCCDDDC999FBBB9333E',
  'hex'
)

function gameBoy(destination: number, mask: number): Buffer {
  const b = Buffer.alloc(0x8000)
  GB_LOGO.copy(b, 0x104)
  Buffer.from('TESTGAME', 'latin1').copy(b, 0x134)
  b[0x14a] = destination
  b[0x14c] = mask
  let sum = 0
  for (let i = 0x134; i <= 0x14c; i++) sum = (sum - b[i]! - 1) & 0xff
  b[0x14d] = sum
  return b
}

let card: string
let games: string
let drive: Drive

beforeEach(async () => {
  card = await mkdtemp(join(tmpdir(), 'studio-release-read-'))
  games = join(card, 'EASYROMS')
  await mkdir(join(games, 'gb'), { recursive: true })
  await mkdir(join(games, 'nes'), { recursive: true })
  await mkdir(join(games, 'snes'), { recursive: true })
  await writeFile(join(games, 'gb', 'Game (Japan) (Rev 1).gb'), gameBoy(1, 2))
  await writeFile(join(games, 'gb', 'Plain.gb'), gameBoy(0, 0))
  await writeFile(join(games, 'gb', 'Damaged (USA).gb'), Buffer.alloc(0x8000, 0x41))
  await writeFile(join(games, 'nes', 'Death Race (USA).nes'), 'rom bytes')
  await writeFile(join(games, 'snes', 'Zipped (USA, Europe).zip'), 'zip bytes')
  drive = {
    id: 'test-card',
    name: 'Test card',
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

describe('the details of one opened game', () => {
  it('shows name and game side by side when they disagree', async () => {
    const read = await readReleaseOfGame(drive, 'gb/Game (Japan) (Rev 1).gb')
    expect(read).toEqual({
      status: 'read',
      lines: {
        language: 'not stated',
        region: 'Japan (from the name) · Outside Japan (from the game itself)',
        version: 'Rev 1 (from the name) · Rev 2 (from the game itself)'
      },
      note: null
    })
  })

  it('says "not stated" for what neither source gives, with no guess', async () => {
    const read = await readReleaseOfGame(drive, 'gb/Plain.gb')
    expect(read.status === 'read' && read.lines).toEqual({ language: 'not stated', region: 'Japan (from the game itself)', version: 'Rev 0 (from the game itself)' })
  })

  it('says why the game itself was not read: a zip file, or a console with no reader', async () => {
    const zipped = await readReleaseOfGame(drive, 'snes/Zipped (USA, Europe).zip')
    expect(zipped).toMatchObject({ status: 'read', lines: { language: 'not stated', region: 'Europe, USA (from the name)' } })
    expect(zipped.status === 'read' && zipped.note).toContain('zip file')
    const nes = await readReleaseOfGame(drive, 'nes/Death Race (USA).nes')
    expect(nes.status === 'read' && nes.note).toContain('no reader')
  })

  it('leaves a damaged header as "not stated", never as a value', async () => {
    const read = await readReleaseOfGame(drive, 'gb/Damaged (USA).gb')
    expect(read.status === 'read' && read.lines.version).toBe('not stated')
  })

  it('says a game that is not on the card is missing, and a card that is not a card is refused', async () => {
    expect(await readReleaseOfGame(drive, 'gb/Gone.gb')).toMatchObject({ status: 'missing' })
    expect(await readReleaseOfGame(drive, 'gb/../../etc/passwd')).toMatchObject({ status: 'missing' })
    expect(await readReleaseOfGame({ ...drive, system: true }, 'gb/Plain.gb')).toMatchObject({ status: 'refused' })
  })
})
