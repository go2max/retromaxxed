/**
 * Copies made over Wi-Fi in the Saves tab and the restore (src/core/wifi-copies.ts, save-restore.ts). Uses a fake card on
 * a temp folder (saves-helpers.ts) and a copy store written the same way handheld-wifi-saves.ts writes it.
 */
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { undoChange } from '../src/core/changes'
import { keyFor } from '../src/core/handheld-wifi-saves'
import { buildSavesView } from '../src/core/saves-view'
import { readSaves } from '../src/core/save-list'
import { applyRestore, planRestore } from '../src/core/save-restore'
import { cleanup, makeCard, put, type CardFixture } from './saves-helpers'
import { readWifiStore, wifiVersionsForKey, WIFI_DAMAGED_TEXT, WIFI_ID_PREFIX } from '../src/core/wifi-copies'

const sha = (data: Buffer | string) => createHash('sha256').update(data).digest('hex')
const ID_A = '20261201-101500-aaaaaa'
const ID_B = '20261202-101500-bbbbbb'
const ID_LIKELY = '20261203-101500-cccccc'
const ID_OTHER_ROOT = '20261204-101500-dddddd'
const ID_NONE = '20261205-101500-eeeeee'

let fx: CardFixture
let store: string

/** Writes one copy's object, version record, and index entry, as the copy code does. */
async function seed(root: string, rel: string, id: string, data: Buffer, seen: string, list: Map<string, { root: string; rel: string; versions: unknown[] }>) {
  const digest = sha(data)
  await mkdir(join(store, 'objects'), { recursive: true })
  await mkdir(join(store, 'versions'), { recursive: true })
  await writeFile(join(store, 'objects', digest), data)
  const version = { id, seen, bytes: data.length, sha256: digest }
  await writeFile(join(store, 'versions', `${id}.json`), JSON.stringify({ key: keyFor(root, rel), ...version }))
  const key = keyFor(root, rel)
  const entry = list.get(key) ?? { root, rel, versions: [] as unknown[] }
  entry.versions.push(version)
  list.set(key, entry)
}

async function writeIndex(list: Map<string, { root: string; rel: string; versions: unknown[] }>): Promise<void> {
  const saves: Record<string, unknown> = {}
  for (const [key, entry] of list) saves[key] = { key, root: entry.root, rel: entry.rel, listed: null, versions: entry.versions }
  await writeFile(join(store, 'index.json'), JSON.stringify({ format: 1, saves }))
}

/** The standard store: one same copy, one likely copy on roms2, one likely in another folder, one with no card save. */
async function seedStandard(): Promise<void> {
  const list = new Map<string, { root: string; rel: string; versions: unknown[] }>()
  await seed('/roms', 'gba/Zelda.srm', ID_A, Buffer.from('wifi zelda, the same save'), '2026-12-01T10:15:00.000Z', list)
  await seed('/roms2', 'gba/Zelda.srm', ID_B, Buffer.from('wifi zelda from card two'), '2026-12-02T10:15:00.000Z', list)
  await seed('/roms', 'gbc/Zelda.srm', ID_LIKELY, Buffer.from('zelda on the colour system'), '2026-12-03T10:15:00.000Z', list)
  await seed('/roms2', 'gba/Other.srm', ID_OTHER_ROOT, Buffer.from('a save for a game not on the card'), '2026-12-04T10:15:00.000Z', list)
  await seed('/roms', 'gba/Nothing.srm', ID_NONE, Buffer.from('no card save has this name'), '2026-12-05T10:15:00.000Z', list)
  await writeIndex(list)
}

async function cardKeyOf(name: string): Promise<string> {
  const listing = await readSaves(fx.drive)
  return listing.saves.find((s) => s.group === name)!.key
}

beforeEach(async () => {
  fx = await makeCard('Wi-Fi card')
  await put(fx.games, 'gba/Zelda.gba', 'rom')
  await put(fx.games, 'gba/Zelda.srm', 'version ONE')
  store = join(fx.vault, 'handheld-wifi')
})

afterEach(async () => {
  await cleanup(fx.root)
})

describe('which copies belong on a card save', () => {
  it('same: same folder, same name, and the handheld folder is the card partition in the same place', async () => {
    await seedStandard()
    const key = await cardKeyOf('Zelda.srm')
    const got = await wifiVersionsForKey(fx.drive, fx.vault, key)
    expect(got.state).toBe('ok')
    const same = got.versions.filter((v) => v.match === 'same').map((v) => v.id)
    const likely = got.versions.filter((v) => v.match === 'likely').map((v) => v.id).sort()
    expect(same).toEqual([ID_A])
    // roms2 is the second games partition, which this card does not have: only the name fits.
    // gbc/Zelda.srm is another folder: the name fits too.
    expect(likely).toEqual([ID_B, ID_LIKELY].sort())
  })

  it('shows Wi-Fi copies only as Wi-Fi ids, newest first, with the day they were made', async () => {
    await seedStandard()
    const key = await cardKeyOf('Zelda.srm')
    const got = await wifiVersionsForKey(fx.drive, fx.vault, key)
    expect(got.versions[0]!.versionId).toBe(`${WIFI_ID_PREFIX}${ID_LIKELY}`)
    expect(got.versions.every((v) => v.versionId.startsWith(WIFI_ID_PREFIX))).toBe(true)
  })

})

describe('a damaged copy list', () => {
  it('says one sentence in the Saves view, and the card still shows its own saves', async () => {
    await mkdir(store, { recursive: true })
    await writeFile(join(store, 'index.json'), '{ not json')
    expect((await readWifiStore(fx.vault)).state).toBe('damaged')
    const view = await buildSavesView(fx.drive, fx.vault)
    expect(view).not.toBeNull()
    expect(view!.notes).toContain(WIFI_DAMAGED_TEXT)
    expect(view!.saves.map((s) => s.title)).toContain('Zelda')
    const got = await wifiVersionsForKey(fx.drive, fx.vault, await cardKeyOf('Zelda.srm'))
    expect(got).toEqual({ state: 'damaged', versions: [] })
  })
})

describe('putting a Wi-Fi copy back', () => {
  it('previews the same copy, writes it, and Undo gives the card back its own save exactly', async () => {
    await seedStandard()
    const key = await cardKeyOf('Zelda.srm')
    const preview = await planRestore(fx.drive, fx.vault, [{ key, versionId: `${WIFI_ID_PREFIX}${ID_A}` }])
    expect(preview!.refused).toEqual([])
    expect(preview!.items).toHaveLength(1)
    expect(preview!.items[0]!.files.map((f) => f.action)).toEqual(['replace'])

    const restored = await applyRestore(fx.drive, fx.vault, preview!.planId)
    expect(restored.parts[0]!.outcome.status).toBe('done')
    expect(await readFile(join(fx.games, 'gba', 'Zelda.srm'), 'utf8')).toBe('wifi zelda, the same save')

    const changeId = (restored.parts[0]!.outcome as { changeId: string }).changeId
    const undo = await undoChange(fx.drive, changeId)
    expect(undo.status).toBe('done')
    expect(await readFile(join(fx.games, 'gba', 'Zelda.srm'), 'utf8')).toBe('version ONE')
  })

  it('refuses a copy that is only most likely the same game, and writes nothing', async () => {
    await seedStandard()
    const key = await cardKeyOf('Zelda.srm')
    const preview = await planRestore(fx.drive, fx.vault, [{ key, versionId: `${WIFI_ID_PREFIX}${ID_LIKELY}` }])
    expect(preview!.items).toEqual([])
    expect(preview!.refused[0]!.reason).toMatch(/Most likely the same game/)
    expect(await readFile(join(fx.games, 'gba', 'Zelda.srm'), 'utf8')).toBe('version ONE')
  })

  it('checks the copy against its checksum: a copy that no longer matches is refused and nothing is written', async () => {
    await seedStandard()
    const key = await cardKeyOf('Zelda.srm')
    await writeFile(join(store, 'objects', sha(Buffer.from('wifi zelda, the same save'))), 'changed bytes')
    const preview = await planRestore(fx.drive, fx.vault, [{ key, versionId: `${WIFI_ID_PREFIX}${ID_A}` }])
    expect(preview!.items).toEqual([])
    expect(preview!.refused[0]!.reason).toMatch(/damaged/)
    expect(await readFile(join(fx.games, 'gba', 'Zelda.srm'), 'utf8')).toBe('version ONE')
  })

  it('refuses every Wi-Fi put-back while the copy list is damaged, and says why', async () => {
    await seedStandard()
    const key = await cardKeyOf('Zelda.srm')
    await writeFile(join(store, 'index.json'), '{ not json')
    const preview = await planRestore(fx.drive, fx.vault, [{ key, versionId: `${WIFI_ID_PREFIX}${ID_A}` }])
    expect(preview!.items).toEqual([])
    expect(preview!.refused[0]!.reason).toBe(WIFI_DAMAGED_TEXT)
  })
})
