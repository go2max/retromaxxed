import { mkdir, open, readdir, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { makePng } from '../core/sample'

/*
 * Made-up data for the sample card only: a few broken games, about six weeks of play, a game list with old play
 * counts, and a small theme with one background. Written into the sample card's games folder when it opens.
 * Nothing here is real, and nothing is written anywhere else.
 */

const DAY = 24 * 60 * 60
/** Small deterministic generator, so the sample looks the same each time it opens. */
function seeded(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 0x100000000
  }
}

/** Games with bad files, so the Problems view has something to show. Paths are relative to the games folder. */
async function writeBrokenGames(games: string): Promise<void> {
  await mkdir(join(games, 'gba'), { recursive: true })
  await mkdir(join(games, 'psx'), { recursive: true })
  // An empty file.
  await writeFile(join(games, 'gba', 'Empty Demo (USA).zip'), '')
  // A zip cut short: it starts like a zip but has no end of its file list.
  const cut = Buffer.alloc(300, 0x41)
  cut.write('PK\u0003\u0004', 0, 'latin1')
  await writeFile(join(games, 'gba', 'Cut Short (USA).zip'), cut)
  // A disc sheet whose track file is missing.
  await writeFile(
    join(games, 'psx', 'Glass Orchard Demo.cue'),
    'FILE "Glass Orchard Demo (Track 1).bin" BINARY\n  TRACK 01 MODE2/2352\n    INDEX 01 00:00:00\n'
  )
}

/** About forty sessions over six weeks, and two quick exits for one game. */
async function writePlays(games: string, now: number): Promise<void> {
  const rand = seeded(20260101)
  const games6 = ['gba/Starlight Racer (USA).zip', 'gba/Copper Lagoon (USA).zip', 'snes/Lantern Road (Japan).zip', 'nes/Moonlit Garden (Japan).zip']
  const lines: string[] = []
  for (let i = 0; i < 40; i++) {
    const day = Math.floor(rand() * 42)
    const start = now - day * DAY - Math.floor(rand() * DAY)
    const seconds = 300 + Math.floor(rand() * 2400)
    const game = games6[Math.floor(rand() * games6.length)]!
    lines.push(JSON.stringify({ v: 1, game, t: start, s: seconds }))
  }
  lines.sort()
  const studio = join(games, 'rk3326-studio')
  await mkdir(studio, { recursive: true })
  await writeFile(join(studio, 'plays.jsonl'), lines.join('\n') + '\n')

  const outcomes: string[] = []
  outcomes.push(JSON.stringify({ v: 1, game: 'snes/Lantern Road (Japan).zip', t: now - 3 * DAY, s: 2 }))
  outcomes.push(JSON.stringify({ v: 1, game: 'snes/Lantern Road (Japan).zip', t: now - 2 * DAY, s: 3 }))
  outcomes.push(JSON.stringify({ v: 1, game: 'gba/Starlight Racer (USA).zip', t: now - 1 * DAY, ok: true }))
  await writeFile(join(studio, 'games.jsonl'), outcomes.join('\n') + '\n')
}

/** Old play counts from another person's history, as a menu's list would carry them. */
async function writeGameList(games: string): Promise<void> {
  const entries = [
    ['Copper Lagoon (USA).zip', 'Copper Lagoon', 14, '20250311T194500'],
    ['Lantern Keeper (USA).zip', 'Lantern Keeper', 6, '20250208T101200'],
    ['Starlight Racer (Europe).zip', 'Starlight Racer (Europe)', 3, '20241207T213000']
  ]
  const body = entries
    .map(([file, name, count, last]) =>
      [
        '  <game>',
        `    <path>./${file}</path>`,
        `    <name>${name}</name>`,
        `    <playcount>${count}</playcount>`,
        `    <lastplayed>${last}</lastplayed>`,
        '  </game>'
      ].join('\n')
    )
    .join('\n')
  await writeFile(join(games, 'gba', 'gamelist.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<gameList>\n${body}\n</gameList>\n`)
}

/** A theme with one background picture, so the Handheld tab has a theme it can use. */
async function writeTheme(games: string): Promise<void> {
  const folder = join(games, 'themes', 'Sample Theme')
  await mkdir(join(folder, 'art'), { recursive: true })
  await writeFile(
    join(folder, 'theme.xml'),
    [
      '<theme>',
      '  <view name="system">',
      '    <image name="background" path="./art/background.png" />',
      '  </view>',
      '</theme>',
      ''
    ].join('\n')
  )
  const png = makePng(320, 240, (x, y) => [40 + (x % 64), 90 + (y % 48), 120])
  await writeFile(join(folder, 'art', 'background.png'), png)
}

/**
 * The sample games are sparse: their size is set, but they hold no data, so the checker would call every one broken.
 * Each ordinary sample zip gets a one-entry zip directory at its end (and its first record at the start). Its size and
 * everything else stay as they were, so nothing else on the sample card changes.
 */
async function makeSampleZipsValid(games: string, skip: Set<string>): Promise<void> {
  const systems = await readdir(games, { withFileTypes: true }).catch(() => [])
  for (const system of systems) {
    if (!system.isDirectory() || system.name === 'rk3326-studio' || system.name === 'themes') continue
    const folder = join(games, system.name)
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      if (entry.isFile() && system.name === 'ports' && /\.sh$/i.test(entry.name)) {
        // A port is a shell script: a first line is enough to show it isn't empty.
        const script = await open(join(folder, entry.name), 'r+')
        try {
          const text = Buffer.from('#!/bin/sh\nexit 0\n', 'utf8')
          await script.write(text, 0, text.length, 0)
        } finally {
          await script.close()
        }
        continue
      }
      if (!entry.isFile() || !/\.zip$/i.test(entry.name) || skip.has(join(system.name, entry.name))) continue
      const path = join(folder, entry.name)
      const info = await stat(path)
      const name = Buffer.from('rom.bin', 'utf8')
      const local = 30 + name.length
      const directory = 46 + name.length
      const endAt = info.size - 22
      if (info.size < local + directory + 22) continue
      const cdAt = endAt - directory
      const handle = await open(path, 'r+')
      try {
        const head = Buffer.alloc(local)
        head.writeUInt32LE(0x04034b50, 0)
        head.writeUInt16LE(20, 4)
        head.writeUInt16LE(name.length, 26)
        name.copy(head, 30)
        await handle.write(head, 0, head.length, 0)

        const dir = Buffer.alloc(directory)
        dir.writeUInt32LE(0x02014b50, 0)
        dir.writeUInt16LE(20, 4)
        dir.writeUInt16LE(20, 6)
        dir.writeUInt16LE(name.length, 28)
        name.copy(dir, 46)
        await handle.write(dir, 0, dir.length, cdAt)

        const end = Buffer.alloc(22)
        end.writeUInt32LE(0x06054b50, 0)
        end.writeUInt16LE(1, 8)
        end.writeUInt16LE(1, 10)
        end.writeUInt32LE(directory, 12)
        end.writeUInt32LE(cdAt, 16)
        await handle.write(end, 0, end.length, endAt)
      } finally {
        await handle.close()
      }
    }
  }
}

/** Adds the made-up handheld data to the sample card's games folder. Called once, when the sample card is built. */
export async function addSampleHandheld(games: string, now: number = Math.floor(Date.now() / 1000)): Promise<void> {
  await makeSampleZipsValid(games, new Set(['gba/Empty Demo (USA).zip', 'gba/Cut Short (USA).zip']))
  await writeBrokenGames(games)
  await writePlays(games, now)
  await writeGameList(games)
  await writeTheme(games)
}
