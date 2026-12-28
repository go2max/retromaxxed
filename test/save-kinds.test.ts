import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as yauzl from 'yauzl'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import saveTypes from '../data/save-types.json'
import { createBackup, listBackups, planBackup } from '../src/core/backup'
import { isSaveFileName } from '../src/core/saves'
import { keepSaves, vaultIndexOf } from '../src/core/save-vault'
import { readSaves } from '../src/core/save-list'
import { cardOf, put } from './saves-helpers'

/**
 * Every save kind the app knows, placed in every kind of place it can be, then checked three ways:
 * the save list, the vault and the backup must find the same files, and the backup's copies must match by content.
 */

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex')

/** One save file name per kind: each extension in data/save-types.json, each pattern, and upper-case variants. */
const KIND_NAMES: string[] = [
  ...saveTypes.extensions.map((ext) => `Game Zelda${ext}`),
  'Game Zelda.state1',
  'Game Zelda.state9',
  'Game Zelda.state12',
  'Game Zelda.state1.png',
  'Game Zelda.state.auto.png',
  'Game Zelda.state.png',
  'GAME ZELDA UPPER.SRM',
  'Game Zelda.STATE3'
]

/** Places a save can be: a console folder, a sub-folder, a folder with an accent, the second games card, the bios folder, and an unknown folder. */
const PLACES: { label: string; rel: string }[] = [
  { label: 'EASYROMS', rel: 'gba' },
  { label: 'EASYROMS', rel: 'gba/Hacks/Deep' },
  { label: 'EASYROMS', rel: 'snes/Caf\u00e9' },
  { label: 'EEROMS', rel: 'psx' },
  { label: 'EASYROMS', rel: 'bios' },
  { label: 'EASYROMS', rel: 'mystery-folder' }
]

let root: string
let vault: string
let cardFolder: { EASYROMS: string; EEROMS: string }

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-kinds-'))
  vault = join(root, 'vault')
  cardFolder = { EASYROMS: join(root, 'EASYROMS'), EEROMS: join(root, 'EEROMS') }
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

function drive() {
  return cardOf('Kinds card', [
    { label: 'EASYROMS', mountPath: cardFolder.EASYROMS },
    { label: 'EEROMS', mountPath: cardFolder.EEROMS }
  ])
}

/** Every zip entry, read into memory. */
function readZip(path: string): Promise<Map<string, Buffer>> {
  return new Promise((resolve, reject) => {
    yauzl.open(path, { lazyEntries: true }, (error, zip) => {
      if (error || !zip) return reject(error)
      const out = new Map<string, Buffer>()
      zip.on('error', reject)
      zip.on('end', () => resolve(out))
      zip.on('entry', (entry: yauzl.Entry) => {
        if (/\/$/.test(entry.fileName)) return zip.readEntry()
        zip.openReadStream(entry, (err, stream) => {
          if (err || !stream) return reject(err)
          const chunks: Buffer[] = []
          stream.on('data', (c: Buffer) => chunks.push(c))
          stream.on('end', () => {
            out.set(entry.fileName, Buffer.concat(chunks))
            zip.readEntry()
          })
        })
      })
      zip.readEntry()
    })
  })
}

/** Writes every kind in every place. Returns the expected zip path for each file, with its bytes. */
async function placeEverything(): Promise<Map<string, Buffer>> {
  const expected = new Map<string, Buffer>()
  let n = 0
  for (const place of PLACES) {
    for (const name of KIND_NAMES) {
      n++
      const data = Buffer.from(`save ${n} ${place.rel} ${name}`)
      await put(cardFolder[place.label as 'EASYROMS' | 'EEROMS'], `${place.rel}/${name}`, data)
      expected.set(`saves/${place.label}/${place.rel.split('/')[0]}/${place.rel.split('/').slice(1).concat(name).join('/')}`, data)
    }
  }
  // PSP save folders: the standard folder, and the ArkOS-style one with the ppsspp folder above it.
  const psp = [
    ['EASYROMS', 'psp/PSP/SAVEDATA/ULUS10000/PARAM.SFO'],
    ['EASYROMS', 'psp/PSP/SAVEDATA/ULUS10000/DATA.BIN'],
    ['EASYROMS', 'psp/ppsspp/PSP/SAVEDATA/ULUS10001/DATA.BIN'],
    ['EASYROMS', 'psp/PSP/PPSSPP_STATE/ULUS10000_1.ppst']
  ] as const
  for (const [label, rel] of psp) {
    const data = Buffer.from(`psp ${rel}`)
    await put(cardFolder[label], rel, data)
    expected.set(`saves/${label}/${rel}`, data)
  }
  return expected
}

describe('one list of save kinds', () => {
  it('every kind name is a save to the backup, the save list and the vault', () => {
    for (const name of KIND_NAMES) expect(isSaveFileName(name), name).toBe(true)
  })

  it('every extension in the data list is in the list of names the tests use', () => {
    for (const ext of saveTypes.extensions) expect(KIND_NAMES.some((n) => n.toLowerCase().endsWith(ext)), ext).toBe(true)
  })
})

describe('every save and state kind, in every place', () => {
  it('the backup holds every file, byte for byte, at the same folder path', async () => {
    const expected = await placeEverything()
    const outcome = await createBackup(drive(), vault)
    expect(outcome.status).toBe('complete')
    const [backup] = await listBackups(vault)
    const zip = await readZip(join(vault, backup!.name))
    for (const [path, data] of expected) {
      expect(zip.get(path), path).toBeDefined()
      expect(sha(zip.get(path)!)).toBe(sha(data))
    }
  })

  it('the plan counts the same files for each console folder as are placed there', async () => {
    await placeEverything()
    const plan = await planBackup(drive())
    const placed = new Map<string, number>()
    for (const place of PLACES) {
      const folder = place.rel.split('/')[0]!
      placed.set(folder, (placed.get(folder) ?? 0) + KIND_NAMES.length)
    }
    placed.set('psp', 4)
    const counted = new Map(plan.saves.byConsole.map((c) => [c.folder, c.files]))
    for (const [folder, count] of placed) expect(counted.get(folder), folder).toBe(count)
    expect(plan.saves.files).toBe([...placed.values()].reduce((a, b) => a + b, 0))
  })

  it('the save list finds the same files as the backup, and nothing else', async () => {
    const expected = await placeEverything()
    const listing = await readSaves(drive())
    const listed = new Set<string>()
    for (const save of listing.saves) {
      for (const file of save.files) listed.add(`saves/${save.partition}/${save.folder}/${file.rel}`.toLowerCase())
    }
    for (const path of expected.keys()) expect(listed.has(path.toLowerCase()), path).toBe(true)
    expect(listed.size).toBe(expected.size)
  })

  it('the vault keeps the same saves as the save list', async () => {
    await placeEverything()
    const outcome = await keepSaves(drive(), vault)
    expect(outcome.status).toBe('kept')
    const found = await vaultIndexOf(drive(), vault)
    const listing = await readSaves(drive())
    const kept = new Set(Object.keys(found!.index.saves))
    for (const save of listing.saves) expect(kept.has(save.key), save.key).toBe(true)
    expect(kept.size).toBe(listing.saves.length)
  })

  it('the save list gives a kind for every file, and none is "other"', async () => {
    await placeEverything()
    const listing = await readSaves(drive())
    const kinds = new Set(listing.saves.map((s) => s.kind))
    expect(kinds.has('other')).toBe(false)
  })
})

describe('PSP save folders (ArkOS and dArkOS create psp/SAVEDATA and psp/PSP/SAVEDATA)', () => {
  beforeEach(async () => {
    await mkdir(cardFolder.EEROMS, { recursive: true })
  })

  it('a save under psp/SAVEDATA, psp/PSP/SAVEDATA and psp/ppsspp/PSP/SAVEDATA is found and backed up', async () => {
    const data = { 'psp/SAVEDATA/ULUS10002/PARAM.SFO': 'a', 'psp/PSP/SAVEDATA/ULUS10003/DATA.BIN': 'b', 'psp/ppsspp/PSP/SAVEDATA/ULUS10004/DATA.BIN': 'c' }
    for (const [rel, text] of Object.entries(data)) await put(cardFolder.EASYROMS, rel, text)
    const listing = await readSaves(drive())
    const listed = new Set(listing.saves.map((s) => s.key))
    expect(listed.size).toBe(3)
    const outcome = await createBackup(drive(), vault)
    expect(outcome.status).toBe('complete')
    const [backup] = await listBackups(vault)
    const zip = await readZip(join(vault, backup!.name))
    for (const rel of Object.keys(data)) expect(zip.has(`saves/EASYROMS/${rel}`), rel).toBe(true)
  })

  it('a game .bin or .cue next to a PSP save folder is not a save, and is not in the backup', async () => {
    const games = ['psp/Game (USA).cso', 'psp/Game (USA).bin', 'psp/Disc 1.cue', 'psp/ppsspp/Game.iso']
    for (const rel of games) await put(cardFolder.EASYROMS, rel, 'game data')
    expect(games.some((g) => isSaveFileName(g))).toBe(false)
    const listing = await readSaves(drive())
    expect(listing.saves.some((s) => /\.(bin|cue|cso|iso)$/i.test(s.group))).toBe(false)
    expect(listing.saves.length).toBe(0)
    const outcome = await createBackup(drive(), vault)
    expect(outcome.status).toBe('nothing')
  })
})
