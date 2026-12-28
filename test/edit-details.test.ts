import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { undoChange } from '../src/core/changes'
import { applyDetails, listConsoles, listGames, parseRequest, previewDetails, readList, tidyTitle } from '../src/core/edit-details'
import type { Drive } from '../src/core/types'

let root: string
let games: string
let drive: Drive

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-details-'))
  games = join(root, 'EASYROMS')
  await mkdir(join(games, 'snes'), { recursive: true })
  drive = {
    id: 'test-card',
    name: 'Test card',
    size: 32_000_000_000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'exFAT', size: 32_000_000_000, mountPath: games }]
  }
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

const listPath = () => join(games, 'snes', 'gamelist.xml')
const read = () => readFile(listPath(), 'utf8')
const write = (text: string) => writeFile(listPath(), text, 'utf8')

/** "<tag>value" becomes "<tag>value</tag>"; a tag that already closes is kept as it is. */
function closeTag(item: string): string {
  if (item.includes('</')) return item
  const m = /^<(\w+)>(.*)$/.exec(item)
  return m ? `<${m[1]}>${m[2]}</${m[1]}>` : item
}

/** An entry as ES writes it, with the given extra tags. */
function entry(file: string, extra = '', indent = '\t\t'): string {
  return `\t<game>\n${indent}<path>./${file}</path>\n${extra
    .split('|')
    .filter(Boolean)
    .map((t) => `${indent}${closeTag(t)}\n`)
    .join('')}\t</game>\n`
}

function listOf(entries: string[], head = '<?xml version="1.0"?>\n<gameList>\n', eol = '\n'): string {
  return (head + entries.join('') + '</gameList>\n').replace(/\n/g, eol)
}

async function idsByPath(): Promise<Map<string, string>> {
  const listing = await listGames(drive, 'snes')
  if (!('games' in listing)) throw new Error('no listing')
  const text = await read()
  const parsed = readList(text)!
  const out = new Map<string, string>()
  parsed.entries.forEach((e, i) => out.set(e.path, listing.games[i]!.id))
  return out
}

describe('reading the list', () => {
  it('ignores game entries written inside comments and CDATA, once per file', () => {
    const text = '<gameList>\n<!-- <game><path>./Fake.sfc</path></game> -->\n<game><path>./Real.sfc</path><name><![CDATA[<game>]]></name></game>\n</gameList>'
    const parsed = readList(text)!
    expect(parsed.entries.map((e) => e.path)).toEqual(['Real.sfc'])
  })

  it('reports a damaged list as null, not a guess', () => {
    expect(readList('<gameList><game><path>./A.sfc</path>')).toBeNull()
    expect(readList('<gameList><game><path>./A.sfc</path></gameList>')).toBeNull()
    expect(readList('<gameList><game><path>./A.sfc</path><genre>x</game></gameList>')).toBeNull()
  })
})

describe('tidying titles', () => {
  it('removes a leading number with a separator and trailing region tags', () => {
    expect(tidyTitle('001 - Super Game (USA)')).toBe('Super Game')
    expect(tidyTitle('12. Puzzle (Europe, Japan) (En)')).toBe('Puzzle')
    expect(tidyTitle('Alpha (Rev 1) (USA)')).toBe('Alpha (Rev 1)')
  })

  it('keeps titles that start with a number that is part of the name', () => {
    expect(tidyTitle('3 Ninjas Kick Back')).toBe('3 Ninjas Kick Back')
    expect(tidyTitle('1942 (Japan)')).toBe('1942')
    expect(tidyTitle('(USA)')).toBe('(USA)')
  })
})

describe('checking the request', () => {
  const base = { folder: 'snes', ids: ['0123456789abcdef'], version: 'a'.repeat(64) }
  it('accepts a console, ids and choices', () => {
    expect(parseRequest({ ...base, changes: { genre: { mode: 'set', value: 'Action' } } }).ok).toBe(true)
  })
  it('refuses paths, bad ids, bad years, bad players and nothing to change', () => {
    expect(parseRequest({ ...base, folder: '../snes', changes: { genre: { mode: 'set', value: 'A' } } }).ok).toBe(false)
    expect(parseRequest({ ...base, folder: 'nope', changes: { genre: { mode: 'set', value: 'A' } } }).ok).toBe(false)
    expect(parseRequest({ ...base, ids: ['/etc/passwd'], changes: { genre: { mode: 'set', value: 'A' } } }).ok).toBe(false)
    expect(parseRequest({ ...base, changes: { year: { mode: 'set', value: '1800' } } }).ok).toBe(false)
    expect(parseRequest({ ...base, changes: { year: { mode: 'set', value: '95' } } }).ok).toBe(false)
    expect(parseRequest({ ...base, changes: { players: { mode: 'set', value: '0' } } }).ok).toBe(false)
    expect(parseRequest({ ...base, changes: { genre: { mode: 'set', value: 'A\u0007B' } } }).ok).toBe(false)
    expect(parseRequest({ ...base, changes: {} }).ok).toBe(false)
    expect(parseRequest({ ...base, changes: { genre: { mode: 'set', value: '   ' } } }).ok).toBe(false)
  })
})

describe('listing and previewing', () => {
  it('lists consoles and games with their shown values and no paths', async () => {
    await write(listOf([entry('Zelda.sfc', '<name>The Legend|<genre>Action|<players>1|<releasedate>19910821T000000'), entry('Mario.sfc')]))
    const consoles = await listConsoles(drive)
    expect(consoles.consoles.find((c) => c.folder === 'snes')).toMatchObject({ games: 2, damaged: false })
    const listing = await listGames(drive, 'snes')
    expect(listing).toMatchObject({ damaged: false, games: [{ title: 'The Legend', genre: 'Action', players: '1', year: '1991' }, { title: 'Mario', genre: '', players: '', year: '' }] })
    expect(JSON.stringify(listing)).not.toContain('Zelda')
  })

  it('shows before and after for each game and the total, and changes nothing', async () => {
    const original = listOf([entry('A.sfc', '<genre>Old'), entry('B.sfc', '<genre>Old')])
    await write(original)
    const listing = await listGames(drive, 'snes')
    if (!('games' in listing)) throw new Error('no listing')
    const preview = await previewDetails(drive, { folder: 'snes', ids: [listing.games[0]!.id], changes: { genre: { mode: 'set', value: 'Action' } }, version: listing.version })
    expect(preview).toMatchObject({ games: 1, fields: 1, rows: [{ genre: { before: 'Old', after: 'Action' }, changed: true }] })
    expect(await read()).toBe(original)
  })
})

describe('applying', () => {
  it('sets a genre on 20 ticked games and no others, keeps every other byte, and undoes to identical files', async () => {
    const entries = Array.from({ length: 25 }, (_, i) => entry(`G${i}.sfc`, `<genre>Old ${i}|<playcount>3`))
    const original = listOf(entries, '\uFEFF<?xml version="1.0"?>\r\n<!-- keep me -->\r\n<gameList>\r\n', '\r\n')
    await write(original)
    const ids = await idsByPath()
    const picked = Array.from({ length: 20 }, (_, i) => ids.get(`G${i}.sfc`)!)
    const listing = await listGames(drive, 'snes')
    if (!('games' in listing)) throw new Error('no listing')
    const request = { folder: 'snes', ids: picked, changes: { genre: { mode: 'set', value: 'Action & <Puzzle>' } }, version: listing.version }

    const preview = await previewDetails(drive, request)
    expect(preview).toMatchObject({ games: 20, fields: 20 })

    const outcome = await applyDetails(drive, request)
    expect(outcome).toMatchObject({ status: 'done', games: 20, fields: 20 })
    const expected = original.replace(/<genre>Old (\d+)<\/genre>/g, (m, n) => (Number(n) < 20 ? '<genre>Action &amp; &lt;Puzzle&gt;</genre>' : m))
    expect(await read()).toBe(expected)
    const back = readList(await read())!
    expect(back.entries[3]!.children.find((c) => c.name === 'genre')!.value).toBe('Action & <Puzzle>')

    const undone = await undoChange(drive, (outcome as { changeId: string }).changeId)
    expect(undone.status).toBe('done')
    expect(await read()).toBe(original)
  })

  it('adds a missing tag, keeps the indent, and changes a year but keeps the month and day', async () => {
    const original = listOf([entry('A.sfc', '<releasedate>19950312T000000', '\t\t'), entry('B.sfc', '', '  ')], '<gameList>\n', '\n')
    await write(original)
    const listing = await listGames(drive, 'snes')
    if (!('games' in listing)) throw new Error('no listing')
    const ids = await idsByPath()
    const outcome = await applyDetails(drive, {
      folder: 'snes',
      ids: [ids.get('A.sfc')!, ids.get('B.sfc')!],
      changes: { players: { mode: 'set', value: '2' }, year: { mode: 'set', value: '1996' } },
      version: listing.version
    })
    expect(outcome.status).toBe('done')
    const text = await read()
    expect(text).toContain('\t\t<releasedate>19960312T000000</releasedate>')
    expect(text).toContain('\t\t<players>2</players>')
    expect(text).toContain('  <players>2</players>\n')
    expect(text).toContain('  <releasedate>19960101T000000</releasedate>')
  })

  it('tidies shown titles only, and never touches the file name', async () => {
    await write(listOf([entry('001 - Super Game (USA).sfc', '<name>001 - Super Game (USA)'), entry('Other (Europe).sfc')]))
    const listing = await listGames(drive, 'snes')
    if (!('games' in listing)) throw new Error('no listing')
    const ids = await idsByPath()
    const outcome = await applyDetails(drive, {
      folder: 'snes',
      ids: [ids.get('001 - Super Game (USA).sfc')!, ids.get('Other (Europe).sfc')!],
      changes: { tidy: true },
      version: listing.version
    })
    expect(outcome.status).toBe('done')
    const text = await read()
    expect(text).toContain('<name>Super Game</name>')
    expect(text).toContain('<path>./001 - Super Game (USA).sfc</path>')
    expect(text).toContain('<name>Other</name>')
    expect(text).toContain('<path>./Other (Europe).sfc</path>')
    expect((await readdir(join(games, 'snes'))).sort()).toEqual(['gamelist.xml'])
  })

  it('refuses when the card changed since the preview, and writes nothing', async () => {
    const original = listOf([entry('A.sfc')])
    await write(original)
    const listing = await listGames(drive, 'snes')
    if (!('games' in listing)) throw new Error('no listing')
    const ids = await idsByPath()
    await write(original.replace('</gameList>', '<!-- later --></gameList>'))
    const after = await read()
    expect(await applyDetails(drive, { folder: 'snes', ids: [ids.get('A.sfc')!], changes: { genre: { mode: 'set', value: 'X' } }, version: listing.version })).toEqual({ status: 'changed' })
    expect(await read()).toBe(after)
  })

  it('leaves a damaged list alone', async () => {
    const damaged = '<gameList><game><path>./A.sfc</path><genre>x</game></gameList>'
    await write(damaged)
    const listing = await listGames(drive, 'snes')
    expect(listing).toMatchObject({ damaged: true, games: [] })
    expect(await applyDetails(drive, { folder: 'snes', ids: ['0123456789abcdef'], changes: { genre: { mode: 'set', value: 'X' } }, version: 'a'.repeat(64) })).toEqual({ status: 'changed' })
    expect(await read()).toBe(damaged)
  })

  it('leaves a list that is not valid UTF-8 alone', async () => {
    const bytes = Buffer.from('<gameList><game><path>./A.sfc</path></game></gameList>\xff', 'latin1')
    await writeFile(listPath(), bytes)
    expect(await listGames(drive, 'snes')).toMatchObject({ damaged: true })
    expect(await readFile(listPath())).toEqual(bytes)
  })

  it('handles 10,000 games without a problem', async () => {
    const entries = Array.from({ length: 10_000 }, (_, i) => entry(`Game ${i}.sfc`, `<name>Game ${i}`))
    await write(listOf(entries))
    const started = Date.now()
    const listing = await listGames(drive, 'snes')
    if (!('games' in listing)) throw new Error('no listing')
    expect(listing.games).toHaveLength(10_000)
    const ids = listing.games.slice(0, 5000).map((g) => g.id)
    const outcome = await applyDetails(drive, { folder: 'snes', ids, changes: { genre: { mode: 'set', value: 'Action' } }, version: listing.version })
    expect(outcome).toMatchObject({ status: 'done', games: 5000 })
    expect((await read()).match(/<genre>Action<\/genre>/g)).toHaveLength(5000)
    expect(Date.now() - started).toBeLessThan(60_000)
  }, 120_000)
})

describe('awkward titles', () => {
  it('keeps 007 when tidying, and still removes list numbers', () => {
    expect(tidyTitle('007 - Nightfire (USA)')).toBe('007 - Nightfire')
    expect(tidyTitle('012 - Alpha (USA)')).toBe('Alpha')
    expect(tidyTitle('1942')).toBe('1942')
  })

  it('reads a list that holds an impossible character code', () => {
    const list = readList('<gameList><game><path>./a.nes</path><name>A &#99999999; &#xFFFFFFF; &#x27;B</name></game></gameList>')
    expect(list?.entries[0]?.children[1]?.value).toBe("A &#99999999; &#xFFFFFFF; 'B")
  })
})

describe('stars, favourites, hidden and three choices', () => {
  it('shows stars from 0 to 5 and writes 0 to 1, and refuses out-of-range stars without writing', async () => {
    const original = listOf([entry('A.sfc', '<rating>0.7'), entry('B.sfc', '')])
    await write(original)
    const listing = await listGames(drive, 'snes')
    if (!('games' in listing)) throw new Error('no listing')
    expect(listing.games.find((g) => g.title === 'A')?.rating).toBe('3.5')
    const ids = await idsByPath()
    const bad = await applyDetails(drive, {
      folder: 'snes',
      ids: [ids.get('A.sfc')!],
      changes: { rating: { mode: 'set', value: '6' } },
      version: listing.version
    })
    expect(bad).toMatchObject({ status: 'failed' })
    expect(bad).toMatchObject({ reason: expect.stringContaining('Rating must be from 0 to 5') })
    expect(await read()).toBe(original)
    const outcome = await applyDetails(drive, {
      folder: 'snes',
      ids: [ids.get('B.sfc')!],
      changes: { rating: { mode: 'set', value: '4' } },
      version: listing.version
    })
    expect(outcome.status).toBe('done')
    expect(await read()).toContain('<rating>0.8</rating>')
  })

  it('marks favourites and hides games, and shows them to the person as yes or no', async () => {
    const original = listOf([entry('A.sfc', '<favorite>false|<hidden>true'), entry('B.sfc', '')])
    await write(original)
    const listing = await listGames(drive, 'snes')
    if (!('games' in listing)) throw new Error('no listing')
    const ids = await idsByPath()
    const outcome = await applyDetails(drive, {
      folder: 'snes',
      ids: [ids.get('A.sfc')!, ids.get('B.sfc')!],
      changes: { favourite: 'set', hidden: 'clear' },
      version: listing.version
    })
    expect(outcome.status).toBe('done')
    const text = await read()
    expect(text).toContain('<favorite>true</favorite>')
    expect(text).toContain('<hidden>false</hidden>')
    expect(text).not.toContain('<hidden>true</hidden>')
  })

  it('leaves a detail alone when it is not chosen, sets it, or clears it, all in one change', async () => {
    const original = listOf([entry('A.sfc', '<genre>Old|<players>4'), entry('B.sfc', '<genre>Old|<players>4')])
    await write(original)
    const listing = await listGames(drive, 'snes')
    if (!('games' in listing)) throw new Error('no listing')
    const ids = await idsByPath()
    const outcome = await applyDetails(drive, {
      folder: 'snes',
      ids: [ids.get('A.sfc')!, ids.get('B.sfc')!],
      changes: { genre: { mode: 'clear' }, players: { mode: 'set', value: '2' } },
      version: listing.version
    })
    expect(outcome.status).toBe('done')
    const text = await read()
    expect(text).toContain('<genre></genre>')
    expect(text).toContain('<players>2</players>')
    expect(text).not.toContain('Old')
  })

  it('refuses a request that asks for nothing, and a clear on the title', () => {
    expect(parseRequest({ folder: 'snes', ids: ['0123456789abcdef'], changes: {}, version: 'a'.repeat(64) }).ok).toBe(false)
    expect(parseRequest({ folder: 'snes', ids: ['0123456789abcdef'], changes: { rating: { mode: 'set', value: '5.5' } }, version: 'a'.repeat(64) }).ok).toBe(false)
    expect(parseRequest({ folder: 'snes', ids: ['0123456789abcdef'], changes: { favourite: 'toggle' }, version: 'a'.repeat(64) }).ok).toBe(false)
  })

  it('gives the same file name on two consoles different ids, so they are never mixed up', async () => {
    await mkdir(join(games, 'nes'), { recursive: true })
    await writeFile(join(games, 'snes', 'gamelist.xml'), listOf([entry('Same.zip')]), 'utf8')
    await writeFile(join(games, 'nes', 'gamelist.xml'), listOf([entry('Same.zip', '<genre>Nes')]), 'utf8')
    const snes = await listGames(drive, 'snes')
    const nes = await listGames(drive, 'nes')
    if (!('games' in snes) || !('games' in nes)) throw new Error('no listing')
    expect(snes.games[0]!.id).not.toBe(nes.games[0]!.id)
    const outcome = await applyDetails(drive, {
      folder: 'nes',
      ids: [snes.games[0]!.id],
      changes: { favourite: 'set' },
      version: nes.version
    })
    expect(outcome.status).not.toBe('done')
    expect(await readFile(join(games, 'snes', 'gamelist.xml'), 'utf8')).not.toContain('favorite')
  })
})
