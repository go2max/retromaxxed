import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readdir, readFile, rm, stat, truncate, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { cardOf, cleanup, makeCard, put, type CardFixture } from './saves-helpers'
import { readSaves } from '../src/core/save-list'
import { cardFolderName, keepSaves, loadVersion, nextGoodVersion, parseIndex, vaultSummary, vaultIndexOf } from '../src/core/save-vault'
import { newestGood } from '../src/core/saves-view'

let fx: CardFixture

beforeEach(async () => {
  fx = await makeCard('Kept card')
  await put(fx.games, 'gba/Zelda.gba', 'rom')
  await put(fx.games, 'gba/Zelda.srm', 'first save bytes')
  await put(fx.games, 'psx/Crash.cue', 'cue')
  await put(fx.games, 'psx/Crash.mcr', 'card bytes')
})

afterEach(async () => {
  await cleanup(fx.root)
})

function vaultDir(): string {
  return join(fx.vault, 'saves', cardFolderName(fx.drive))
}

async function countObjects(): Promise<number> {
  return (await readdir(join(vaultDir(), 'objects'))).length
}

async function indexOf() {
  const found = await vaultIndexOf(fx.drive, fx.vault)
  return found!.index
}

describe('keepSaves', () => {
  it('adds one version per save the first time, and nothing when the card is unchanged', async () => {
    const first = await keepSaves(fx.drive, fx.vault)
    expect(first.status).toBe('kept')
    expect(first.added).toBe(2)
    const objects = await countObjects()
    const second = await keepSaves(fx.drive, fx.vault)
    expect(second.added).toBe(0)
    expect(await countObjects()).toBe(objects)
    const index = await indexOf()
    for (const record of Object.values(index.saves)) expect(record.versions).toHaveLength(1)
  })

  it('notices a change that keeps the same size and time: the hash decides, not the size', async () => {
    await keepSaves(fx.drive, vaultFolderOf())
    const file = join(fx.games, 'gba', 'Zelda.srm')
    const before = await stat(file)
    await writeFile(file, 'SECOND save byte') // same length as the first save
    const { utimes } = await import('node:fs/promises')
    await utimes(file, before.atime, before.mtime)
    expect((await stat(file)).size).toBe(before.size)
    const outcome = await keepSaves(fx.drive, vaultFolderOf())
    expect(outcome.added).toBe(1)
    const record = Object.values((await indexOf()).saves).find((r) => r.group === 'Zelda.srm')!
    expect(record.versions).toHaveLength(2)
  })

  it('keeps every older version: nothing is deleted from the vault', async () => {
    await keepSaves(fx.drive, fx.vault)
    for (const text of ['v2 save', 'v3 save', 'v4 save']) {
      await writeFile(join(fx.games, 'gba', 'Zelda.srm'), text)
      await keepSaves(fx.drive, fx.vault)
    }
    const record = Object.values((await indexOf()).saves).find((r) => r.group === 'Zelda.srm')!
    expect(record.versions).toHaveLength(4)
    const first = await loadVersion(fx.vault, fx.drive, record.key, record.versions[0]!.id)
    expect(first.status).toBe('ok')
    if (first.status === 'ok') expect(first.files[0]!.data.toString()).toBe('first save bytes')
  })

  it('marks a save gone when it is deleted from a card that was read, and says so in the summary', async () => {
    await keepSaves(fx.drive, fx.vault)
    await rm(join(fx.games, 'gba', 'Zelda.srm'))
    const outcome = await keepSaves(fx.drive, fx.vault)
    expect(outcome.missing).toBe(1)
    const summary = await vaultSummary(fx.drive, fx.vault, await readSaves(fx.drive))
    expect(summary.missing.map((m) => m.group)).toEqual(['Zelda.srm'])
    expect(summary.lastSeen).not.toBeNull()
    expect(summary.cardName).toBe('Kept card')
  })

  it('treats a whole console folder that is absent as missing', async () => {
    await keepSaves(fx.drive, fx.vault)
    await rm(join(fx.games, 'psx'), { recursive: true, force: true })
    await keepSaves(fx.drive, fx.vault)
    const summary = await vaultSummary(fx.drive, fx.vault, await readSaves(fx.drive))
    expect(summary.missing.map((m) => m.folder)).toEqual(['psx'])
  })

  it('never calls a save missing when it is too big or unreadable this time', async () => {
    await keepSaves(fx.drive, fx.vault)
    const file = join(fx.games, 'gba', 'Zelda.srm')
    // Over the keep limit: on the card, so not missing, and not counted as unreadable either.
    await truncate(file, 65 * 1024 * 1024)
    const outcome = await keepSaves(fx.drive, fx.vault)
    expect(outcome.tooBig).toBe(1)
    expect(outcome.unreadable).toBe(0)
    expect(outcome.missing).toBe(0)
    const summary = await vaultSummary(fx.drive, fx.vault, await readSaves(fx.drive))
    expect(summary.missing).toHaveLength(0)
  })

  it('never calls saves missing when their partition is not on the card at all', async () => {
    await keepSaves(fx.drive, fx.vault)
    const unplugged = cardOf('Kept card', [])
    const outcome = await keepSaves(unplugged, fx.vault)
    expect(outcome.status).toBe('skipped')
    const summary = await vaultSummary(unplugged, fx.vault, await readSaves(unplugged))
    expect(summary.missing).toHaveLength(0)
  })

  it('records an all-zero save as a sighting, and the newest good version stays the good one', async () => {
    await keepSaves(fx.drive, fx.vault)
    await writeFile(join(fx.games, 'gba', 'Zelda.srm'), Buffer.alloc(32))
    await keepSaves(fx.drive, fx.vault)
    await writeFile(join(fx.games, 'gba', 'Zelda.srm'), Buffer.alloc(0))
    await keepSaves(fx.drive, fx.vault)
    const record = Object.values((await indexOf()).saves).find((r) => r.group === 'Zelda.srm')!
    expect(record.versions.map((v) => v.empty)).toEqual([false, true, true])
    expect(newestGood(record)!.id).toBe(record.versions[0]!.id)
    expect(await nextGoodVersion(fx.vault, fx.drive, record.key, record.versions[2]!.id)).toBe(record.versions[0]!.id)
  })

  it('stops at an abort and still leaves a consistent index', async () => {
    const controller = new AbortController()
    controller.abort()
    const outcome = await keepSaves(fx.drive, fx.vault, { signal: controller.signal })
    expect(outcome.status).toBe('interrupted')
    const again = await keepSaves(fx.drive, fx.vault)
    expect(again.status).toBe('kept')
    expect(again.added).toBe(2)
  })

  it('gives two different cards with the same name separate folders', async () => {
    await keepSaves(fx.drive, fx.vault)
    const other = cardOf('Kept card', [{ label: 'EASYROMS', mountPath: fx.games }])
    other.partitions[0]!.size = 1
    expect(cardFolderName(other)).not.toBe(cardFolderName(fx.drive))
  })

  it('reports the total size of the vault', async () => {
    await keepSaves(fx.drive, fx.vault)
    const summary = await vaultSummary(fx.drive, fx.vault, await readSaves(fx.drive))
    expect(summary.sizeBytes).toBeGreaterThan(0)
    expect(summary.saves).toBe(2)
  })
})

function vaultFolderOf(): string {
  return fx.vault
}

describe('fields this version does not know', () => {
  it('keeps unknown fields and the about object of saves and versions when the index is rewritten', async () => {
    await keepSaves(fx.drive, fx.vault)
    const indexPath = join(vaultDir(), 'index.json')
    const before = JSON.parse(await readFile(indexPath, 'utf8')) as {
      futureTop?: unknown
      saves: Record<string, { about?: unknown; futureSave?: unknown; versions: { futureVersion?: unknown; files: { futureFile?: unknown }[] }[] }>
    }
    const key = Object.keys(before.saves).find((k) => k.endsWith('zelda.srm'))!
    const about = { title: 'Notes for the next person', notes: [{ by: 'someone', text: 'Beat the boss first' }] }
    const edited = JSON.parse(JSON.stringify(before)) as typeof before
    edited.futureTop = { keep: 'me' }
    edited.saves[key]!.about = about
    edited.saves[key]!.futureSave = ['kept', 1]
    edited.saves[key]!.versions[0]!.futureVersion = 'kept too'
    edited.saves[key]!.versions[0]!.files[0]!.futureFile = 42
    await writeFile(indexPath, JSON.stringify(edited, null, 2))

    // A card whose save changed: keepSaves adds a version and rewrites the index.
    await writeFile(join(fx.games, 'gba', 'Zelda.srm'), 'a new version of the save')
    const outcome = await keepSaves(fx.drive, fx.vault)
    expect(outcome.added).toBe(1)

    const after = JSON.parse(await readFile(indexPath, 'utf8')) as typeof before
    expect(after.futureTop).toEqual({ keep: 'me' })
    expect(after.saves[key]!.about).toEqual(about)
    expect(after.saves[key]!.futureSave).toEqual(['kept', 1])
    expect(after.saves[key]!.versions[0]!.futureVersion).toBe('kept too')
    expect(after.saves[key]!.versions[0]!.files[0]!.futureFile).toBe(42)
    expect(after.saves[key]!.versions).toHaveLength(2)
  })
})

describe('an index from a newer version of the app', () => {
  it('is read as far as it can be, and never written over', async () => {
    await keepSaves(fx.drive, fx.vault)
    const indexPath = join(vaultDir(), 'index.json')
    const parsed = JSON.parse(await readFile(indexPath, 'utf8')) as Record<string, unknown>
    parsed.format = 2
    parsed.newerOnly = 'from the future'
    const text = JSON.stringify(parsed, null, 2)
    await writeFile(indexPath, text)
    await writeFile(join(fx.games, 'gba', 'Zelda.srm'), 'changed while the newer app was not here')

    const outcome = await keepSaves(fx.drive, fx.vault)
    expect(outcome.status).toBe('skipped')
    expect(outcome.source).toBe('newer')
    expect(await readFile(indexPath, 'utf8')).toBe(text)

    const summary = await vaultSummary(fx.drive, fx.vault, await readSaves(fx.drive))
    expect(summary.source).toBe('newer')
    expect(summary.recovered).toMatch(/newer version of RK3326 Studio/)
    expect(summary.saves).toBe(2)
  })
})

describe('a damaged vault', () => {
  it('falls back to the previous index, and moves the damaged one aside instead of replacing it with an empty one', async () => {
    await keepSaves(fx.drive, fx.vault)
    await writeFile(join(fx.games, 'gba', 'Zelda.srm'), 'changed once')
    await keepSaves(fx.drive, fx.vault)
    await writeFile(join(vaultDir(), 'index.json'), '{ this is not json')
    const found = await vaultIndexOf(fx.drive, fx.vault)
    expect(found!.source).toBe('previous')
    expect(Object.keys(found!.index.saves)).toHaveLength(2)
    const aside = await readdir(join(vaultDir(), 'damaged'))
    expect(aside.some((n) => n.startsWith('index-'))).toBe(true)
  })

  it('rebuilds the saves list from the version records when both indexes are damaged, and loses no version', async () => {
    await keepSaves(fx.drive, fx.vault)
    await writeFile(join(fx.games, 'gba', 'Zelda.srm'), 'changed once')
    await keepSaves(fx.drive, fx.vault)
    await writeFile(join(vaultDir(), 'index.json'), 'broken')
    await writeFile(join(vaultDir(), 'index.previous.json'), '{"format":1,"saves":[]}')
    const found = await vaultIndexOf(fx.drive, fx.vault)
    expect(found!.source).toBe('rebuilt')
    const zelda = Object.values(found!.index.saves).find((r) => r.group === 'Zelda.srm')!
    expect(zelda.versions).toHaveLength(2)
  })

  it('refuses an index whose paths climb out of the folder, is absolute, or links, and whose numbers are huge', async () => {
    await keepSaves(fx.drive, fx.vault)
    const good = await indexOf()
    const key = Object.keys(good.saves).find((k) => k.endsWith('zelda.srm'))!
    const card = { name: good.card.name, fingerprint: good.card.fingerprint }
    const tamper = (mutate: (v: Record<string, unknown>) => void) => {
      const copy = JSON.parse(JSON.stringify(good)) as { saves: Record<string, { versions: Record<string, unknown>[] }> }
      mutate(copy.saves[key]!.versions[0]!)
      return copy
    }
    const cases = [
      tamper((v) => ((v.files as { rel: string }[])[0]!.rel = '../../escape.srm')),
      tamper((v) => ((v.files as { rel: string }[])[0]!.rel = '/etc/passwd')),
      tamper((v) => ((v.files as { rel: string }[])[0]!.rel = 'C:\\Windows\\x.srm')),
      tamper((v) => ((v.files as { bytes: number }[])[0]!.bytes = 1e30)),
      tamper((v) => ((v.files as { sha256: string }[])[0]!.sha256 = 'not-a-hash'))
    ]
    for (const bad of cases) expect(parseIndex(bad, card)).toBeNull()
    expect(parseIndex(good, card)).not.toBeNull()
  })

  it('refuses a damaged object: the hash is checked on reading, and the next good version is offered', async () => {
    await keepSaves(fx.drive, fx.vault)
    await writeFile(join(fx.games, 'gba', 'Zelda.srm'), 'second good save')
    await keepSaves(fx.drive, fx.vault)
    const record = Object.values((await indexOf()).saves).find((r) => r.group === 'Zelda.srm')!
    const newest = record.versions[1]!
    const object = join(vaultDir(), 'objects', newest.files[0]!.sha256)
    // Same length as the real bytes, different content: only the hash can tell.
    const real = await readFile(object)
    await writeFile(object, Buffer.concat([Buffer.from('X'), real.subarray(1)]))
    const loaded = await loadVersion(fx.vault, fx.drive, record.key, newest.id)
    expect(loaded.status).toBe('damaged')
    expect(await nextGoodVersion(fx.vault, fx.drive, record.key, newest.id)).toBe(record.versions[0]!.id)
  })

  it('never overwrites an object: a damaged one is moved aside when the same content is stored again', async () => {
    await keepSaves(fx.drive, fx.vault)
    const record = Object.values((await indexOf()).saves).find((r) => r.group === 'Zelda.srm')!
    const sha = record.versions[0]!.files[0]!.sha256
    await writeFile(join(vaultDir(), 'objects', sha), 'damage')
    await rm(join(fx.games, 'gba', 'Zelda.srm'))
    await writeFile(join(fx.games, 'gba', 'Zelda.srm'), 'first save bytes')
    await keepSaves(fx.drive, fx.vault)
    expect(await readFile(join(vaultDir(), 'objects', sha), 'utf8')).toBe('first save bytes')
    expect((await readdir(join(vaultDir(), 'damaged'))).length).toBeGreaterThan(0)
  })
})
