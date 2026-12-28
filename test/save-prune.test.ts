import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { cleanup, makeCard, put, type CardFixture } from './saves-helpers'
import type { SaveListing } from '../src/core/save-list'
import { applyRetention, planRetention, removalsFor, setVersionKept } from '../src/core/save-prune'
import {
  cardFolderName,
  changeIndex,
  keepSaves,
  loadVersion,
  parseIndex,
  readObject,
  vaultIndexOf,
  type SaveRecord,
  type VaultIndex
} from '../src/core/save-vault'

let fx: CardFixture

beforeEach(async () => {
  fx = await makeCard('Prune card')
})

afterEach(async () => {
  await cleanup(fx.root)
})

const ZELDA = 'gba/Zelda.srm'

function dirOf(): string {
  return join(fx.vault, 'saves', cardFolderName(fx.drive))
}

/** Writes the card's Zelda save, keeps a version of it, and returns the save's key. */
async function saveVersion(content: string | Buffer, rel = ZELDA): Promise<string> {
  await put(fx.games, rel, content)
  const outcome = await keepSaves(fx.drive, fx.vault)
  expect(outcome.status).toBe('kept')
  const index = (await vaultIndexOf(fx.drive, fx.vault))!.index
  return Object.keys(index.saves).find((k) => k.endsWith('zelda.srm'))!
}

async function indexNow(): Promise<VaultIndex> {
  return (await vaultIndexOf(fx.drive, fx.vault))!.index
}

async function recordOf(key: string): Promise<SaveRecord> {
  return (await indexNow()).saves[key]!
}

/** Every file name in the vault's objects and versions folders. */
async function vaultFiles(): Promise<{ objects: string[]; versions: string[] }> {
  return {
    objects: await readdir(join(dirOf(), 'objects')),
    versions: await readdir(join(dirOf(), 'versions'))
  }
}

/** True when every object the index names is on disk. The one thing a stop must never break. */
async function indexNamesAreThere(): Promise<boolean> {
  const index = await indexNow()
  for (const record of Object.values(index.saves)) {
    for (const version of record.versions) {
      for (const file of version.files) {
        if ((await readObject(dirOf(), file.sha256)) === null) return false
      }
    }
  }
  return true
}

describe('the rules for what is never removed', () => {
  it('keeps the newest, the newest good, kept, shared and card-held versions, and removes the rest', async () => {
    const key = await saveVersion('a1')
    await saveVersion('a2')
    await saveVersion('a3')
    await saveVersion('a4')
    await saveVersion('a5')
    await saveVersion(Buffer.alloc(8)) // v6: all zero, so the newest GOOD copy is v5
    const before = await recordOf(key)
    expect(before.versions.length).toBe(6)
    const [v1, v2, v3, v4, v5, v6] = before.versions.map((v) => v.id)

    expect(await setVersionKept(fx.drive, fx.vault, key, v2!, true)).toBe(true)
    // v4 is from someone else's shared save.
    await changeIndex(fx.drive, fx.vault, async (index) => {
      index.saves[key]!.versions.find((v) => v.id === v4)!.origin = { from: 'shared' }
      return { result: true, changed: true }
    })
    // The card now holds a3 again: v3 is what the card holds, so it stays.
    await put(fx.games, ZELDA, 'a3')

    const preview = await planRetention(fx.drive, fx.vault, key, 1)
    expect(preview!.refused).toBeNull()
    expect(preview!.count).toBe(1)
    expect(preview!.bytes).toBe(2)

    const outcome = await applyRetention(fx.drive, fx.vault, preview!.planId)
    expect(outcome).toMatchObject({ status: 'done', removed: 1, filesLeft: 0 })
    const after = (await recordOf(key)).versions.map((v) => v.id)
    expect(after).toEqual([v2, v3, v4, v5, v6])
    expect(await loadVersion(fx.vault, fx.drive, key, v1!)).toMatchObject({ status: 'missing' })
  })

  it('never removes the newest version, even when the count is 1 and nothing else protects it', async () => {
    const key = await saveVersion('b1')
    await saveVersion('b2')
    await saveVersion('b3')
    const preview = await planRetention(fx.drive, fx.vault, key, 5)
    expect(preview!.count).toBe(0)
    const newest = (await recordOf(key)).versions.at(-1)!.id
    const preview1 = await planRetention(fx.drive, fx.vault, key, 1)
    await applyRetention(fx.drive, fx.vault, preview1!.planId)
    expect((await recordOf(key)).versions.map((v) => v.id)).toContain(newest)
  })

  it('a version the card holds is kept even when it is older than the count and not kept', async () => {
    const key = await saveVersion('c1')
    await saveVersion('c2')
    await saveVersion('c3')
    await saveVersion('c4')
    // The card goes back to c1 without a new keep: c1 is what it holds.
    await put(fx.games, ZELDA, 'c1')
    const preview = await planRetention(fx.drive, fx.vault, key, 1)
    // c2 and c3 go; c1 is held by the card, c4 is the newest.
    expect(preview!.count).toBe(2)
    await applyRetention(fx.drive, fx.vault, preview!.planId)
    expect((await recordOf(key)).versions.length).toBe(2)
  })

  it('removes nothing for a save whose copy on the card could not be read or whose folder could not be read', async () => {
    const key = await saveVersion('d1')
    await saveVersion('d2')
    await saveVersion('d3')
    const record = await recordOf(key)
    const unreadableListing = {
      saves: [{ key, state: 'unreadable', partition: 'EASYROMS', folder: 'gba', group: 'gba/Zelda.srm', files: [] }],
      partitions: [{ label: 'EASYROMS', readable: true }],
      notes: [],
      missed: []
    } as unknown as SaveListing
    const blocked = removalsFor(record, 1, unreadableListing)
    expect(blocked.remove).toEqual([])
    expect(blocked.blocked).toMatch(/couldn't be read/)

    const folderMissed = {
      saves: [],
      partitions: [{ label: 'EASYROMS', readable: true }],
      notes: [],
      missed: ['saves/easyroms/gba']
    } as unknown as SaveListing
    const folder = removalsFor(record, 1, folderMissed)
    expect(folder.remove).toEqual([])
    expect(folder.blocked).not.toBeNull()
  })

  it('a count of All, or a higher count, removes nothing and is saved as chosen', async () => {
    const key = await saveVersion('e1')
    await saveVersion('e2')
    await saveVersion('e3')
    await saveVersion('e4')
    const all = await planRetention(fx.drive, fx.vault, key, 'all')
    expect(all!.count).toBe(0)
    await applyRetention(fx.drive, fx.vault, all!.planId)
    expect((await recordOf(key)).keepLast ?? null).toBeNull()
    const five = await planRetention(fx.drive, fx.vault, key, 5)
    expect(five!.count).toBe(0)
    await applyRetention(fx.drive, fx.vault, five!.planId)
    expect((await recordOf(key)).keepLast).toBe(5)
    expect((await recordOf(key)).versions.length).toBe(4)
  })

  it('Keep is a mark: it is set and cleared on the index, and a kept version is never removed', async () => {
    const key = await saveVersion('f1')
    await saveVersion('f2')
    await saveVersion('f3')
    const first = (await recordOf(key)).versions[0]!.id
    expect(await setVersionKept(fx.drive, fx.vault, key, first, true)).toBe(true)
    expect((await recordOf(key)).versions[0]!.keep).toBe(true)
    // Kept v1 stays; the older v2 is the only one a count of 1 may remove.
    const kept = await planRetention(fx.drive, fx.vault, key, 1)
    expect(kept!.count).toBe(1)
    await applyRetention(fx.drive, fx.vault, kept!.planId)
    expect((await recordOf(key)).versions.map((v) => v.id)).toContain(first)
    expect(await setVersionKept(fx.drive, fx.vault, key, first, false)).toBe(true)
    expect((await recordOf(key)).versions[0]!.keep).toBeUndefined()
    const cleared = await planRetention(fx.drive, fx.vault, key, 1)
    expect(cleared!.count).toBe(1)
    expect(cleared!.bytes).toBe(2)
  })
})

describe('removing files after the index is written', () => {
  it('a stop between the index and the files leaves extra files, and never an index naming a missing one', async () => {
    const key = await saveVersion('g1')
    await saveVersion('g2')
    await saveVersion('g3')
    await saveVersion('g4')
    const preview = await planRetention(fx.drive, fx.vault, key, 1)
    expect(preview!.count).toBe(3)

    const outcome = await applyRetention(fx.drive, fx.vault, preview!.planId, {
      afterIndex: () => {
        throw new Error('stopped')
      }
    })
    expect(outcome).toMatchObject({ status: 'stopped', removed: 3 })
    expect(outcome!.filesLeft).toBe(6)

    // The index names one version now, and every file it names is there.
    expect((await recordOf(key)).versions.length).toBe(1)
    expect(await indexNamesAreThere()).toBe(true)
    // The files that were due to go are still on disk: extra, not missing.
    const files = await vaultFiles()
    expect(files.objects.length).toBe(4)
    expect(files.versions.length).toBe(4)

    // The next keep reads the card and keeps going as before, with nothing added.
    const again = await keepSaves(fx.drive, fx.vault)
    expect(again).toMatchObject({ status: 'kept', added: 0, incomplete: false })
    expect((await recordOf(key)).versions.length).toBe(1)
  })
})

describe('a damaged index', () => {
  it('removes nothing, and a preview or a removal is refused', async () => {
    const key = await saveVersion('h1')
    await saveVersion('h2')
    await saveVersion('h3')
    const before = await vaultFiles()
    await writeFile(join(dirOf(), 'index.json'), '{ "format": 1, "saves": ')
    await writeFile(join(dirOf(), 'index.previous.json'), '[not an index')

    const preview = await planRetention(fx.drive, fx.vault, key, 1)
    expect(preview!.refused).not.toBeNull()
    expect(preview!.count).toBe(0)
    expect(await applyRetention(fx.drive, fx.vault, preview!.planId)).toBeNull()
    const after = await vaultFiles()
    expect(after.objects.length).toBe(before.objects.length)
    expect(after.versions.length).toBe(before.versions.length)
  })
})

describe('shared files and large vaults', () => {
  it('a file another version still names (same checksum) stays when a version that named it is removed', async () => {
    const zelda = await saveVersion('same bytes')
    await put(fx.games, 'gba/Other.srm', 'same bytes')
    await keepSaves(fx.drive, fx.vault)
    const other = Object.keys((await indexNow()).saves).find((k) => k.endsWith('other.srm'))!
    await saveVersion('new zelda bytes')
    const preview = await planRetention(fx.drive, fx.vault, zelda, 1)
    expect(preview!.count).toBe(1)
    expect(preview!.bytes).toBe(0)
    await applyRetention(fx.drive, fx.vault, preview!.planId)
    const sharedSha = createHash('sha256').update('same bytes').digest('hex')
    expect(await readObject(dirOf(), sharedSha)).not.toBeNull()
    expect((await loadVersion(fx.vault, fx.drive, other, (await recordOf(other)).versions[0]!.id)).status).toBe('ok')
  })

  it('5,000 versions: a count of 5 removes 4,996 of them and their files, and the rest still load', async () => {
    const key = await saveVersion('base 0')
    const dir = dirOf()
    const index = await indexNow()
    const record = index.saves[key]!
    const base = record.versions[0]!
    const versions: typeof record.versions = []
    for (let i = 1; i <= 5000; i++) {
      const bytes = Buffer.from(`version ${i}`)
      const sha = createHash('sha256').update(bytes).digest('hex')
      await writeFile(join(dir, 'objects', sha), bytes)
      const h = String(Math.floor(i / 3600)).padStart(2, '0')
      const m = String(Math.floor((i % 3600) / 60)).padStart(2, '0')
      const s = String(i % 60).padStart(2, '0')
      versions.push({
        id: `20250101-${h}${m}${s}-${i.toString(16).padStart(6, '0')}`,
        seen: new Date(Date.UTC(2025, 0, 1, 0, 0, i)).toISOString(),
        empty: false,
        files: [{ rel: 'Zelda.srm', sha256: sha, bytes: bytes.length }]
      })
    }
    // The base version is the oldest; all 5,000 are newer. The card holds the newest.
    record.versions = [base, ...versions]
    await writeFile(join(dir, 'index.json'), JSON.stringify(index, null, 2))
    await put(fx.games, ZELDA, 'version 5000')

    const started = Date.now()
    const preview = await planRetention(fx.drive, fx.vault, key, 5)
    expect(preview!.refused).toBeNull()
    expect(preview!.count).toBe(5001 - 5)
    const outcome = await applyRetention(fx.drive, fx.vault, preview!.planId)
    expect(outcome).toMatchObject({ status: 'done', filesLeft: 0 })
    expect(Date.now() - started).toBeLessThan(60_000)
    const left = (await recordOf(key)).versions
    expect(left.length).toBe(5)
    expect(left.at(-1)!.id).toBe(versions.at(-1)!.id)
    expect((await vaultFiles()).objects.length).toBe(5)
    expect(await indexNamesAreThere()).toBe(true)
  }, 120_000)
})

describe('an index without the new fields', () => {
  it('still opens, and gives every version and save its default', async () => {
    const key = await saveVersion('old 1')
    await saveVersion('old 2')
    const raw = JSON.parse(await readFile(join(dirOf(), 'index.json'), 'utf8')) as { saves: Record<string, { keepLast?: unknown; versions: { keep?: unknown }[] }> }
    for (const record of Object.values(raw.saves)) {
      delete record.keepLast
      for (const version of record.versions) delete version.keep
    }
    expect(parseIndex(raw, { name: fx.drive.name, fingerprint: (await indexNow()).card.fingerprint })).not.toBeNull()
    await writeFile(join(dirOf(), 'index.json'), JSON.stringify(raw))
    const found = await vaultIndexOf(fx.drive, fx.vault)
    expect(found!.source).toBe('current')
    expect(found!.index.saves[key]!.keepLast).toBeUndefined()
    const preview = await planRetention(fx.drive, fx.vault, key, 1)
    expect(preview!.count).toBe(1)
  })

  it('refuses a keep count or a keep mark of the wrong type, so a damaged index is never half read', async () => {
    const key = await saveVersion('wrong 1')
    await saveVersion('wrong 2')
    const raw = JSON.parse(await readFile(join(dirOf(), 'index.json'), 'utf8')) as { saves: Record<string, { keepLast?: unknown }> }
    raw.saves[key]!.keepLast = 'five'
    await writeFile(join(dirOf(), 'index.json'), JSON.stringify(raw))
    const found = await vaultIndexOf(fx.drive, fx.vault)
    expect(found!.source).not.toBe('current')
    const files = await stat(join(dirOf(), 'index.json')).catch(() => null)
    expect(files).toBeNull()
  })
})
