import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { countKidGames, kidSaveRefusal, type KidGamesCount } from '../src/core/kid-mode'
import type { Drive } from '../src/core/types'

// Counting the games marked for children (<kidgame>true</kidgame> in gamelist.xml). Reading only: the card must look
// exactly the same afterwards. Every game list written here is a real-shaped gamelist.xml, not a stub.

let root: string
let games: string
let drive: Drive

function card(partitions: { label: string; mountPath: string }[]): Drive {
  return {
    id: 'test-card',
    name: 'Test card',
    size: 32_000_000_000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: partitions.map((p) => ({ label: p.label, filesystem: 'exFAT', size: 32_000_000_000, mountPath: p.mountPath }))
  }
}

/** A gamelist.xml with one entry per [file, kid] pair. `kid` true adds <kidgame>true</kidgame>. */
function gamelist(entries: [string, boolean | 'false'][]): string {
  const body = entries
    .map(
      ([file, kid]) =>
        `  <game>\n    <path>./${file}</path>\n    <name>${file}</name>\n` + (kid === true ? '    <kidgame>true</kidgame>\n' : kid === 'false' ? '    <kidgame>false</kidgame>\n' : '') + '  </game>'
    )
    .join('\n')
  return `<?xml version="1.0"?>\n<gameList>\n${body}\n</gameList>\n`
}

async function put(dir: string, rel: string, content = 'game data'): Promise<void> {
  const path = join(dir, rel)
  await mkdir(join(path, '..'), { recursive: true })
  await writeFile(path, content)
}

async function tree(dir: string, rel = ''): Promise<string[]> {
  const out: string[] = []
  for (const name of (await readdir(join(dir, rel))).sort()) {
    const next = rel ? `${rel}/${name}` : name
    const text = await readFile(join(dir, next)).then(
      (bytes) => createHash('sha256').update(bytes).digest('hex'),
      () => 'dir'
    )
    out.push(`${next} ${text}`)
    if (text === 'dir') out.push(...(await tree(dir, next)))
  }
  return out
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-kid-'))
  games = join(root, 'EASYROMS')
  await mkdir(games, { recursive: true })
  drive = card([{ label: 'EASYROMS', mountPath: games }])
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('counting games marked for children', () => {
  it('counts marked games whose file is on the card, and ignores the rest', async () => {
    await put(games, 'snes/Kid One.sfc')
    await put(games, 'snes/Kid Two.sfc')
    await put(games, 'snes/Grown Up.sfc')
    await writeFile(
      join(games, 'snes/gamelist.xml'),
      gamelist([
        ['Kid One.sfc', true],
        ['Kid Two.sfc', true],
        ['Grown Up.sfc', 'false'],
        ['Missing.sfc', true] // marked, but its file is not on the card: not counted
      ])
    )
    const count = await countKidGames(drive)
    expect(count).toMatchObject({ status: 'counted', marked: 2, unreadable: 0 })
    expect(kidSaveRefusal(count)).toBeNull()
  })

  it('reports none marked as a refusal, not as an error', async () => {
    await put(games, 'snes/Grown Up.sfc')
    await writeFile(join(games, 'snes/gamelist.xml'), gamelist([['Grown Up.sfc', false]]))
    const count = await countKidGames(drive)
    expect(count).toMatchObject({ status: 'counted', marked: 0, unreadable: 0 })
    expect(kidSaveRefusal(count)).toBe('no-kid-games')
  })

  it('treats a card with no game lists as having no marked games', async () => {
    await put(games, 'snes/Game.sfc')
    expect(await countKidGames(drive)).toMatchObject({ status: 'counted', marked: 0, unreadable: 0 })
  })

  it('never reads a list it cannot read as "no marked games"', async () => {
    await put(games, 'snes/Kid.sfc')
    const real = join(root, 'elsewhere.xml')
    await writeFile(real, gamelist([['Kid.sfc', true]]))
    await symlink(real, join(games, 'snes/gamelist.xml'))
    const count = await countKidGames(drive)
    expect(count).toMatchObject({ status: 'counted', marked: 0, unreadable: 1 })
    expect(kidSaveRefusal(count)).toBe('games-unreadable')
  })

  it('refuses when the card itself is not usable', async () => {
    const system = { ...drive, system: true }
    const count = await countKidGames(system)
    expect(count).toEqual({ status: 'failed' })
    expect(kidSaveRefusal(count)).toBe('games-unreadable')
  })

  it('refuses a path that climbs out of the console folder', async () => {
    await put(root, 'secret.sfc')
    await mkdir(join(games, 'snes'), { recursive: true })
    await writeFile(join(games, 'snes/gamelist.xml'), gamelist([['../../secret.sfc', true]]))
    expect(await countKidGames(drive)).toMatchObject({ status: 'counted', marked: 0 })
  })

  it('counts each games partition on its own, and adds them up', async () => {
    const second = join(root, 'roms2')
    await mkdir(second, { recursive: true })
    drive = card([
      { label: 'EASYROMS', mountPath: games },
      { label: 'EEROMS', mountPath: second }
    ])
    await put(games, 'snes/A.sfc')
    await writeFile(join(games, 'snes/gamelist.xml'), gamelist([['A.sfc', true]]))
    await put(second, 'snes/B.sfc')
    await put(second, 'snes/C.sfc')
    await writeFile(join(second, 'snes/gamelist.xml'), gamelist([['B.sfc', true], ['C.sfc', true]]))
    const count = await countKidGames(drive)
    expect(count).toMatchObject({ status: 'counted', marked: 3, unreadable: 0 })
    if (count.status !== 'counted') throw new Error('not counted')
    expect(count.partitions).toEqual([
      { label: 'EASYROMS', marked: 1, lists: 1 },
      { label: 'EEROMS', marked: 2, lists: 1 }
    ])
  })

  it('counts 2,500 marked games out of 10,000 without changing the card', async () => {
    const names: string[] = []
    for (let i = 0; i < 10_000; i += 1) names.push(`Game ${String(i).padStart(5, '0')}.sfc`)
    // In portions: some systems allow only a few thousand open files at once.
    for (let i = 0; i < names.length; i += 500) await Promise.all(names.slice(i, i + 500).map((name) => put(games, `psx/${name}`, '')))
    await writeFile(
      join(games, 'psx/gamelist.xml'),
      gamelist(names.map((name, i) => [name, i % 4 === 0] as [string, boolean]))
    )
    const before = await tree(root)
    const count = (await countKidGames(drive)) as KidGamesCount
    expect(count).toMatchObject({ status: 'counted', marked: 2500, unreadable: 0 })
    expect(await tree(root)).toEqual(before)
  })

  it('leaves the card exactly as it was', async () => {
    await put(games, 'snes/Kid.sfc')
    await writeFile(join(games, 'snes/gamelist.xml'), gamelist([['Kid.sfc', true]]))
    const before = await tree(root)
    await countKidGames(drive)
    expect(await tree(root)).toEqual(before)
  })
})
