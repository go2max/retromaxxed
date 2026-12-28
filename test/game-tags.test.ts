import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  candidatesFor,
  cleanName,
  cleanPath,
  createTag,
  deleteTag,
  dropMissing,
  editTags,
  emptyStore,
  keyed,
  matchKey,
  mergeTags,
  parseTagFile,
  reconnectGame,
  readTagScreen,
  recolourTag,
  renameTag,
  setAsideDamaged,
  setGameTags,
  undoLastSave,
  MAX_TAGS,
  type TagScreen
} from '../src/core/game-tags'
import type { Drive, Game } from '../src/core/types'

let root: string
let games: string

function cardWith(mountPath: string | null): Drive {
  return {
    id: 'test-card',
    name: 'Test card',
    size: 16_000_000_000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'exFAT', size: 16_000_000_000, mountPath }]
  }
}

const drive = () => cardWith(games)

async function addGame(folder: string, file: string, bytes = 'ROMDATA'): Promise<void> {
  await mkdir(join(games, folder), { recursive: true })
  await writeFile(join(games, folder, file), bytes)
}

function studio(): string {
  return join(games, 'rk3326-studio', 'tags.json')
}

async function store(text: string): Promise<void> {
  await mkdir(join(games, 'rk3326-studio'), { recursive: true })
  await writeFile(studio(), text)
}

/** Reads the file's bytes, or null when there is none. */
async function bytesOf(path: string): Promise<Buffer | null> {
  return readFile(path).catch(() => null)
}

async function screen(): Promise<TagScreen> {
  return readTagScreen(drive())
}

/** The version the screen last read. Each change must send the version it was based on. */
async function versionNow(): Promise<string | null> {
  return (await screen()).version
}

async function gameFileBytes(): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  for (const folder of await readdir(games)) {
    if (folder === 'rk3326-studio' || folder === '.rk3326-studio') continue
    for (const file of await readdir(join(games, folder)).catch(() => [] as string[])) {
      out.set(`${folder}/${file}`, await readFile(join(games, folder, file), 'utf8'))
    }
  }
  return out
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'game-tags-'))
  games = join(root, 'roms')
  await mkdir(games)
  await addGame('snes', 'Game One.sfc')
  await addGame('snes', 'Game Two.sfc')
  await addGame('gba', 'Other.gba')
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('reading the file', () => {
  it('reads a good file and keeps fields it does not know', () => {
    const text = JSON.stringify({
      format: 1,
      tags: [{ id: 'a1', name: 'Co-op', color: 'blue', note: 'kept' }],
      games: [{ path: 'snes/Game One.sfc', tags: ['a1'], rating: 4 }],
      future: true
    })
    const parsed = parseTagFile(Buffer.from(text))
    expect(parsed.kind).toBe('ok')
    if (parsed.kind !== 'ok') return
    expect(parsed.store.tags[0]?.extra).toEqual({ note: 'kept' })
    expect(parsed.store.games[0]?.extra).toEqual({ rating: 4 })
    expect(parsed.store.extra).toEqual({ future: true })
  })

  it('refuses a newer format without calling it damaged', () => {
    expect(parseTagFile(Buffer.from('{"format":2,"tags":[],"games":[]}')).kind).toBe('newer')
  })

  it.each([
    ['not JSON', 'nope'],
    ['a list instead of an object', '[]'],
    ['no format number', '{"tags":[],"games":[]}'],
    ['a colour not in the set', '{"format":1,"tags":[{"id":"a","name":"X","color":"chartreuse"}],"games":[]}'],
    ['two tags with one name', '{"format":1,"tags":[{"id":"a","name":"X","color":"red"},{"id":"b","name":"x","color":"red"}],"games":[]}'],
    ['a path that climbs out', '{"format":1,"tags":[{"id":"a","name":"X","color":"red"}],"games":[{"path":"../etc/x","tags":["a"]}]}'],
    ['a name with a line break', '{"format":1,"tags":[{"id":"a","name":"X\\nY","color":"red"}],"games":[]}']
  ])('reports a damaged file: %s', (_label, text) => {
    expect(parseTagFile(Buffer.from(text)).kind).toBe('damaged')
  })

  it('refuses a file bigger than 2 MB', () => {
    const big = Buffer.alloc(2 * 1024 * 1024 + 1, 0x20)
    expect(parseTagFile(big).kind).toBe('damaged')
  })

  it('drops tag links to unknown tags and joins duplicate game entries, with a note', () => {
    const text = JSON.stringify({
      format: 1,
      tags: [{ id: 'a', name: 'X', color: 'red' }],
      games: [
        { path: 'snes/Game One.sfc', tags: ['a', 'zz'] },
        { path: 'snes/Game One.sfc', tags: ['a'] }
      ]
    })
    const parsed = parseTagFile(Buffer.from(text))
    expect(parsed.kind).toBe('ok')
    if (parsed.kind !== 'ok') return
    expect(parsed.store.games).toHaveLength(1)
    expect(parsed.store.games[0]?.tags).toEqual(['a'])
    expect(parsed.notes.length).toBe(2)
  })

  it('checks names and paths the same way the window will send them', () => {
    expect(cleanName('  Co-op   night ')).toBe('Co-op night')
    expect(cleanName('')).toBeNull()
    expect(cleanName('x'.repeat(41))).toBeNull()
    expect(cleanName('a\u202eb')).toBeNull()
    expect(cleanPath('snes/Game.sfc')).toBe('snes/Game.sfc')
    expect(cleanPath('/snes/Game.sfc')).toBeNull()
    expect(cleanPath('snes\\Game.sfc')).toBeNull()
    expect(cleanPath('snes/../Game.sfc')).toBeNull()
  })
})

describe('the screen', () => {
  it('lists the games on the card with no file yet', async () => {
    const s = await screen()
    expect(s.ready).toBe(true)
    expect(s.file).toBe('absent')
    expect(s.version).toBeNull()
    expect(s.games.map((g) => g.id).sort()).toEqual(['gba/Other.gba', 'snes/Game One.sfc', 'snes/Game Two.sfc'])
  })

  it('reports a card that cannot be used, with the reason', async () => {
    const s = await readTagScreen({ ...drive(), removable: false })
    expect(s.ready).toBe(false)
    expect(s.reason).toMatch(/not report this as a removable drive/)
  })

  it('shows nothing to edit for a damaged file', async () => {
    await store('{"format":1,"tags":[{"id":"a","name":"X","color":"nope"}],"games":[]}')
    const s = await screen()
    expect(s.file).toBe('damaged')
    expect(s.tags).toEqual([])
    expect(s.fileReason).toMatch(/colour/)
  })
})

describe('making and changing tags', () => {
  it('creates a tag, tags games, and writes a file that reads back the same', async () => {
    const made = await editTags(drive(), null, (s) => createTag(s, 'Co-op', 'blue'))
    expect(made.status).toBe('done')
    const tagId = (await screen()).tags[0]!.id
    const tagged = await editTags(drive(), await versionNow(), (s, g) =>
      setGameTags(s, g, ['snes/Game One.sfc', 'gba/Other.gba'], [tagId], [])
    )
    expect(tagged.status).toBe('done')
    const s = await screen()
    expect(s.tags[0]).toMatchObject({ name: 'Co-op', color: 'blue', count: 2 })
    expect(s.games.find((g) => g.id === 'gba/Other.gba')?.tags).toEqual([tagId])
    const text = JSON.parse((await readFile(studio())).toString('utf8'))
    expect(text.format).toBe(1)
    expect(text.games).toEqual([
      { path: 'snes/Game One.sfc', tags: [tagId] },
      { path: 'gba/Other.gba', tags: [tagId] }
    ])
  })

  it('refuses a change based on a version that is no longer the file', async () => {
    await editTags(drive(), null, (s) => createTag(s, 'Beaten', 'green'))
    const stale = await versionNow()
    await editTags(drive(), stale, (s) => createTag(s, 'Kids', 'pink'))
    const result = await editTags(drive(), stale, (s) => createTag(s, 'To play', 'orange'))
    expect(result.status).toBe('changed')
    expect((await screen()).tags.map((t) => t.name)).toEqual(['Beaten', 'Kids'])
  })

  it('renames a tag and keeps it on its games', async () => {
    await editTags(drive(), null, (s) => createTag(s, 'Co-op', 'blue'))
    const id = (await screen()).tags[0]!.id
    await editTags(drive(), await versionNow(), (s, g) => setGameTags(s, g, ['snes/Game One.sfc'], [id], []))
    const renamed = await editTags(drive(), await versionNow(), (s) => renameTag(s, id, 'Two player'))
    expect(renamed.status).toBe('done')
    const s = await screen()
    expect(s.tags[0]).toMatchObject({ name: 'Two player', count: 1 })
  })

  it('merges two tags with no duplicates on a game', async () => {
    await editTags(drive(), null, (s) => createTag(s, 'Co-op', 'blue'))
    await editTags(drive(), await versionNow(), (s) => createTag(s, 'Two player', 'teal'))
    const [coop, two] = (await screen()).tags.map((t) => t.id)
    await editTags(drive(), await versionNow(), (s, g) => setGameTags(s, g, ['snes/Game One.sfc'], [coop!, two!], []))
    const merged = await editTags(drive(), await versionNow(), (s, g) => mergeTags(s, coop!, two!, g))
    expect(merged.status).toBe('done')
    const s = await screen()
    expect(s.tags.map((t) => t.name)).toEqual(['Two player'])
    expect(s.games.find((g) => g.id === 'snes/Game One.sfc')?.tags).toEqual([two])
  })

  it('deletes a tag, reports how many games used it, and changes no game file', async () => {
    await editTags(drive(), null, (s) => createTag(s, 'To play', 'orange'))
    const id = (await screen()).tags[0]!.id
    await editTags(drive(), await versionNow(), (s, g) => setGameTags(s, g, ['snes/Game One.sfc', 'snes/Game Two.sfc'], [id], []))
    const before = await gameFileBytes()
    const removed = await editTags(drive(), await versionNow(), (s) => deleteTag(s, id))
    expect(removed.status).toBe('done')
    if (removed.status === 'done') expect(removed.ledger.title).toMatch(/from 2 games/)
    expect((await screen()).tags).toEqual([])
    expect(await gameFileBytes()).toEqual(before)
  })

  it('refuses a duplicate name, a no-op change and a tag that is not there', async () => {
    await editTags(drive(), null, (s) => createTag(s, 'Kids', 'pink'))
    const id = (await screen()).tags[0]!.id
    expect(await editTags(drive(), await versionNow(), (s) => createTag(s, 'kids', 'pink'))).toMatchObject({ status: 'refused' })
    expect(await editTags(drive(), await versionNow(), (s) => renameTag(s, id, 'Kids'))).toMatchObject({ status: 'refused' })
    expect(await editTags(drive(), await versionNow(), (s) => recolourTag(s, id, 'pink'))).toMatchObject({ status: 'refused' })
    expect(await editTags(drive(), await versionNow(), (s) => renameTag(s, 'nope', 'X'))).toMatchObject({ status: 'refused' })
  })

  it('keeps the file to 200 tags', () => {
    const s = emptyStore()
    for (let n = 0; n < MAX_TAGS; n++) expect(createTag(s, `Tag ${n}`, 'grey').ok).toBe(true)
    expect(createTag(s, 'one more', 'grey').ok).toBe(false)
  })
})

describe('undo and the previous version', () => {
  it('puts back identical bytes, and undoing again gives the save back', async () => {
    await editTags(drive(), null, (s) => createTag(s, 'Co-op', 'blue'))
    const first = await bytesOf(studio())
    const id = (await screen()).tags[0]!.id
    await editTags(drive(), await versionNow(), (s, g) => setGameTags(s, g, ['snes/Game One.sfc'], [id], []))
    const second = await bytesOf(studio())
    expect(second).not.toEqual(first)

    const back = await undoLastSave(drive(), await versionNow())
    expect(back.status).toBe('done')
    expect(await bytesOf(studio())).toEqual(first)

    const again = await undoLastSave(drive(), await versionNow())
    expect(again.status).toBe('done')
    expect(await bytesOf(studio())).toEqual(second)
  })

  it('can undo the very first save, back to an empty list', async () => {
    await editTags(drive(), null, (s) => createTag(s, 'Co-op', 'blue'))
    expect((await screen()).canUndo).toBe(true)
    const back = await undoLastSave(drive(), await versionNow())
    expect(back.status).toBe('done')
    expect((await screen()).tags).toEqual([])
  })

  it('writes no temporary files left behind', async () => {
    await editTags(drive(), null, (s) => createTag(s, 'Co-op', 'blue'))
    const names = await readdir(join(games, 'rk3326-studio'))
    expect(names.filter((n) => n.endsWith('.tmp'))).toEqual([])
    expect(names).toEqual(['tags.json'])
    expect(await readdir(join(games, '.rk3326-studio'))).toEqual(['tags-previous.json'])
  })
})

describe('damaged and newer files', () => {
  it('never overwrites a damaged file, and sets it aside only when asked', async () => {
    const damaged = '{"format":1,"tags":[{"id":"a","name":"X","color":"nope"}],"games":[]}'
    await store(damaged)
    const refused = await editTags(drive(), await versionNow(), (s) => createTag(s, 'New', 'red'))
    expect(refused.status).toBe('refused')
    expect(await bytesOf(studio())).toEqual(Buffer.from(damaged))

    const version = await versionNow()
    const moved = await setAsideDamaged(drive(), version)
    expect(moved.status).toBe('done')
    const names = await readdir(join(games, '.rk3326-studio'))
    const setAside = names.find((n) => n.startsWith('tags-set-aside-'))
    expect(setAside).toMatch(/^tags-set-aside-\d{8}-\d{6}\.json$/)
    expect(await readFile(join(games, '.rk3326-studio', setAside!), 'utf8')).toBe(damaged)
    const fresh = await screen()
    expect(fresh.file).toBe('ok')
    expect(fresh.tags).toEqual([])
  })

  it('leaves a newer-format file alone and offers nothing to change', async () => {
    const newer = '{"format":2,"tags":[],"games":[]}'
    await store(newer)
    const s = await screen()
    expect(s.file).toBe('newer')
    expect(s.fileReason).toMatch(/newer version/)
    const result = await editTags(drive(), s.version, (st) => createTag(st, 'X', 'red'))
    expect(result.status).toBe('refused')
    expect(await bytesOf(studio())).toEqual(Buffer.from(newer))
    expect((await setAsideDamaged(drive(), s.version)).status).toBe('refused')
  })

  it('refuses a tags.json that is a link, and writes nothing through it', async () => {
    const target = join(root, 'elsewhere.json')
    await writeFile(target, '{"format":1,"tags":[],"games":[]}')
    await mkdir(join(games, 'rk3326-studio'))
    try {
      await symlink(target, studio())
    } catch {
      return // Windows without link rights: nothing to test here.
    }
    const s = await screen()
    expect(s.file).toBe('unsafe')
    const result = await editTags(drive(), null, (st) => createTag(st, 'X', 'red'))
    expect(result.status).toBe('refused')
    expect((await readFile(target, 'utf8'))).toBe('{"format":1,"tags":[],"games":[]}')
  })
})

describe('missing games', () => {
  it('lists a tagged game whose file is gone, with a likely match by name', async () => {
    await editTags(drive(), null, (s) => createTag(s, 'Beaten', 'green'))
    const id = (await screen()).tags[0]!.id
    await editTags(drive(), await versionNow(), (s, g) => setGameTags(s, g, ['snes/Game One.sfc'], [id], []))
    // The game was renamed on the computer: same name, different file name.
    await rm(join(games, 'snes', 'Game One.sfc'))
    await addGame('snes', 'Game One (USA).sfc')
    const s = await screen()
    expect(s.missing.map((m) => m.id)).toEqual(['snes/Game One.sfc'])
    expect(s.missing[0]?.candidates[0]?.id).toBe('snes/Game One (USA).sfc')
    expect(s.games.find((g) => g.id === 'snes/Game One.sfc')).toBeUndefined()
  })

  it('reconnects a missing entry to the game on the card, and drops one that is not wanted', async () => {
    await editTags(drive(), null, (s) => createTag(s, 'Beaten', 'green'))
    const id = (await screen()).tags[0]!.id
    await editTags(drive(), await versionNow(), (s, g) => setGameTags(s, g, ['snes/Game One.sfc', 'snes/Game Two.sfc'], [id], []))
    await rm(join(games, 'snes', 'Game One.sfc'))
    await addGame('snes', 'Game One (USA).sfc')
    const reconnected = await editTags(drive(), await versionNow(), (s, g) =>
      reconnectGame(s, g, 'snes/Game One.sfc', 'snes/Game One (USA).sfc')
    )
    expect(reconnected.status).toBe('done')
    expect((await screen()).missing).toEqual([])

    await rm(join(games, 'snes', 'Game Two.sfc'))
    const dropped = await editTags(drive(), await versionNow(), (s, g) => dropMissing(s, g, 'snes/Game Two.sfc'))
    expect(dropped.status).toBe('done')
    const s = await screen()
    expect(s.missing).toEqual([])
    expect(s.tags[0]?.count).toBe(1)
  })

  it('matches names loosely: accents, case and punctuation do not matter', () => {
    expect(matchKey('Pokémon - Red!')).toBe(matchKey('pokemon red'))
    const game: Game = {
      id: 'gba/Pokemon Red.gba',
      consoleFolder: 'gba',
      consoleName: 'Game Boy Advance',
      fileName: 'Pokemon Red.gba',
      title: 'Pokemon Red',
      bytes: 1,
      hasSave: false
    }
    const index = [{ game, title: matchKey(game.title), file: matchKey('Pokemon Red') }]
    expect(candidatesFor('gba/Pokémon  red.gba', index)[0]?.id).toBe('gba/Pokemon Red.gba')
  })
})

describe('ten thousand games', () => {
  it('lists and tags a card with 10,000 games', async () => {
    const folder = join(games, 'snes')
    // In groups: Windows doesn't allow this many files to be open at once.
    for (let from = 0; from < 10_000; from += 200) {
      await Promise.all(
        Array.from({ length: 200 }, (_, n) => writeFile(join(folder, `Game ${String(from + n).padStart(5, '0')}.sfc`), 'x'))
      )
    }
    const first = await editTags(drive(), await versionNow(), (s) => createTag(s, 'Co-op', 'blue'))
    expect(first.status).toBe('done')
    const id = (await screen()).tags[0]!.id
    const ids = Array.from({ length: 500 }, (_, n) => `snes/Game ${String(n).padStart(5, '0')}.sfc`)
    const tagged = await editTags(drive(), await versionNow(), (s, g) => setGameTags(s, g, ids, [id], []))
    expect(tagged.status).toBe('done')
    const s = await screen()
    expect(s.games.length).toBeGreaterThanOrEqual(10_000)
    expect(s.tags[0]?.count).toBe(500)
  }, 120_000)
})

describe('likely matches', () => {
  it('does not offer a game with a very short name for every missing game', () => {
    const game = (fileName: string) => ({ id: `gba/${fileName}`, title: fileName.replace(/\.gba$/, ''), fileName, consoleName: 'Game Boy Advance' }) as Game
    const found = candidatesFor('gba/Metroid Fusion.gba', keyed([game('N.gba'), game('!!!.gba'), game('Metroid Fusion (USA).gba')]))
    expect(found.map((c) => c.id)).toEqual(['gba/Metroid Fusion (USA).gba'])
  })
})
