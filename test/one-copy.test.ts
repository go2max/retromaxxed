import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crc32 } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { applyPlan, listChanges, newChangeGroup, planSetAsideWithSaves, undoGroup } from '../src/core/changes'
import { copiesOnList, hashesOfFile, listCheck } from '../src/core/copy-list-match'
import { saveFollowFor } from '../src/core/copy-save-check'
import { candidatesOnCard } from '../src/core/duplicate-content'
import { copyFacts, extrasOf, findDuplicates } from '../src/core/duplicates'
import type { ChecksumList } from '../src/core/checksum-lists'
import type { Drive, Game } from '../src/core/types'

const NAMES: Record<string, string> = { gb: 'Game Boy', gba: 'Game Boy Advance', psx: 'PlayStation' }

function game(consoleFolder: string, fileName: string, hasSave = false, bytes = 1): Game {
  return {
    id: `${consoleFolder}/${fileName}`,
    consoleFolder,
    consoleName: NAMES[consoleFolder] ?? consoleFolder,
    fileName,
    title: fileName.replace(/\.[^.]+$/, ''),
    bytes,
    hasSave
  }
}

describe('which copy is suggested, and why', () => {
  it('suggests the copy that matches the checksum list the person gave, with that reason', () => {
    const games = [game('gb', 'Tetra (USA).gb'), game('gb', 'Tetra (Japan).gb')]
    const groups = findDuplicates(games, undefined, new Set(['gb/Tetra (Japan).gb']))
    expect(groups[0]!.copies[0]!.game.fileName).toBe('Tetra (Japan).gb')
    expect(groups[0]!.keepReason).toBe('It matches an entry in the checksum list you gave.')
  })

  it('suggests the newer revision, and says so', () => {
    const groups = findDuplicates([game('gb', 'Tetra (USA) (Rev 1).gb'), game('gb', 'Tetra (USA) (Rev 2).gb')])
    expect(groups[0]!.copies[0]!.game.fileName).toBe('Tetra (USA) (Rev 2).gb')
    expect(groups[0]!.keepReason).toBe('It is a newer revision of the game.')
  })

  it('suggests the region the person chose, and says so', () => {
    const groups = findDuplicates([game('gb', 'Tetra (USA).gb'), game('gb', 'Tetra (Europe).gb')], 'Europe')
    expect(groups[0]!.copies[0]!.game.fileName).toBe('Tetra (Europe).gb')
    expect(groups[0]!.keepReason).toBe('It is from Europe, the region you prefer.')
  })

  it('asks when no reason tells the copies apart: the app does not prefer a region on its own', () => {
    const games = [game('gb', 'Tetra (USA).gb'), game('gb', 'Tetra (Europe).gb')]
    const group = findDuplicates(games)[0]!
    expect(group.copies.some((c) => c.suggestedKeep)).toBe(false)
    expect(group.keepReason).toMatch(/Couldn.t tell which copy to keep/)
    expect(extrasOf(group)).toEqual([])
  })

  it('a checksum list match outranks a newer revision', () => {
    const games = [game('gb', 'Tetra (USA) (Rev 2).gb'), game('gb', 'Tetra (USA) (Rev 1).gb')]
    const groups = findDuplicates(games, undefined, new Set(['gb/Tetra (USA) (Rev 1).gb']))
    expect(groups[0]!.copies[0]!.game.fileName).toBe('Tetra (USA) (Rev 1).gb')
  })
})

describe('what a search shows beside each copy', () => {
  const now = Date.UTC(2026, 11, 29)
  const group = findDuplicates([game('gba', 'Alpha (USA) (Rev 2).gba', true), game('gba', 'Alpha (USA).gba')])[0]!

  it('shows console, revision, save and a trusted last-played date', () => {
    const when = Date.UTC(2026, 11, 1)
    const facts = copyFacts(group, new Map([['gba/Alpha (USA) (Rev 2).gba', when]]), now)
    expect(facts[0]).toEqual({ id: 'gba/Alpha (USA) (Rev 2).gba', console: 'Game Boy Advance', version: 'Revision 2', hasSave: true, lastPlayed: when })
    expect(facts[1]).toEqual({ id: 'gba/Alpha (USA).gba', console: 'Game Boy Advance', version: null, hasSave: false, lastPlayed: null })
  })

  it('does not show a last-played date that the clock could not have written', () => {
    const epoch = copyFacts(group, new Map([['gba/Alpha (USA) (Rev 2).gba', 0]]), now)
    const future = copyFacts(group, new Map([['gba/Alpha (USA) (Rev 2).gba', now + 30 * 86_400_000]]), now)
    expect(epoch[0]!.lastPlayed).toBeNull()
    expect(future[0]!.lastPlayed).toBeNull()
  })
})

describe('the checksum list check on real files', () => {
  let dir: string
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'one-copy-list-'))
  })
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('matches a copy by its CRC, size, MD5 and SHA-1, and not a copy with different bytes or a damaged size', async () => {
    const good = Buffer.from('the good dump bytes')
    const other = Buffer.from('a different copy!!')
    await writeFile(join(dir, 'Tetra (Japan).gb'), good)
    await writeFile(join(dir, 'Tetra (USA).gb'), other)
    const md5 = createHash('md5').update(good).digest('hex')
    const sha1 = createHash('sha1').update(good).digest('hex')
    const crc = (crc32(good) >>> 0).toString(16).padStart(8, '0')
    const entry = { game: 'Tetra', rom: 'Tetra (Japan).gb', size: good.length, crc, md5, sha1 }
    const list: ChecksumList = {
      format: 'logiqx',
      header: { name: 'test', description: '', version: '1', date: '' },
      entries: [entry],
      bySha1: new Map([[sha1, [entry]]]),
      byMd5: new Map([[md5, [entry]]]),
      byCrcSize: new Map([[`${crc}:${good.length}`, [entry]]])
    }
    const candidates = [
      { id: 'gb/Tetra (Japan).gb', bytes: good.length, path: join(dir, 'Tetra (Japan).gb') },
      { id: 'gb/Tetra (USA).gb', bytes: other.length, path: join(dir, 'Tetra (USA).gb') }
    ]
    expect([...(await copiesOnList(list, candidates))]).toEqual(['gb/Tetra (Japan).gb'])
    // A damaged list size: the same bytes no longer agree with the entry.
    const damaged = { ...list, entries: [{ ...entry, size: 3 }] }
    expect([...(await copiesOnList(damaged, candidates))]).toEqual([])
    const hashes = await hashesOfFile(join(dir, 'Tetra (Japan).gb'))
    expect(hashes).toEqual({ size: good.length, crc, md5, sha1 })
  })

  it('does not read a copy whose size no list entry has', async () => {
    await writeFile(join(dir, 'Big.gb'), Buffer.alloc(10))
    const list: ChecksumList = {
      format: 'logiqx',
      header: { name: 'test', description: '', version: '1', date: '' },
      entries: [],
      bySha1: new Map(),
      byMd5: new Map(),
      byCrcSize: new Map()
    }
    // A path that does not exist would throw if it were read: no entry means no read, so no error and no match.
    const missing = [{ id: 'gb/Big.gb', bytes: 5, path: join(dir, 'does-not-exist.gb') }]
    expect([...(await copiesOnList(list, missing))]).toEqual([])
  })
})

describe('when a save may follow its copy', () => {
  it('moves a battery save to the kept copy name when save-place judges it fits there', () => {
    expect(saveFollowFor('gb', 'Tetra (USA).sav', 8192, 'Tetra (USA).gb', 'Tetra (Europe).gb')).toEqual({ ok: true, newName: 'Tetra (Europe).sav' })
    expect(saveFollowFor('gba', 'Alpha (USA).srm', 8192, 'Alpha (USA).gba', 'Alpha (Europe).gba')).toEqual({ ok: true, newName: 'Alpha (Europe).srm' })
  })

  it('refuses a save whose size the save-place rules say this console does not use', () => {
    const judged = saveFollowFor('gba', 'Alpha (USA).srm', 100, 'Alpha (USA).gba', 'Alpha (Europe).gba')
    expect(judged.ok).toBe(false)
  })

  it('answers no for other extensions, names that are not the copy, and unsafe names', () => {
    expect(saveFollowFor('gb', 'Tetra (USA).state', 8192, 'Tetra (USA).gb', 'Tetra (Europe).gb').ok).toBe(false)
    expect(saveFollowFor('gb', 'Other.sav', 8192, 'Tetra (USA).gb', 'Tetra (Europe).gb').ok).toBe(false)
    expect(saveFollowFor('gb', 'Tetra (USA).sav', 8192, 'Tetra (USA).gb', 'a/b.gb').ok).toBe(false)
  })
})

describe('moving a save with a set-aside copy, on a card', () => {
  let root: string
  let games: string
  let drive: Drive
  const STUDIO = '.rk3326-studio'

  async function put(rel: string, content: string): Promise<void> {
    const abs = join(games, ...rel.split('/'))
    await mkdir(join(abs, '..'), { recursive: true })
    await writeFile(abs, content)
    await utimes(abs, 1_600_000_000, 1_600_000_000)
  }

  /** Every file outside the studio folder: name to bytes. */
  async function filesOutside(dir = games, rel = ''): Promise<Map<string, string>> {
    const out = new Map<string, string>()
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name
      if (childRel === STUDIO) continue
      if (entry.isDirectory()) {
        for (const [k, v] of await filesOutside(join(dir, entry.name), childRel)) out.set(k, v)
      } else {
        out.set(childRel, (await readFile(join(dir, entry.name))).toString('hex'))
      }
    }
    return out
  }

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'one-copy-card-'))
    games = join(root, 'EASYROMS')
    await mkdir(games, { recursive: true })
    drive = {
      id: 'test-card',
      name: 'Test card',
      size: 32_000_000_000,
      bus: 'usb',
      removable: true,
      system: false,
      partitions: [{ label: 'EASYROMS', filesystem: 'exFAT', size: 32_000_000_000, mountPath: games }]
    }
    await put('gb/Tetra (USA).gb', 'usa rom')
    await put('gb/Tetra (USA).sav', 'usa save')
    await put('gb/Tetra (Europe).gb', 'europe rom')
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('previews, applies and undoes the set-aside with the save, byte for byte', async () => {
    const before = await filesOutside()
    const { setAside, saves, skipped } = await planSetAsideWithSaves(drive, ['gb/Tetra (USA).gb'], [
      { setAsideId: 'gb/Tetra (USA).gb', keptId: 'gb/Tetra (Europe).gb', saveName: 'Tetra (USA).sav' }
    ])
    expect(skipped).toEqual([])
    expect(saves?.steps).toEqual([expect.objectContaining({ from: 'gb/Tetra (USA).sav', to: 'gb/Tetra (Europe).sav' })])
    expect(setAside.steps.some((s) => s.from === 'gb/Tetra (USA).gb')).toBe(true)

    // Both plans are one change group, so one Undo reverts both.
    const group = newChangeGroup('Set aside Tetra (USA)', 2)
    expect((await applyPlan(drive, setAside, undefined, group.tag(0))).status).toBe('done')
    expect((await applyPlan(drive, saves!, undefined, group.tag(1))).status).toBe('done')
    const after = await filesOutside()
    expect(after.get('gb/Tetra (Europe).sav')).toBe(Buffer.from('usa save').toString('hex'))
    expect(after.has('gb/Tetra (USA).sav')).toBe(false)
    expect(after.has('gb/Tetra (USA).gb')).toBe(false)
    expect((await listChanges(drive)).length).toBe(2)

    expect(await undoGroup(drive, group.id)).toMatchObject({ status: 'done' })
    expect(await filesOutside()).toEqual(before)
  })

  it('leaves the save alone when the kept copy already has one', async () => {
    await put('gb/Tetra (Europe).sav', 'eu save')
    const { saves, skipped } = await planSetAsideWithSaves(drive, ['gb/Tetra (USA).gb'], [
      { setAsideId: 'gb/Tetra (USA).gb', keptId: 'gb/Tetra (Europe).gb', saveName: 'Tetra (USA).sav' }
    ])
    expect(saves).toBeNull()
    expect(skipped.join(' ')).toMatch(/already has a save/)
  })

  it('never overwrites a save already at the target name', async () => {
    await put('gb/Tetra (Europe).sav', 'other')
    const { saves, skipped } = await planSetAsideWithSaves(drive, ['gb/Tetra (USA).gb'], [
      { setAsideId: 'gb/Tetra (USA).gb', keptId: 'gb/Tetra (Europe).gb', saveName: 'Tetra (USA).sav' }
    ])
    // The kept copy's own save is at that name, so the save is left where it is.
    expect(saves).toBeNull()
    expect(skipped.join(' ')).toMatch(/already has a save|already there/)
  })

  it('finds the copy files on the card for the checksum check', async () => {
    const { candidates, unreadable } = await candidatesOnCard(drive, ['gb/Tetra (USA).gb', 'psx/Other.bin'])
    expect(candidates.find((c) => c.id === 'gb/Tetra (USA).gb')).toMatchObject({ bytes: 7 })
    // A file that is not on the card is listed as one with no path: it is never read or matched.
    expect(candidates.find((c) => c.id === 'psx/Other.bin')).toMatchObject({ path: null })
    expect(unreadable).toEqual([])
  })
})

describe('10,000 games', () => {
  it('groups copies in one pass, and says how long it took', () => {
    const games: Game[] = []
    for (let i = 0; i < 5_000; i++) {
      games.push(game('gb', `Title ${i} (USA).gb`))
      games.push(game('gb', `Title ${i} (Europe).gb`))
    }
    const started = performance.now()
    const groups = findDuplicates(games, 'Europe')
    const elapsed = performance.now() - started
    expect(groups).toHaveLength(5_000)
    expect(groups.every((g) => g.copies[0]!.game.fileName.includes('Europe'))).toBe(true)
    // A loose bound: it catches a quadratic slowdown, not a slow machine.
    expect(elapsed).toBeLessThan(10_000)
  }, 60_000)
})

describe('zip copies on a checksum list', () => {
  /** A zip with stored entries, built here from made-up bytes. */
  function makeZip(files: { name: string; data: Buffer }[]): Buffer {
    const locals: Buffer[] = []
    const centrals: Buffer[] = []
    let offset = 0
    for (const f of files) {
      const name = Buffer.from(f.name, 'utf8')
      const crc = crc32(f.data)
      const local = Buffer.alloc(30)
      local.writeUInt32LE(0x04034b50, 0)
      local.writeUInt16LE(20, 4)
      local.writeUInt32LE(crc, 14)
      local.writeUInt32LE(f.data.length, 18)
      local.writeUInt32LE(f.data.length, 22)
      local.writeUInt16LE(name.length, 26)
      locals.push(local, name, f.data)
      const central = Buffer.alloc(46)
      central.writeUInt32LE(0x02014b50, 0)
      central.writeUInt16LE(20, 4)
      central.writeUInt16LE(20, 6)
      central.writeUInt32LE(crc, 16)
      central.writeUInt32LE(f.data.length, 20)
      central.writeUInt32LE(f.data.length, 24)
      central.writeUInt16LE(name.length, 28)
      central.writeUInt32LE(offset, 42)
      centrals.push(central, name)
      offset += 30 + name.length + f.data.length
    }
    const centralBytes = Buffer.concat(centrals)
    const end = Buffer.alloc(22)
    end.writeUInt32LE(0x06054b50, 0)
    end.writeUInt16LE(files.length, 8)
    end.writeUInt16LE(files.length, 10)
    end.writeUInt32LE(centralBytes.length, 12)
    end.writeUInt32LE(offset, 16)
    return Buffer.concat([...locals, centralBytes, end])
  }

  let dir: string
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'one-copy-zip-'))
  })
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  const rom = Buffer.from('made-up game bytes for the zip test')
  const sha1 = createHash('sha1').update(rom).digest('hex')
  const md5 = createHash('md5').update(rom).digest('hex')
  const crc = (crc32(rom) >>> 0).toString(16).padStart(8, '0')
  const entry = { game: 'Zipped', rom: 'Zipped (USA).gb', size: rom.length, crc, md5, sha1 }
  const list: ChecksumList = {
    format: 'logiqx',
    header: { name: 'test', description: '', version: '1', date: '' },
    entries: [entry],
    bySha1: new Map([[sha1, [entry]]]),
    byMd5: new Map([[md5, [entry]]]),
    byCrcSize: new Map([[`${crc}:${rom.length}`, [entry]]])
  }

  it('matches a zip holding one game file by the hashes of that file', async () => {
    const path = join(dir, 'Zipped.zip')
    await writeFile(path, makeZip([{ name: 'Zipped (USA).gb', data: rom }]))
    const result = await listCheck(list, [{ id: 'gb/Zipped.zip', bytes: 1, path }])
    expect([...result.matched]).toEqual(['gb/Zipped.zip'])
    expect(result.notCompared.size).toBe(0)
  })

  it('compares nothing and says so when the zip holds two game files', async () => {
    const path = join(dir, 'Two.zip')
    await writeFile(path, makeZip([{ name: 'A.gb', data: rom }, { name: 'B.gb', data: rom }]))
    const result = await listCheck(list, [{ id: 'gb/Two.zip', bytes: 1, path }])
    expect(result.matched.size).toBe(0)
    expect(result.notCompared.get('gb/Two.zip')).toMatch(/more than one game file/)
  })

  it('says so when the zip holds no game file', async () => {
    const path = join(dir, 'Readme.zip')
    await writeFile(path, makeZip([{ name: 'readme.txt', data: rom }]))
    const result = await listCheck(list, [{ id: 'gb/Readme.zip', bytes: 1, path }])
    expect(result.matched.size).toBe(0)
    expect(result.notCompared.get('gb/Readme.zip')).toMatch(/no game file/)
  })
})
