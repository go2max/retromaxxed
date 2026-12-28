import { mkdir, mkdtemp, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { dtbsNamedInBootIni } from '../src/core/identify'
import { makeDtb, makeSampleCard } from '../src/core/sample'
import { findGamesPartition, scanBoot, scanCard, withGamesPartition } from '../src/core/scan'
import type { Drive } from '../src/core/types'

let folder: string
let card: Drive
const boot = (name: string) => join(folder, 'BOOT', name)

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'studio-test-'))
  card = await makeSampleCard(folder)
})
afterEach(() => rm(folder, { recursive: true, force: true }))

describe('scanCard', () => {
  it('recognises an RK3326 card', async () => {
    const report = await scanCard(card)
    expect(report.chip.chip).toBe('rk3326')
    expect(report.system.family).toBe('arkos-family')
    expect(report.dtbs[0]).toMatchObject({ active: true, readable: true })
    expect(report.dtbs[0]!.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(report.consoles[0]).toMatchObject({ name: 'Game Boy Advance', games: 42 })
    expect(report.notes).toEqual([])
  })

  it('changes nothing on the card', async () => {
    const before = (await readdir(folder, { recursive: true })).sort()
    await scanCard(card)
    expect((await readdir(folder, { recursive: true })).sort()).toEqual(before)
  })

  it('spots a card made for another chip', async () => {
    await writeFile(boot('rk3326-r35s-linux.dtb'), makeDtb('Fake', ['allwinner,sun8i-a33']))
    expect((await scanCard(card)).chip).toMatchObject({ chip: 'other', found: 'an Allwinner chip' })
  })

  it('says unknown when a card holds files for two chips, even when one is in use', async () => {
    await writeFile(boot('spare.dtb'), makeDtb('Spare', ['allwinner,sun8i-a33']))
    expect((await scanCard(card)).chip.chip).toBe('unknown')
  })

  it('says unknown when files disagree and none is marked as in use', async () => {
    await writeFile(boot('boot.ini'), '')
    await writeFile(boot('spare.dtb'), makeDtb('Spare', ['allwinner,sun8i-a33']))
    expect((await scanCard(card)).chip.chip).toBe('unknown')
  })

  it('does not trust the file name alone', async () => {
    await writeFile(boot('rk3326-r35s-linux.dtb'), 'not really a dtb')
    const report = await scanCard(card)
    expect(report.chip.chip).toBe('unknown')
    expect(report.dtbs[0]!.readable).toBe(false)
  })

  it('warns about files seen on clones', async () => {
    await writeFile(boot('rf3536k4ka.dtb'), makeDtb('Clone', ['rockchip,rk3326']))
    expect((await scanCard(card)).cloneHint).toContain('rf3536k4ka.dtb')
  })

  it('ignores Mac leftovers, saves and artwork when counting games', async () => {
    const nes = join(folder, 'EASYROMS', 'nes')
    // The sample card already has nes/images (its pictures), so this folder may exist.
    await mkdir(join(nes, 'images'), { recursive: true })
    for (const name of ['._Sample game 1.zip', 'Sample game 1.srm', 'a.state1', 'a.state.auto', 'gamelist.xml', 'art.png']) {
      await writeFile(join(nes, name), '')
    }
    expect((await scanCard(card)).consoles.find((c) => c.folder === 'nes')!.games).toBe(31)
  })

  it('explains itself when nothing on the card can be opened', async () => {
    const report = await scanCard({ ...card, partitions: card.partitions.map((p) => ({ ...p, mountPath: null })) })
    expect(report.chip.chip).toBe('unknown')
    expect(report.notes).toHaveLength(2)
  })
})

describe('dtbsNamedInBootIni', () => {
  it('skips lines that are switched off', () => {
    expect([...dtbsNamedInBootIni('# load a.dtb\r\nload mmc 1:1 ${x} B-linux.dtb\r\n')]).toEqual(['b-linux.dtb'])
  })
})

describe('game counts and save files', () => {
  it('does not count save files as games', async () => {
    const nds = join(folder, 'EASYROMS', 'nes')
    await writeFile(join(nds, 'Mario.dsv'), '')
    await writeFile(join(nds, 'Mario.mcr'), '')
    await writeFile(join(nds, 'Mario.rtc'), '')
    const report = await scanCard(card)
    expect(report.consoles.find((c) => c.folder === 'nes')!.games).toBe(31)
  })

  it('does not count savestates of any type as games', async () => {
    const gba = join(folder, 'EASYROMS', 'gba')
    await writeFile(join(gba, 'Zelda.dss'), '')
    await writeFile(join(gba, 'Zelda.state3'), '')
    await writeFile(join(gba, 'Zelda.hi'), '')
    expect((await scanCard(card)).consoles.find((c) => c.folder === 'gba')!.games).toBe(42)
  })
})

describe('screen and layout', () => {
  it('identifies the sample screen from its start-up sequence', async () => {
    const report = await scanCard(card, true)
    expect(report.screen).toMatchObject({ status: 'known', panel: 'Sample panel', models: ['Sample handheld'], mayBeClone: false })
    expect(report.layout).toBe('system-and-games')
    expect(report.cloneHint).toBeNull()
    expect(report.isSample).toBe(true)
  })

  it('says unknown when the start-up file has no readable sequence', async () => {
    await writeFile(boot('rk3326-r35s-linux.dtb'), makeDtb('Plain', ['rockchip,rk3326']))
    const report = await scanCard(card)
    expect(report.screen.status).toBe('unknown')
    expect(report.screen.evidence[0]).toContain('None of the hardware files in use')
  })

  it('keeps bios and backup folders out of the console list', async () => {
    const report = await scanCard(card)
    const folders = report.consoles.map((c) => c.folder)
    expect(folders).not.toContain('bios')
    expect(folders).not.toContain('backup')
    expect(await readdir(join(folder, 'EASYROMS'))).toEqual(expect.arrayContaining(['bios', 'backup']))
  })

  it('reports a card with no games partition as system-only and keeps the two-card note', async () => {
    const report = await scanCard({ ...card, partitions: card.partitions.filter((p) => p.label !== 'EASYROMS') })
    expect(report.layout).toBe('system-only')
    expect(report.notes).toEqual([
      'No readable games partition was found. On a two-card handheld, games may be on the other card.'
    ])
  })

  it('reads a second card that holds only games, with no start-up complaint', async () => {
    const games = join(folder, 'second')
    await mkdir(join(games, 'gba'), { recursive: true })
    await mkdir(join(games, 'nes'))
    await mkdir(join(games, 'snes'))
    await writeFile(join(games, 'gba', 'Test.zip'), '')
    const second: Drive = {
      ...card,
      id: 'second',
      partitions: [{ label: 'GAMES', filesystem: 'exFAT', size: 1e9, mountPath: games }]
    }
    const report = await scanCard(second)
    expect(report.layout).toBe('games-only')
    expect(report.notes).toEqual(['This looks like a second card that holds only games.'])
    expect(report.consoles).toEqual([expect.objectContaining({ folder: 'gba', games: 1 })])
    expect(report.chip.chip).toBe('unknown')
  })

  it('treats an unlabelled second card with three console folders as the games partition', async () => {
    const games = join(folder, 'tf2')
    for (const name of ['gba', 'nes', 'psx']) await mkdir(join(games, name), { recursive: true })
    await writeFile(join(games, 'nes', 'Mario.zip'), '')
    const tf2: Drive = {
      ...card,
      id: 'tf2',
      partitions: [{ label: null, filesystem: 'FAT32', size: 2e9, mountPath: games }]
    }
    expect(await findGamesPartition(tf2)).toBe(tf2.partitions[0])
    expect((await scanCard(tf2)).layout).toBe('games-only')
    const withBoot: Drive = { ...card, partitions: [card.partitions[0]!, ...tf2.partitions] }
    const report = await scanCard(withBoot)
    expect(report.layout).toBe('system-and-games')
    expect(report.consoles.find((c) => c.folder === 'nes')!.games).toBe(1)
  })

  it('does not take a partition with only two console folders for the games partition', async () => {
    const other = join(folder, 'other')
    await mkdir(join(other, 'gba'), { recursive: true })
    await mkdir(join(other, 'nes'))
    const drive: Drive = { ...card, partitions: [{ label: null, filesystem: 'FAT32', size: 1e9, mountPath: other }] }
    expect(await findGamesPartition(drive)).toBeUndefined()
    expect((await withGamesPartition(drive)).partitions[0]!.label).toBeNull()
  })

  it('does not take the start-up partition for the games partition', async () => {
    await mkdir(join(folder, 'BOOT', 'gba'), { recursive: true })
    await mkdir(join(folder, 'BOOT', 'nes'))
    await mkdir(join(folder, 'BOOT', 'snes'))
    const drive: Drive = { ...card, partitions: [{ label: null, filesystem: 'FAT32', size: 1e9, mountPath: join(folder, 'BOOT') }] }
    expect(await findGamesPartition(drive)).toBeUndefined()
  })
})

describe('withGamesPartition', () => {
  it('labels a console-folder partition EASYROMS without changing the drive it was given', async () => {
    const games = join(folder, 'tf2')
    for (const name of ['gba', 'nes', 'psx']) await mkdir(join(games, name), { recursive: true })
    const partitions = [{ label: null, filesystem: 'FAT32', size: 2e9, mountPath: games }]
    const drive: Drive = { ...card, partitions }
    const labelled = await withGamesPartition(drive)
    expect(labelled.partitions[0]!.label).toBe('EASYROMS')
    expect(drive.partitions[0]!.label).toBeNull()
  })

  it('returns the same drive when a games partition already has a known label', async () => {
    expect(await withGamesPartition(card)).toBe(card)
  })

  it('leaves a drive with no console-folder partition as it is', async () => {
    const drive: Drive = { ...card, partitions: [{ label: 'DATA', filesystem: 'exFAT', size: 1e9, mountPath: null }] }
    expect(await withGamesPartition(drive)).toBe(drive)
  })
})

describe('hardware files on BOOT', () => {
  const good = () => makeDtb('Test handheld', ['rockchip,rk3326'])

  it('gives each file its size and changed date', async () => {
    await utimes(boot('rk3326-r35s-linux.dtb'), new Date(2025, 2, 4, 12), new Date(2025, 2, 4, 12))
    const report = await scanCard(card)
    expect(report.dtbs[0]).toMatchObject({ name: 'rk3326-r35s-linux.dtb', modified: '2025-03-04', problem: null, readable: true })
    expect(report.dtbs[0]!.size).toBeGreaterThan(0)
  })

  it('says why a damaged, empty or renamed file is not usable, and goes on with the rest', async () => {
    await writeFile(boot('empty.dtb'), Buffer.alloc(0))
    await writeFile(boot('renamed.dtb'), 'this is a text file, not a device tree, and it is long enough to pass the size check')
    const cut = Buffer.alloc(64)
    cut.writeUInt32BE(0xd00dfeed, 0)
    cut.writeUInt32BE(100_000, 4) // says it is 100,000 bytes long; this file is 64
    await writeFile(boot('cut.dtb'), cut)
    const report = await scanCard(card)
    const byName = Object.fromEntries(report.dtbs.map((d) => [d.name, d]))
    expect(byName['empty.dtb']).toMatchObject({ problem: 'empty', readable: false })
    expect(byName['renamed.dtb']).toMatchObject({ problem: 'not-a-device-tree', readable: false })
    expect(byName['cut.dtb']).toMatchObject({ problem: 'cut-off', readable: false })
    expect(byName['rk3326-r35s-linux.dtb']).toMatchObject({ problem: null, readable: true, active: true })
  })

  it('flags a file over the size limit as too large, not unreadable', async () => {
    await writeFile(boot('huge.dtb'), Buffer.alloc(4 * 1024 * 1024 + 1))
    const report = await scanCard(card)
    expect(report.dtbs.find((d) => d.name === 'huge.dtb')).toMatchObject({ problem: 'too-large', sha256: '' })
  })

  it('lists .orig, .tony and boot.ini and sub-folder .dtb files without reading them as hardware', async () => {
    await writeFile(boot('rk3326-r35s-linux.dtb.orig'), good())
    await writeFile(boot('old.TONY'), 'x')
    await writeFile(boot('._rk3326-r35s-linux.dtb'), good())
    await mkdir(join(boot(''), 'extra'), { recursive: true })
    await writeFile(join(boot(''), 'extra', 'panel.DTB'), good())
    const { dtbs, otherFiles } = await scanBoot(join(folder, 'BOOT'))
    expect(dtbs.map((d) => d.name)).toEqual(['rk3326-r35s-linux.dtb'])
    expect(otherFiles.map((f) => [f.path, f.kind])).toEqual([
      ['boot.ini', 'boot.ini'],
      ['extra/panel.DTB', 'dtb'],
      ['old.TONY', 'tony'],
      ['rk3326-r35s-linux.dtb.orig', 'orig']
    ])
  })

  it('says so, in a note, for a folder it would not look into, instead of showing nothing', async () => {
    await mkdir(join(boot(''), 'd1', 'd2', 'd3', 'd4', 'd5'), { recursive: true })
    await writeFile(join(boot(''), 'd1', 'd2', 'd3', 'd4', 'd5', 'deep.orig'), 'x')
    const report = await scanCard(card)
    expect(report.otherFiles.some((f) => f.path.endsWith('deep.orig'))).toBe(false)
    expect(report.notes.join(' ')).toContain('"d1/d2/d3/d4/d5"')
  })

  it('shows no DTB as none, and a card with many files still lists them all', async () => {
    await rm(boot('rk3326-r35s-linux.dtb'))
    expect((await scanCard(card)).dtbs).toEqual([])
    for (let i = 0; i < 30; i++) await writeFile(boot(`panel-${i}.dtb`), good())
    expect((await scanCard(card)).dtbs).toHaveLength(30)
  })

  it('leaves the card exactly as it was', async () => {
    const listing = async () => {
      const names = (await readdir(join(folder, 'BOOT'))).sort()
      const out: string[] = []
      for (const n of names) {
        const info = await stat(boot(n))
        out.push(`${n}:${info.size}:${info.mtimeMs}`)
      }
      return out.join('\n')
    }
    const before = await listing()
    await scanCard(card)
    expect(await listing()).toBe(before)
  })
})
