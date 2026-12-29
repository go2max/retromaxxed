import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ ipcMain: { handle: () => undefined } }))

import { copyGamesTo } from '../src/main/new-cards'
import { buildVolume, CLUSTER } from './exfat-image'

/** A made-up old card's games partition: games, saves, themes, BIOS, tools and the handheld folder. */
const FILES: { rel: string; bytes: number }[] = [
  { rel: 'gb/game-0000.gb', bytes: 1024 },
  { rel: 'gb/Tetris.gb', bytes: 2 * CLUSTER + 100 },
  { rel: 'gb/Tetris.sav', bytes: 9 },
  { rel: 'gb/downloaded_media/Tetris.png', bytes: 4096 },
  { rel: 'psx/Game.bin', bytes: 3 * CLUSTER },
  { rel: 'bios/gba_bios.bin', bytes: 16384 },
  { rel: 'themes/clean/theme.xml', bytes: 8 },
  { rel: 'tools/setup.sh', bytes: 12 },
  { rel: 'rk3326-studio/settings.conf', bytes: 40 },
  { rel: 'rk3326-studio/games.jsonl', bytes: 50 }
]

function patternFor(rel: string, size: number): Buffer {
  const name = rel.slice(rel.lastIndexOf('/') + 1)
  const out = Buffer.alloc(size)
  for (let p = 0; p < size; p++) out[p] = (Math.floor(p / CLUSTER) * 7 + (p % CLUSTER) * 13 + name.length) & 0xff
  return out
}
const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex')

let base = ''
beforeAll(async () => {
  base = await mkdtemp(join(tmpdir(), 'games-copy-'))
})
afterAll(async () => {
  if (base) await rm(base, { recursive: true, force: true })
})

async function makeCopy(name: string, damage?: (dv: DataView, built: ReturnType<typeof buildVolume>) => void): Promise<string> {
  const built = buildVolume({ files: FILES.map((f) => ({ path: f.rel, bytes: f.bytes })) })
  if (damage) damage(new DataView(built.bytes.buffer), built)
  const file = join(base, `${name}.img`)
  await writeFile(file, built.bytes)
  await writeFile(`${file}.json`, JSON.stringify({ format: 'rk3326-card-copy', version: 1, file, bytes: built.bytes.length, sha256: sha(built.bytes) }))
  return file
}

async function freshGames(name: string): Promise<string> {
  const dir = join(base, `games-${name}`)
  await mkdir(dir, { recursive: true })
  return dir
}

const print = null
const noop = () => undefined

describe('games from the copy, onto the formatted games card', () => {
  it('saves and games come across; tools, the handheld folder and its history do not; what was left out is named', async () => {
    const copy = await makeCopy('games-all')
    const target = await freshGames('all')
    const out = await copyGamesTo(copy, target, print, noop, new AbortController().signal)
    expect(out.status).toBe('done')
    if (out.status !== 'done') return
    expect(sha(await readFile(join(target, 'gb', 'Tetris.sav')))).toBe(sha(patternFor('gb/Tetris.sav', 9)))
    expect(sha(await readFile(join(target, 'gb', 'Tetris.gb')))).toBe(sha(patternFor('gb/Tetris.gb', 2 * CLUSTER + 100)))
    expect(sha(await readFile(join(target, 'bios', 'gba_bios.bin')))).toBe(sha(patternFor('bios/gba_bios.bin', 16384)))
    await expect(stat(join(target, 'tools'))).rejects.toThrow()
    await expect(stat(join(target, 'rk3326-studio'))).rejects.toThrow()
    expect(out.games?.copied).toBeGreaterThan(0)
    expect(out.games?.notCopied.some((n) => n.startsWith('tools ('))).toBe(true)
  })

  it('a damaged save is not copied and is named on its own line, as NOT copied', async () => {
    const copy = await makeCopy('games-damaged-save', (dv, built) => dv.setUint16(built.entryOf('gb/Tetris.sav') + 2, 0x4321, true))
    const target = await freshGames('damaged-save')
    const out = await copyGamesTo(copy, target, print, noop, new AbortController().signal)
    expect(out.status).toBe('done')
    if (out.status !== 'done') return
    expect(out.games?.saveNotCopied.some((n) => n.startsWith('gb/Tetris.sav (') && n.includes('NOT copied'))).toBe(true)
    await expect(stat(join(target, 'gb', 'Tetris.sav'))).rejects.toThrow()
  })

  it('a stop in the middle, then going on: finished files are not copied again', async () => {
    const copy = await makeCopy('games-stop')
    const target = await freshGames('stop')
    const controller = new AbortController()
    let seen = 0
    const first = await copyGamesTo(copy, target, print, () => {
      seen++
      if (seen === 2) controller.abort()
    }, controller.signal)
    expect(first.status).toBe('stopped')
    const second = await copyGamesTo(copy, target, print, noop, new AbortController().signal)
    expect(second.status).toBe('done')
    if (second.status !== 'done') return
    expect(second.games?.skipped ?? 0).toBeGreaterThan(0)
    expect(sha(await readFile(join(target, 'psx', 'Game.bin')))).toBe(sha(patternFor('psx/Game.bin', 3 * CLUSTER)))
  })

  it('a copied game that no longer reads back the same is moved aside, reported, and copied again the next time', async () => {
    const copy = await makeCopy('games-bad-back')
    const target = await freshGames('bad-back')
    const first = await copyGamesTo(copy, target, print, noop, new AbortController().signal)
    expect(first.status).toBe('done')
    // The card changes one game after it was copied: the same size, other bytes.
    await writeFile(join(target, 'gb', 'Tetris.gb'), Buffer.alloc(2 * CLUSTER + 100, 0x99))
    const second = await copyGamesTo(copy, target, print, noop, new AbortController().signal)
    expect(second.status).toBe('failed')
    if (second.status === 'failed') expect(second.text).toMatch(/Tetris\.gb/)
    // The differing file was moved aside on the card, not overwritten.
    const aside = join(target, '.rk3326-studio', 'fill-set-aside')
    expect((await stat(aside)).isDirectory()).toBe(true)
    const third = await copyGamesTo(copy, target, print, noop, new AbortController().signal)
    expect(third.status).toBe('done')
    expect(sha(await readFile(join(target, 'gb', 'Tetris.gb')))).toBe(sha(patternFor('gb/Tetris.gb', 2 * CLUSTER + 100)))
  })

  it('a copy with no record is refused, and the card is not touched', async () => {
    const bare = join(base, 'no-record.img')
    await writeFile(bare, buildVolume({ files: [{ path: 'gb/a.gb', bytes: 10 }] }).bytes)
    const target = await freshGames('no-record')
    const out = await copyGamesTo(bare, target, print, noop, new AbortController().signal)
    expect(out.status).toBe('failed')
    await expect(stat(join(target, 'gb'))).rejects.toThrow()
  })
})
