import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  createTag,
  deleteTag,
  editTags,
  parseTagFile,
  readTagScreen,
  setGameTags,
  undoLastSave,
  type TagStore
} from '../src/core/game-tags'
import {
  addRule,
  applyRules,
  checkRule,
  cleanRuleInput,
  deleteRule,
  readDetailIndex,
  ruleOptions,
  runAllRules,
  type DetailIndex
} from '../src/core/tag-rules'
import { regionsOf } from '../src/core/region-names'
import type { Drive, Game } from '../src/core/types'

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

async function addGame(folder: string, file: string): Promise<void> {
  await mkdir(join(games, folder), { recursive: true })
  await writeFile(join(games, folder, file), 'ROMDATA')
}

async function gamelist(folder: string, text: string): Promise<void> {
  await mkdir(join(games, folder), { recursive: true })
  await writeFile(join(games, folder, 'gamelist.xml'), text)
}

function studioFile(): string {
  return join(games, 'rk3326-studio', 'tags.json')
}

async function versionNow(): Promise<string | null> {
  return (await readTagScreen(drive())).version
}

async function currentStore(): Promise<TagStore> {
  const parsed = parseTagFile(await readFile(studioFile()).catch(() => Buffer.from('{"format":1,"tags":[],"games":[]}')))
  if (parsed.kind !== 'ok') throw new Error('test file is not readable')
  return parsed.store
}

async function tagId(name: string): Promise<string> {
  const store = await currentStore()
  const tag = store.tags.find((t) => t.name === name)
  if (!tag) throw new Error(`no tag ${name}`)
  return tag.id
}

async function makeTag(name: string): Promise<void> {
  const result = await editTags(drive(), await versionNow(), (store) => createTag(store, name, 'blue'))
  expect(result.status).toBe('done')
}

/** Previews and saves a rule the way the tool does. Returns the number of games it tagged. */
async function saveRule(tag: string, field: 'console' | 'genre' | 'region' | 'players' | 'year', value: string): Promise<number> {
  const details = await readDetailIndex(drive())
  let changed = -1
  const result = await editTags(drive(), await versionNow(), (store, gamesMap) => {
    const clean = cleanRuleInput({ field, value }, [...gamesMap.values()])
    if (!clean.ok) return { ok: false, reason: clean.reason }
    const made = addRule(store, gamesMap, details, { tagId: tag, field: clean.field, value: clean.value })
    changed = made.report?.changed.length ?? -1
    return made.result
  })
  expect(result.status).toBe('done')
  return changed
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'tag-rules-'))
  games = join(root, 'roms')
  await mkdir(games)
  await addGame('snes', 'Game One (USA).sfc')
  await addGame('snes', 'Game Two (Japan).sfc')
  await addGame('gba', 'Other (Europe).gba')
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('regions in file names', () => {
  it.each([
    ['Game (USA, Europe).sfc', ['Europe', 'USA']],
    ['Game (Japan) (Rev 1).sfc', ['Japan']],
    ['Game (usa).sfc', ['USA']],
    ['Game.sfc', []],
    ['Game (Unknown).sfc', []],
    ['Game (Hack).sfc', []]
  ])('reads %s', (name, expected) => {
    expect(regionsOf(name)).toEqual(expected)
  })
})

describe('rules add tags, exactly where they match', () => {
  it('a console rule tags exactly the games in that console, and the preview count is the same', async () => {
    await makeTag('GBA')
    const tag = await tagId('GBA')
    const count = await saveRule(tag, 'console', 'gba')
    expect(count).toBe(1)
    const store = await currentStore()
    expect(store.games.map((g) => g.path)).toEqual(['gba/Other (Europe).gba'])
    expect(store.games[0]?.fromRule).toEqual([tag])
    expect(store.rules).toHaveLength(1)
  })

  it('a region rule reads the name, and games with no region are not matched', async () => {
    await makeTag('Europe')
    const tag = await tagId('Europe')
    const count = await saveRule(tag, 'region', 'Europe')
    expect(count).toBe(1)
    const details = await readDetailIndex(drive())
    const options = ruleOptions(
      [
        { id: 'snes/Game One (USA).sfc', fileName: 'Game One (USA).sfc', consoleFolder: 'snes' },
        { id: 'snes/Plain.sfc', fileName: 'Plain.sfc', consoleFolder: 'snes' }
      ],
      details
    )
    expect(options.region.lacking).toBe(1)
  })

  it('a genre rule is a "contains" match and says how many games have no genre', async () => {
    await gamelist(
      'snes',
      '<gameList><game><path>./Game One (USA).sfc</path><genre>Role playing game (RPG)</genre></game>' +
        '<game><path>./Game Two (Japan).sfc</path><genre></genre></game></gameList>'
    )
    await makeTag('RPG')
    const tag = await tagId('RPG')
    const count = await saveRule(tag, 'genre', 'rpg')
    expect(count).toBe(1)
    const details = await readDetailIndex(drive())
    const options = ruleOptions(
      [
        { id: 'snes/Game One (USA).sfc', fileName: 'Game One (USA).sfc', consoleFolder: 'snes' },
        { id: 'snes/Game Two (Japan).sfc', fileName: 'Game Two (Japan).sfc', consoleFolder: 'snes' },
        { id: 'gba/Other (Europe).gba', fileName: 'Other (Europe).gba', consoleFolder: 'gba' }
      ],
      details
    )
    // Game Two has an empty genre and the gba folder has no gamelist: both lack a genre.
    expect(options.genre.lacking).toBe(2)
    expect(options.genre.values).toEqual([{ value: 'Role playing game (RPG)', count: 1 }])
  })

  it('a damaged gamelist.xml is "could not read", not "no genre"', async () => {
    await gamelist('snes', '<gameList><game><path>./Game One (USA).sfc</path>')
    const details = await readDetailIndex(drive())
    const snes: Game = { id: 'snes/Game One (USA).sfc', fileName: 'Game One (USA).sfc', consoleFolder: 'snes', consoleName: 'SNES', title: 'x', bytes: 1, hasSave: false }
    expect(details.unreadable.has('snes')).toBe(true)
    expect(checkRule({ tagId: 't', field: 'genre', value: 'rpg' }, snes, details)).toBe('unreadable')
  })

  it('a rule the window sends with a value that is not on the list is refused', () => {
    expect(cleanRuleInput({ field: 'console', value: 'nes' }, [{ id: 'snes/A.sfc', fileName: 'A.sfc', consoleFolder: 'snes' }]).ok).toBe(false)
    expect(cleanRuleInput({ field: 'region', value: 'Mars' }, []).ok).toBe(false)
    expect(cleanRuleInput({ field: 'genre', value: '!!!' }, []).ok).toBe(false)
    expect(cleanRuleInput({ field: 'year', value: '19' }, []).ok).toBe(false)
    expect(cleanRuleInput({ field: 'mood', value: 'x' }, []).ok).toBe(false)
  })
})

describe('re-running keeps what the owner did by hand', () => {
  it('a tag taken off by hand is not put back, and a new game is tagged', async () => {
    await makeTag('Snes')
    const tag = await tagId('Snes')
    expect(await saveRule(tag, 'console', 'snes')).toBe(2)

    const one = 'snes/Game One (USA).sfc'
    const off = await editTags(drive(), await versionNow(), (store, gamesMap) => setGameTags(store, gamesMap, [one], [], [tag]))
    expect(off.status).toBe('done')
    await addGame('snes', 'New Game.sfc')

    const details = await readDetailIndex(drive())
    const result = await editTags(drive(), await versionNow(), (store, gamesMap) => {
      const made = runAllRules(store, gamesMap, details)
      return made.result
    })
    expect(result.status).toBe('done')
    const store = await currentStore()
    const tagged = store.games.filter((g) => g.tags.includes(tag)).map((g) => g.path).sort()
    expect(tagged).toEqual(['snes/Game Two (Japan).sfc', 'snes/New Game.sfc'])
    expect(store.games.find((g) => g.path === one)?.off).toEqual([tag])
  })

  it('a tag the owner puts back by hand is theirs: the rule mark goes, and the tag stays', async () => {
    await makeTag('Kids')
    const tag = await tagId('Kids')
    await saveRule(tag, 'console', 'gba')
    const one = 'gba/Other (Europe).gba'
    await editTags(drive(), await versionNow(), (s, gamesMap) => setGameTags(s, gamesMap, [one], [], [tag]))
    await editTags(drive(), await versionNow(), (s, gamesMap) => setGameTags(s, gamesMap, [one], [tag], []))
    const store = await currentStore()
    const entry = store.games.find((g) => g.path === one)
    expect(entry?.tags).toEqual([tag])
    expect(entry?.fromRule).toEqual([])
    expect(entry?.off).toEqual([])
  })

  it('running rules adds only: a game tagged by hand is left alone', async () => {
    await makeTag('Co-op')
    const tag = await tagId('Co-op')
    const manual = await editTags(drive(), await versionNow(), (store, gamesMap) => setGameTags(store, gamesMap, ['snes/Game One (USA).sfc'], [tag], []))
    expect(manual.status).toBe('done')
    await saveRule(tag, 'region', 'USA')
    const store = await currentStore()
    expect(store.games.find((g) => g.path === 'snes/Game One (USA).sfc')?.fromRule).toEqual([])
  })

  it('a rule that is deleted leaves its tags on the games', async () => {
    await makeTag('Snes')
    const tag = await tagId('Snes')
    await saveRule(tag, 'console', 'snes')
    const store = await currentStore()
    const ruleId = store.rules[0]!.id
    const result = await editTags(drive(), await versionNow(), (s) => deleteRule(s, ruleId))
    expect(result.status).toBe('done')
    const after = await currentStore()
    expect(after.rules).toHaveLength(0)
    expect(after.games.filter((g) => g.tags.includes(tag))).toHaveLength(2)
  })
})

describe('one undo for a whole rule', () => {
  it('undo gives back the identical file from before the save', async () => {
    await makeTag('GBA')
    const before = await readFile(studioFile())
    const tag = await tagId('GBA')
    await saveRule(tag, 'console', 'gba')
    const undone = await undoLastSave(drive(), await versionNow())
    expect(undone.status).toBe('done')
    expect((await readFile(studioFile())).equals(before)).toBe(true)
  })

  it('a card with no rules and no hand-made marks is written exactly as before', async () => {
    await makeTag('Plain')
    const tag = await tagId('Plain')
    await editTags(drive(), await versionNow(), (s, gamesMap) => setGameTags(s, gamesMap, ['snes/Game One (USA).sfc'], [tag], []))
    const text = await readFile(studioFile(), 'utf8')
    expect(text).not.toContain('fromRule')
    expect(text).not.toContain('"off"')
    expect(text).not.toContain('"rules"')
  })
})

describe('reading rules from the file', () => {
  it('keeps rules and marks, and drops a rule that uses a tag not in the file, with a note', () => {
    const text = JSON.stringify({
      format: 1,
      tags: [{ id: 'a1', name: 'Co-op', color: 'blue' }],
      games: [{ path: 'snes/Game One (USA).sfc', tags: ['a1'], fromRule: ['a1'], off: [] }],
      rules: [
        { id: 'r1', tagId: 'a1', field: 'console', value: 'snes' },
        { id: 'r2', tagId: 'gone', field: 'console', value: 'gba' }
      ]
    })
    const parsed = parseTagFile(Buffer.from(text))
    expect(parsed.kind).toBe('ok')
    if (parsed.kind !== 'ok') return
    expect(parsed.store.rules.map((r) => r.id)).toEqual(['r1'])
    expect(parsed.store.games[0]?.fromRule).toEqual(['a1'])
    expect(parsed.notes.join(' ')).toMatch(/rule/)
  })

  it.each([
    ['an unknown field', { id: 'r1', tagId: 'a1', field: 'mood', value: 'x' }],
    ['an empty value', { id: 'r1', tagId: 'a1', field: 'console', value: '' }],
    ['a value with a line break', { id: 'r1', tagId: 'a1', field: 'genre', value: 'a\nb' }],
    ['a bad id', { id: 'R 1', tagId: 'a1', field: 'console', value: 'snes' }]
  ])('a damaged rule (%s) makes the file damaged, not silently fixed', (_, rule) => {
    const parsed = parseTagFile(Buffer.from(JSON.stringify({ format: 1, tags: [{ id: 'a1', name: 'X', color: 'red' }], games: [], rules: [rule] })))
    expect(parsed.kind).toBe('damaged')
  })
})

describe('deleting or merging a tag keeps the rules and marks right', () => {
  it('deleting a tag removes the rules that give it', async () => {
    await makeTag('Snes')
    const tag = await tagId('Snes')
    await saveRule(tag, 'console', 'snes')
    const result = await editTags(drive(), await versionNow(), (s) => deleteTag(s, tag))
    expect(result.status).toBe('done')
    expect((await currentStore()).rules).toHaveLength(0)
  })
})

describe('scale and the rule check itself', () => {
  it('handles 10,000 games in one run, and tags only the ones that match', () => {
    const store: TagStore = { tags: [{ id: 't1', name: 'X', color: 'red', extra: {} }], games: [], rules: [], extra: {} }
    const gamesMap = new Map<string, Game>()
    const details: DetailIndex = { byId: new Map(), unreadable: new Set() }
    for (let i = 0; i < 10_000; i++) {
      const folder = i % 2 === 0 ? 'snes' : 'gba'
      const game: Game = { id: `${folder}/G${i}.x`, consoleFolder: folder, consoleName: folder, fileName: `G${i}.x`, title: 'G', bytes: 1, hasSave: false }
      gamesMap.set(game.id, game)
    }
    const report = applyRules(store, gamesMap, details, [{ tagId: 't1', field: 'console', value: 'snes' }])
    expect(report.changed).toHaveLength(5000)
    expect(store.games).toHaveLength(5000)
  }, 60_000)
})
