import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { checkCardGames, MAX_CARD_GAMES, type CardGame } from '../src/core/game-complete-card'

// Made-up game files in a temporary folder. Nothing is copied from a real card.

let root: string

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-complete-card-'))
  await mkdir(join(root, 'nes'), { recursive: true })
  await mkdir(join(root, 'ports'), { recursive: true })
  // A whole NES file: 16-byte header saying 1 PRG bank, no CHR.
  const whole = Buffer.alloc(16 + 16384, 0x5a)
  whole.write('NES\x1a', 0, 'latin1')
  whole[4] = 1
  whole[5] = 0
  whole[6] = 0
  whole[7] = 0
  await writeFile(join(root, 'nes', 'made-up-whole.nes'), whole)
  // The same header with the program cut short.
  await writeFile(join(root, 'nes', 'made-up-cut.nes'), whole.subarray(0, 1000))
  // A port cut short: its folder keeps it, the person is told to install it again.
  // A port script that names a folder which is not on the card: not installed completely.
  await writeFile(join(root, 'ports', 'made-up-port.sh'), '#!/bin/sh\nexec ./ports/made-up-missing-folder/run\n')
})

afterAll(async () => {
  await rm(root, { recursive: true, force: true })
})

function game(folder: string, name: string, bytes = 0): CardGame {
  return { id: `${folder}/${name}`, consoleFolder: folder, fileName: name, bytes }
}

describe('checking every game on a card', () => {
  it('gives each game a verdict; cut games are incomplete, ports are marked to install again', async () => {
    const result = await checkCardGames(root, [game('nes', 'made-up-whole.nes'), game('nes', 'made-up-cut.nes'), game('ports', 'made-up-port.sh')])
    const byName = Object.fromEntries(result.rows.map((r) => [r.fileName, r]))
    expect(byName['made-up-whole.nes']!.verdict).toBe('complete')
    expect(byName['made-up-cut.nes']!.verdict).toBe('incomplete')
    expect(byName['made-up-cut.nes']!.reinstall).toBe(false)
    expect(byName['made-up-port.sh']!.verdict).toBe('incomplete')
    expect(byName['made-up-port.sh']!.reinstall).toBe(true)
    expect(byName['made-up-port.sh']!.reason).toMatch(/Install it again/)
    expect(result.stopped).toBe(false)
    expect(result.limited).toBe(false)
  })

  it('a game that cannot be opened is cannot-tell, never complete', async () => {
    const result = await checkCardGames(root, [game('nes', 'made-up-missing.nes')])
    expect(result.rows[0]!.verdict).toBe('cannot-tell')
    expect(result.couldNotOpen).toBe(1)
  })

  it('stops at once when asked, and says so', async () => {
    const controller = new AbortController()
    controller.abort()
    const result = await checkCardGames(root, [game('nes', 'made-up-whole.nes')], { signal: controller.signal })
    expect(result.stopped).toBe(true)
    expect(result.rows.length).toBe(0)
  })

  it('reports progress as it goes', async () => {
    const seen: number[] = []
    await checkCardGames(root, [game('nes', 'made-up-whole.nes'), game('nes', 'made-up-cut.nes')], { progress: (done) => seen.push(done) })
    expect(seen).toEqual([1, 2])
  })

  it('looks at the file as it is now, not at the size the list gave', async () => {
    const result = await checkCardGames(root, [game('nes', 'made-up-whole.nes', 999_999)])
    expect(result.rows[0]!.verdict).toBe('complete')
  })

  it('10,000 small games are all checked, within a generous time', async () => {
    const dir = join(root, 'many')
    await mkdir(dir, { recursive: true })
    const names = (await readdir(join(root, 'nes'))).filter((n) => n === 'made-up-whole.nes')
    expect(names.length).toBe(1)
    const bytes = await stat(join(root, 'nes', 'made-up-whole.nes')).then((s) => s.size)
    const list: CardGame[] = []
    for (let i = 0; i < MAX_CARD_GAMES; i++) list.push({ id: 'nes/made-up-whole.nes', consoleFolder: 'nes', fileName: 'made-up-whole.nes', bytes })
    const started = Date.now()
    const result = await checkCardGames(root, list)
    expect(result.checked).toBe(MAX_CARD_GAMES)
    expect(result.rows.every((r) => r.verdict === 'complete')).toBe(true)
    expect(Date.now() - started).toBeLessThan(120_000)
  })

  it('more than 10,000 games: the rest are not checked and the result says so', async () => {
    const list: CardGame[] = []
    for (let i = 0; i < MAX_CARD_GAMES + 5; i++) list.push(game('nes', 'made-up-missing.nes'))
    const controller = new AbortController()
    controller.abort()
    const result = await checkCardGames(root, list, { signal: controller.signal })
    expect(result.limited).toBe(true)
  })
})
