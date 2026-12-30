import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as yauzl from 'yauzl'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createBackup, planBackup } from '../src/core/backup'
import { findDuplicates } from '../src/core/duplicates'
import { readLibrary } from '../src/core/library'
import { makeSampleCard } from '../src/core/sample'
import { searchGames } from '../src/core/search'
import type { Drive } from '../src/core/types'
import { makeTarGz } from './tar-fixtures'

let root: string
let card: Drive
let cardFolder: string
let vault: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-sample-'))
  cardFolder = join(root, 'card')
  vault = join(root, 'vault')
  card = await makeSampleCard(cardFolder)
})

afterEach(() => rm(root, { recursive: true, force: true }))

async function put(rel: string, content = `data:${rel}`) {
  const path = join(cardFolder, 'EASYROMS', ...rel.split('/'))
  await mkdir(join(path, '..'), { recursive: true })
  await writeFile(path, content)
}

/** Reads every entry of a zip into memory. */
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
          if (err) return reject(err)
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

describe('duplicates on the sample card', () => {
  it('finds the four sample groups and keeps the right copy in each', async () => {
    const library = await readLibrary(card)
    const groups = findDuplicates(library.games)
    expect(groups.map((g) => [g.consoleName, g.title])).toEqual([
      ['Game Boy', 'Pixel Knight'],
      ['Game Boy Advance', 'Starlight Racer'],
      ['Nintendo (NES)', 'Moonlit Garden'],
      ['Sega Genesis', 'Iron Harbour']
    ])
    // No region order any more: a group with no difference a rule can use has no copy to keep (null), and the person chooses.
    const kept = Object.fromEntries(groups.map((g) => [g.title, g.copies.find((c) => c.suggestedKeep)?.game.fileName ?? null]))
    expect(kept).toEqual({
      'Pixel Knight': null,
      'Starlight Racer': 'Starlight Racer (Europe).zip',
      'Moonlit Garden': 'Moonlit Garden (USA) (Rev 1).zip',
      'Iron Harbour': null
    })
  })

  it('does not group the hack, the two discs, or the same title on another console', async () => {
    const library = await readLibrary(card)
    const grouped = findDuplicates(library.games).flatMap((g) => g.copies.map((c) => c.game.fileName))
    expect(grouped).not.toContain('Crimson Tide Tactics (USA) (Hack).zip')
    expect(grouped).not.toContain('Glass Orchard (Disc 1).zip')
    expect(grouped).not.toContain('Iron Harbour (USA).zip')
  })

  it('search shows the same title on two consoles in two sections', async () => {
    const library = await readLibrary(card)
    const result = searchGames(library.games, { text: 'iron harbour', consoles: [] })
    expect(result.sections.map((s) => s.name).sort()).toEqual(['Game Boy', 'Sega Genesis'])
  })
})

describe('backup of saves in any folder', () => {
  it('backs up saves in known and unknown folders, and labels unknown ones by folder name', async () => {
    await put('sfc/Chrono.srm', 'sfc save')
    await put('mame/hiscore.sav', 'mame save')
    await put('myfolder/Other.srm', 'unknown save')
    await put('$RECYCLE.BIN/Trash.srm', 'recycle')
    await put('System Volume Information/x.srm', 'sys')
    await put('.hidden/y.srm', 'hidden')
    await put('System Volume Information/nope.srm', 'sys')

    const plan = await planBackup(card)
    const byFolder = Object.fromEntries(plan.saves.byConsole.map((c) => [c.folder, c]))
    expect(byFolder.sfc).toEqual({ folder: 'sfc', name: 'Super Famicom', files: 1 })
    expect(byFolder.mame).toEqual({ folder: 'mame', name: 'MAME', files: 1 })
    expect(byFolder.myfolder).toEqual({ folder: 'myfolder', name: 'myfolder', files: 1 })
    expect(byFolder['$RECYCLE.BIN']).toBeUndefined()
    expect(byFolder['.hidden']).toBeUndefined()
    expect(byFolder['System Volume Information']).toBeUndefined()

    const outcome = await createBackup(card, vault)
    expect(outcome.status).toBe('complete')
    const zip = await readZip(join(vault, (outcome as { name: string }).name))
    expect(zip.get('saves/EASYROMS/sfc/Chrono.srm')?.toString()).toBe('sfc save')
    expect(zip.get('saves/EASYROMS/mame/hiscore.sav')?.toString()).toBe('mame save')
    expect(zip.get('saves/EASYROMS/myfolder/Other.srm')?.toString()).toBe('unknown save')
    expect([...zip.keys()].some((k) => /RECYCLE|System Volume|\.hidden/.test(k))).toBe(false)
  })
})

describe('bios and settings on the sample card', () => {
  it('backs up BIOS files and ArkOS settings next to the saves, whatever the sample card holds', async () => {
    await put('bios/own-bios.bin', 'own bios')
    await mkdir(join(cardFolder, 'EASYROMS', 'backup'), { recursive: true })
    const archive = makeTarGz([{ name: '.config/retroarch/retroarch.cfg', data: Buffer.from('own settings') }])
    await writeFile(join(cardFolder, 'EASYROMS', 'backup', 'arkosbackup.tar.gz'), archive)
    const plan = await planBackup(card)
    expect(plan.bios.files).toBeGreaterThanOrEqual(1)
    expect(plan.settings.files).toBeGreaterThanOrEqual(1)

    const outcome = await createBackup(card, vault)
    expect(outcome.status).toBe('complete')
    const zip = await readZip(join(vault, (outcome as { name: string }).name))
    expect(zip.get('bios/EASYROMS/own-bios.bin')?.toString()).toBe('own bios')
    expect(zip.get('settings/EASYROMS/arkosbackup.tar.gz')).toEqual(archive)
    expect(outcome).toMatchObject({ files: plan.boot.files + plan.bios.files + plan.settings.files + plan.saves.files })
  })
})
