import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { cleanup, makeCard, put, type CardFixture } from './saves-helpers'
import { cardFolderName, fingerprintOf, keepSaves, LINK_FILE, linkCardFolder, resolveCardFolder, vaultIndexOf } from '../src/core/save-vault'
import type { Drive } from '../src/core/types'

let fx: CardFixture

beforeEach(async () => {
  fx = await makeCard('Kept card')
  await put(fx.games, 'gba/Zelda.gba', 'rom')
  await put(fx.games, 'gba/Zelda.srm', 'first save bytes')
})

afterEach(async () => {
  await cleanup(fx.root)
})

/** The same card with a volume id on its one partition (a strong mark). */
const marked = (volumeId: string | null, base: Drive = fx.drive): Drive => ({
  ...base,
  partitions: base.partitions.map((p) => ({ ...p, volumeId }))
})

const saves = (vault: string) => join(vault, 'saves')
const listSaves = async (vault: string) => (await readdir(saves(vault)).catch(() => [] as string[])).sort()

describe('two identical cards with the same game', () => {
  it('keep their saves in separate folders and never show each other', async () => {
    const a = marked('AAAA-1111')
    const b = marked('BBBB-2222')
    expect(await keepSaves(a, fx.vault)).toMatchObject({ status: 'kept' })
    await put(fx.games, 'gba/Zelda.srm', 'the other card save')
    expect(await keepSaves(b, fx.vault)).toMatchObject({ status: 'kept' })
    expect(await listSaves(fx.vault)).toHaveLength(2)
    const ia = await vaultIndexOf(a, fx.vault)
    const ib = await vaultIndexOf(b, fx.vault)
    expect(ia!.index.card.fingerprint).toBeDefined()
    const recordA = Object.values(ia!.index.saves).find((r) => r.group === 'Zelda.srm')!
    const recordB = Object.values(ib!.index.saves).find((r) => r.group === 'Zelda.srm')!
    expect(recordA.versions).toHaveLength(1)
    expect(recordB.versions).toHaveLength(1)
    expect(recordA.versions[0]!.id).not.toBe(recordB.versions[0]!.id)
  })
})

describe('an old sizes-only folder', () => {
  it('is asked about, never linked silently, and the writer goes to its own folder', async () => {
    await keepSaves(fx.drive, fx.vault) // weak: the folder an earlier version made
    const [old] = await listSaves(fx.vault)
    const oldFile = join(saves(fx.vault), old!, 'index.json')
    const before = await readFile(oldFile, 'utf8')
    const choice = await resolveCardFolder(marked('AAAA-1111'), fx.vault)
    expect(choice.kind).toBe('ask')
    if (choice.kind !== 'ask') return
    expect(choice.oldFolder).toBe(join(saves(fx.vault), old!))
    expect(choice.ownFolder).not.toBe(choice.oldFolder)
    expect(await keepSaves(marked('AAAA-1111'), fx.vault)).toMatchObject({ status: 'kept' })
    expect(await readFile(oldFile, 'utf8')).toBe(before)
    expect(await listSaves(fx.vault)).toHaveLength(2)
  })

  it('goes to the card that is linked to it, and a second card of the same size gets a new folder', async () => {
    await keepSaves(fx.drive, fx.vault)
    const [old] = await listSaves(fx.vault)
    const folder = join(saves(fx.vault), old!)
    expect(await linkCardFolder(folder, cardKey('AAAA-1111'))).toBe(true)
    expect(await resolveCardFolder(marked('AAAA-1111'), fx.vault)).toEqual({ kind: 'linked', folder })
    const other = await resolveCardFolder(marked('BBBB-2222'), fx.vault)
    expect(other.kind).toBe('new')
    expect(await linkCardFolder(folder, cardKey('BBBB-2222'))).toBe(true)
    expect(await resolveCardFolder(marked('BBBB-2222'), fx.vault)).toEqual({ kind: 'linked', folder })
  })
})

describe('a card with an open question', () => {
  it('still gets its copies, in its own folder; the old folder is only read', async () => {
    await keepSaves(fx.drive, fx.vault)
    const [old] = await listSaves(fx.vault)
    const oldFolder = join(saves(fx.vault), old!)
    const oldIndex = await readFile(join(oldFolder, 'index.json'), 'utf8')
    const strong = marked('AAAA-1111')
    const outcome = await keepSaves(strong, fx.vault)
    expect(outcome).toMatchObject({ status: 'kept' })
    expect(await readFile(join(oldFolder, 'index.json'), 'utf8')).toBe(oldIndex)
    expect((await listSaves(fx.vault)).length).toBe(2)
    const own = await resolveCardFolder(strong, fx.vault)
    expect(own.kind).toBe('own')
  })

  it('reads the old folder without moving a damaged file aside in it', async () => {
    await keepSaves(fx.drive, fx.vault)
    const [old] = await listSaves(fx.vault)
    const oldFolder = join(saves(fx.vault), old!)
    await writeFile(join(oldFolder, 'index.json'), '{ damaged')
    const before = (await readdir(oldFolder)).sort()
    await vaultIndexOf(marked('AAAA-1111'), fx.vault)
    expect(await readFile(join(oldFolder, 'index.json'), 'utf8')).toBe('{ damaged')
    expect((await readdir(oldFolder)).sort()).toEqual(before)
  })
})

describe('a damaged link record', () => {
  it('writes nothing, says so, and keeps no copy', async () => {
    await keepSaves(fx.drive, fx.vault)
    const [old] = await listSaves(fx.vault)
    const record = join(saves(fx.vault), old!, LINK_FILE)
    await writeFile(record, '{ not json')
    const choice = await resolveCardFolder(marked('AAAA-1111'), fx.vault)
    expect(choice).toEqual({ kind: 'unreadable', reason: 'damaged-record' })
    const before = await listSaves(fx.vault)
    expect(await keepSaves(marked('AAAA-1111'), fx.vault)).toMatchObject({ status: 'skipped' })
    expect(await listSaves(fx.vault)).toEqual(before)
    expect(await readFile(record, 'utf8')).toBe('{ not json')
    expect(await linkCardFolder(join(saves(fx.vault), old!), cardKey('AAAA-1111'))).toBe(false)
  })
})

describe('two jobs at once on one folder', () => {
  it('keep both links', async () => {
    await mkdir(join(saves(fx.vault), 'Card one'), { recursive: true })
    const folder = join(saves(fx.vault), 'Card one')
    const results = await Promise.all([linkCardFolder(folder, 'k-one'), linkCardFolder(folder, 'k-two')])
    expect(results).toEqual([true, true])
    const body = JSON.parse(await readFile(join(folder, LINK_FILE), 'utf8')) as { marks: string[] }
    expect(body.marks.sort()).toEqual(['k-one', 'k-two'])
  })
})

describe('twenty cards of one size', () => {
  it('each get their own folder, and each finds it again', async () => {
    const drives = Array.from({ length: 20 }, (_, i) => marked(`V${String(i).padStart(3, '0')}`))
    const names = new Set(drives.map((d) => cardFolderName(d)))
    expect(names.size).toBe(20)
    for (const d of drives) await mkdir(join(saves(fx.vault), cardFolderName(d)), { recursive: true })
    for (const d of drives) {
      const choice = await resolveCardFolder(d, fx.vault)
      // The old sizes-only folder is still an open question for each card, so each card's own folder says so.
      expect(choice).toMatchObject({ kind: 'own', folder: join(saves(fx.vault), cardFolderName(d)), openQuestion: true })
    }
  })
})

describe('a downgrade to the older app', () => {
  it('still finds the folder by its sizes', async () => {
    await keepSaves(marked('AAAA-1111'), fx.vault)
    const sizes = fingerprintOf(fx.drive)!
    const found = (await listSaves(fx.vault)).filter((n) => n === sizes || n.endsWith(` ${sizes}`))
    expect(found).toHaveLength(1)
  })
})

/** The key a card gets for its mark, the same way the app makes it. */
function cardKey(volumeId: string): string {
  return cardFolderName(marked(volumeId)).split(' ').slice(-2).join(' ')
}
