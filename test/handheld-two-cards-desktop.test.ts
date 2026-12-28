import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { checkGames } from '../src/core/game-check'
import { planLastPlayed } from '../src/core/last-played'
import { readPlays } from '../src/core/play'
import type { Drive } from '../src/core/types'

// The desktop app reads the handheld's records from the card. A record with a root names the other games card: it is
// shown on that card's partition when the computer has it, and is never matched to a file on the card that is here.

let root: string
let home: string
let other: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-two-cards-'))
  home = join(root, 'EASYROMS')
  other = join(root, 'EEROMS')
  await mkdir(home, { recursive: true })
  await mkdir(other, { recursive: true })
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

function twoCards(): Drive {
  return {
    id: 'card', name: 'Card', size: 64e9, bus: 'usb', removable: true, system: false,
    partitions: [
      { label: 'EASYROMS', filesystem: 'exFAT', size: 32e9, mountPath: home },
      { label: 'EEROMS', filesystem: 'exFAT', size: 32e9, mountPath: other }
    ]
  }
}

function oneCard(): Drive {
  return {
    id: 'card', name: 'Card', size: 32e9, bus: 'usb', removable: true, system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'exFAT', size: 32e9, mountPath: home }]
  }
}

/** Random-looking bytes, so a game file has no known signature. */
function noise(length: number, seed = 1): Buffer {
  const out = Buffer.alloc(length)
  let x = seed
  for (let i = 0; i < length; i++) {
    x = (x * 1103515245 + 12345) & 0x7fffffff
    out[i] = x & 0xff
  }
  return out
}

async function put(folder: string, rel: string, data: Buffer | string): Promise<void> {
  const path = join(folder, rel)
  await mkdir(join(path, '..'), { recursive: true })
  await writeFile(path, data)
}

async function writeRecords(folder: string, lines: unknown[]): Promise<void> {
  await mkdir(join(folder, 'rk3326-studio'), { recursive: true })
  await writeFile(join(folder, 'rk3326-studio', 'games.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
}

const quick = (game: string, t: number, extra: Record<string, unknown> = {}) => ({ v: 1, t, game, s: 2, oom: false, log: '', ...extra })

describe('quick exits on two games cards', () => {
  it('a good run on the home card does not clear a quick exit of the same path on the other card', async () => {
    await put(home, 'snes/Game.sfc', noise(20000))
    await put(other, 'snes/Game.sfc', noise(20000, 9))
    await writeRecords(home, [
      quick('snes/Game.sfc', 1700000000, { root: 'roms2' }),
      quick('snes/Game.sfc', 1700000100, { root: 'roms2' }),
      { v: 1, t: 1700000300, game: 'snes/Game.sfc', ok: true }
    ])
    const report = await checkGames(twoCards())
    expect(report.problems.find((p) => p.gameId === 'EEROMS/snes/Game.sfc')?.quickExits).toBe(2)
    expect(report.problems.find((p) => p.gameId === 'EASYROMS/snes/Game.sfc')).toBeUndefined()
  })

  it('a worked game on the other card clears its own quick exits, and only those', async () => {
    await put(home, 'snes/Game.sfc', noise(20000))
    await put(other, 'snes/Game.sfc', noise(20000, 9))
    await writeRecords(home, [
      quick('snes/Game.sfc', 1700000000, { root: 'roms2' }),
      quick('snes/Game.sfc', 1700000100, { root: 'roms2' }),
      { v: 1, t: 1700000300, game: 'snes/Game.sfc', ok: true, root: 'roms2' }
    ])
    const report = await checkGames(twoCards())
    expect(report.problems.find((p) => p.gameId === 'EEROMS/snes/Game.sfc')).toBeUndefined()
  })

  it('with only the system card in the computer, a record for the other card never reaches a same-named file here', async () => {
    await put(home, 'snes/Game.sfc', noise(20000))
    await writeRecords(home, [
      quick('snes/Game.sfc', 1700000000, { root: 'roms2' }),
      quick('snes/Game.sfc', 1700000100, { root: 'roms2' })
    ])
    const report = await checkGames(oneCard())
    expect(report.problems.find((p) => p.gameId === 'snes/Game.sfc')).toBeUndefined()
    expect(report.notes.join(' ')).toContain('on your other games card, which isn\'t in this computer')
  })

  it('the same path with no root on the home card is still checked as before', async () => {
    await put(home, 'snes/Game.sfc', noise(20000))
    await writeRecords(home, [
      quick('snes/Game.sfc', 1700000000),
      quick('snes/Game.sfc', 1700000100)
    ])
    const report = await checkGames(oneCard())
    expect(report.problems.find((p) => p.gameId === 'snes/Game.sfc')?.quickExits).toBe(2)
  })
})

describe('plays on two games cards', () => {
  it('a play with a root is labelled with the other card, and a play for a card that is not here is counted, not shown', async () => {
    await writeRecords(home, [])
    await writeFile(join(home, 'rk3326-studio', 'plays.jsonl'), [
      '{"v":1,"game":"snes/Game.sfc","t":1798413981,"s":96}',
      '{"v":1,"game":"snes/Game.sfc","t":1798413999,"s":70,"root":"roms2"}'
    ].join('\n') + '\n')
    const both = await readPlays(twoCards(), 1798414100)
    expect(both.sessions.map((s) => s.game).sort()).toEqual(['EASYROMS/snes/Game.sfc', 'EEROMS/snes/Game.sfc'])

    const alone = await readPlays(oneCard(), 1798414100)
    expect(alone.sessions.map((s) => s.game)).toEqual(['snes/Game.sfc'])
    expect(alone.notes.join(' ')).toContain('other games card')
  })
})

describe('last played on two games cards', () => {
  it('a record with a root marks the game on the other card as recorded, and not the same path here', async () => {
    const list = (count: number) => `<?xml version="1.0"?>\n<gameList>\n  <game>\n    <path>./Game.sfc</path>\n    <name>G</name>\n    <playcount>${count}</playcount>\n    <lastplayed>20250101T100000</lastplayed>\n  </game>\n</gameList>\n`
    await put(home, 'snes/Game.sfc', noise(20000))
    await put(other, 'snes/Game.sfc', noise(20000, 9))
    await put(home, 'snes/gamelist.xml', list(3))
    await put(other, 'snes/gamelist.xml', list(4))
    await mkdir(join(home, 'rk3326-studio'), { recursive: true })
    await writeFile(join(home, 'rk3326-studio', 'plays.jsonl'), '{"v":1,"game":"snes/Game.sfc","t":1798413999,"s":70,"root":"roms2"}\n')
    const plan = await planLastPlayed(twoCards())
    const here = plan.games.find((g) => g.gameId === 'EASYROMS/snes/Game.sfc')
    const there = plan.games.find((g) => g.gameId === 'EEROMS/snes/Game.sfc')
    expect(here?.recordedHere).toBe(false)
    expect(there?.recordedHere).toBe(true)
  })
})
