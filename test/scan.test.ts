import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { dtbsNamedInBootIni } from '../src/core/identify'
import { makeDtb, makeSampleCard } from '../src/core/sample'
import { scanCard } from '../src/core/scan'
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

  it('goes by the file in use when a card holds several', async () => {
    await writeFile(boot('spare.dtb'), makeDtb('Spare', ['allwinner,sun8i-a33']))
    expect((await scanCard(card)).chip.chip).toBe('rk3326')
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
    await mkdir(join(nes, 'images'))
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
