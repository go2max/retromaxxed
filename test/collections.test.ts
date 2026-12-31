import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  cleanCollectionName,
  collectionScreen,
  findGames,
  parseList,
  previewTag,
  removeCollection,
  saveCollection,
  serialiseList,
  MAX_COLLECTION_GAMES
} from '../src/core/collections'
import { readCollectionFiles, saveCollectionList } from '../src/core/handheld'
import type { Drive } from '../src/core/types'

let root: string
let games: string

const drive = (): Drive => ({
  id: 'test-card',
  name: 'Test card',
  size: 16_000_000_000,
  bus: 'usb',
  removable: true,
  system: false,
  partitions: [{ label: 'EASYROMS', filesystem: 'exFAT', size: 16_000_000_000, mountPath: games }]
})

async function addGame(folder: string, file: string): Promise<string> {
  await mkdir(join(games, folder), { recursive: true })
  await writeFile(join(games, folder, file), 'ROMDATA')
  return `${folder}/${file}`
}

async function tagStore(tags: { id: string; name: string }[], assigned: [string, string[]][]): Promise<void> {
  await mkdir(join(games, 'rk3326-studio'), { recursive: true })
  const store = {
    format: 1,
    tags: tags.map((tag) => ({ ...tag, color: 'blue' })),
    games: assigned.map(([path, ids]) => ({ path, tags: ids }))
  }
  await writeFile(join(games, 'rk3326-studio', 'tags.json'), JSON.stringify(store))
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'rk-collections-'))
  games = join(root, 'roms')
  await mkdir(games, { recursive: true })
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('collection names', () => {
  it('accepts letters, digits, spaces, hyphens and accents', () => {
    for (const name of ['Best RPGs', 'Pokémon Red-Blue', 'Co-op 2', 'Été']) {
      expect(cleanCollectionName(name)).toEqual({ ok: true, name })
    }
  })

  it('refuses symbols, path parts, commas, empty names and long names', () => {
    for (const name of ['Tom & Jerry', "Zelda's", 'a/b', 'a,b', '', '   ', 'x'.repeat(41), 'a.b', 'a"b', 'a\u0007b']) {
      expect(cleanCollectionName(name).ok, name).toBe(false)
    }
  })

  it('refuses the menu’s own names, ignoring capitals', () => {
    expect(cleanCollectionName('Favorites').ok).toBe(false)
    expect(cleanCollectionName('ALL').ok).toBe(false)
    expect(cleanCollectionName('zcps1').ok).toBe(false)
  })

  it('keeps the name as typed, after tidying spaces', () => {
    expect(cleanCollectionName('  Best   RPGs ')).toEqual({ ok: true, name: 'Best RPGs' })
  })
})

describe('list files', () => {
  it('writes and reads back the same list, with tricky game paths', () => {
    const paths = ['snes/Game.sfc', "psp/Zelda & Co's Café.iso", 'gba/Pokémon (Rev).gba']
    const text = serialiseList('Best RPGs', 'rpg', paths)
    expect(parseList(text)).toEqual({ name: 'Best RPGs', tagId: 'rpg', paths })
  })

  it('reads an untagged list', () => {
    expect(parseList(serialiseList('Picks', null, ['snes/A.sfc']))?.tagId).toBeNull()
  })

  it('calls damaged lists damaged: no format line, a wrong format, a bad path, or too many games', () => {
    expect(parseList('name=Best\nsnes/A.sfc\n')).toBeNull()
    expect(parseList('format=2\nname=Best\nsnes/A.sfc\n')).toBeNull()
    expect(parseList('format=1\nname=Best\n../secret.sfc\n')).toBeNull()
    expect(parseList('format=1\nname=Best\n/roms/snes/A.sfc\n')).toBeNull()
    expect(parseList('format=1\nname=Best\nsnes\\A.sfc\n')).toBeNull()
    const many = ['format=1', 'name=Big', ...Array.from({ length: MAX_COLLECTION_GAMES + 1 }, (_, i) => `snes/G${i}.sfc`)]
    expect(parseList(many.join('\n'))).toBeNull()
  })
})

describe('the card', () => {
  it('shows no lists and no problems on a card with no collections yet', async () => {
    await addGame('snes', 'A.sfc')
    const screen = await collectionScreen(drive())
    expect(screen.ready).toBe(true)
    expect(screen.lists).toEqual([])
    expect(screen.listsReason).toBeNull()
  })

  it('saves a list from picked games, reads it back, and refuses a clash ignoring capitals', async () => {
    const a = await addGame('snes', 'Game.sfc')
    const b = await addGame('psp', "Zelda & Co's Café.iso")
    const saved = await saveCollection(drive(), { name: 'Best RPGs', tagId: null, ids: [a, b], version: null })
    expect(saved).toMatchObject({ status: 'done', name: 'Best RPGs', count: 2 })
    const screen = await collectionScreen(drive())
    expect(screen.lists).toHaveLength(1)
    expect(screen.lists[0]).toMatchObject({ name: 'Best RPGs', count: 2, damaged: false, missing: [], tagId: null })
    const again = await saveCollection(drive(), { name: 'best rpgs', tagId: null, ids: [a], version: null })
    expect(again.status).toBe('refused')
  })

  it('refuses a save over a list the screen has not read (version given but wrong)', async () => {
    const a = await addGame('snes', 'Game.sfc')
    await saveCollection(drive(), { name: 'Picks', tagId: null, ids: [a], version: null })
    const wrong = await saveCollection(drive(), { name: 'Picks', tagId: null, ids: [a], version: 'a'.repeat(64) })
    expect(wrong.status).toBe('changed')
    const files = await readCollectionFiles(drive())
    expect(files.ok && files.files[0]?.name).toBe('Picks')
  })

  it('makes a list from a tag, says when the tag has changed since, and updates only on save', async () => {
    const a = await addGame('snes', 'A.sfc')
    const b = await addGame('snes', 'B.sfc')
    await tagStore([{ id: 'rpg', name: 'RPG' }], [[a, ['rpg']]])
    const first = await saveCollection(drive(), { name: 'RPGs', tagId: 'rpg', ids: null, version: null })
    expect(first).toMatchObject({ status: 'done', count: 1 })
    let screen = await collectionScreen(drive())
    expect(screen.lists[0]).toMatchObject({ tagId: 'rpg', tagName: 'RPG', stale: false })

    await tagStore([{ id: 'rpg', name: 'RPG' }], [[a, ['rpg']], [b, ['rpg']]])
    screen = await collectionScreen(drive())
    expect(screen.lists[0]?.stale).toBe(true)
    expect(screen.lists[0]?.count).toBe(1)

    const version = screen.lists[0]?.version ?? null
    const updated = await saveCollection(drive(), { name: 'RPGs', tagId: 'rpg', ids: null, version })
    expect(updated).toMatchObject({ status: 'done', count: 2 })
    screen = await collectionScreen(drive())
    expect(screen.lists[0]?.stale).toBe(false)
  })

  it('shows games that are no longer on the card, and does not hide them', async () => {
    const a = await addGame('snes', 'A.sfc')
    const b = await addGame('snes', 'B.sfc')
    await saveCollection(drive(), { name: 'Two', tagId: null, ids: [a, b], version: null })
    await rm(join(games, b))
    const screen = await collectionScreen(drive())
    expect(screen.lists[0]).toMatchObject({ count: 2, missing: [b] })
  })

  it('flags a damaged list instead of showing it as fine, and leaves the file alone', async () => {
    await mkdir(join(games, 'rk3326-studio', 'collections'), { recursive: true })
    const path = join(games, 'rk3326-studio', 'collections', 'Broken.list')
    await writeFile(path, 'name=Broken\nsnes/A.sfc\n')
    const screen = await collectionScreen(drive())
    expect(screen.lists[0]).toMatchObject({ name: 'Broken', damaged: true, count: 0 })
    expect(await readFile(path, 'utf8')).toBe('name=Broken\nsnes/A.sfc\n')
  })

  it('removes a list by moving it to the archive, not by deleting it', async () => {
    const a = await addGame('snes', 'A.sfc')
    await saveCollection(drive(), { name: 'Gone', tagId: null, ids: [a], version: null })
    const screen = await collectionScreen(drive())
    const version = screen.lists[0]!.version!
    const removed = await removeCollection(drive(), 'Gone', version)
    expect(removed.status).toBe('done')
    expect((await collectionScreen(drive())).lists).toEqual([])
    // The list's saved copy is kept in the change's own archive folder, so History can put it back.
    const archived = await readdir(join(games, '.rk3326-studio', 'archive'), { recursive: true })
    expect(archived.some((name) => /(^|[\\/])Gone\.list$/.test(name))).toBe(true)
  })

  it('takes a list of 2,000 games, and reads it back with all of them', async () => {
    const ids: string[] = []
    for (let i = 0; i < 2000; i++) ids.push(await addGame(`snes`, `Game ${i} & Co's Café.sfc`))
    const saved = await saveCollection(drive(), { name: 'Big', tagId: null, ids, version: null })
    expect(saved).toMatchObject({ status: 'done', count: 2000 })
    const screen = await collectionScreen(drive())
    expect(screen.lists[0]).toMatchObject({ count: 2000, damaged: false })
  }, 60_000)

  it('refuses a game path whose first character would read as a list line', async () => {
    const r = await saveCollection(drive(), { name: 'Odd', tagId: null, ids: ['#odd/Game.sfc'], version: null })
    expect(r.status).toBe('refused')
  })

  it('previews a tag and finds games with the existing search', async () => {
    const a = await addGame('snes', 'Zelda Link.sfc')
    await addGame('snes', 'Mario.sfc')
    await tagStore([{ id: 'rpg', name: 'RPG' }], [[a, ['rpg']]])
    expect(await previewTag(drive(), 'rpg')).toMatchObject({ ok: true, count: 1 })
    expect(await previewTag(drive(), 'nope')).toMatchObject({ ok: false })
    const found = await findGames(drive(), 'zelda', [])
    expect(found.games.map((g) => g.id)).toEqual([a])
  })

  it('a games-only card: saves and removes lists, says the app must be on the system card, and shows no notes', async () => {
    const a = await addGame('snes', 'A.sfc')
    await mkdir(join(games, 'rk3326-studio'), { recursive: true })
    await writeFile(join(games, 'rk3326-studio', 'collections-notes.txt'), 'left over from another card\n')
    const saved = await saveCollection(drive(), { name: 'Here', tagId: null, ids: [a], version: null })
    expect(saved.status).toBe('done')
    const screen = await collectionScreen(drive())
    expect(screen.helperOnCard).toBe(false)
    expect(screen.notes).toEqual([])
    expect(screen.lists[0]?.name).toBe('Here')
    const removed = await removeCollection(drive(), 'Here', screen.lists[0]!.version!)
    expect(removed.status).toBe('done')
  })

  it('searches and reads a card with 10,000 games without listing them all', async () => {
    for (let i = 0; i < 10_000; i++) await mkdir(join(games, 'snes'), { recursive: true }).then(() => writeFile(join(games, 'snes', `Game ${i}.sfc`), ''))
    const found = await findGames(drive(), 'game 9999', [])
    expect(found.ok).toBe(true)
    expect(found.total).toBe(1)
    const all = await findGames(drive(), 'game', [])
    expect(all.total).toBe(10_000)
    expect(all.games.length).toBeLessThanOrEqual(200)
    expect((await collectionScreen(drive())).ready).toBe(true)
  }, 120_000)

  it('writes through handheld.ts only: a list name in the folder is never the card path', async () => {
    const r = await saveCollectionList(drive(), '../escape', 'x', null)
    expect(r).toEqual({ status: 'failed', reason: 'invalid' })
  })
})
