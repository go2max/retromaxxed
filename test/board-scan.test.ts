import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { makeDtb, makeSampleCard } from '../src/core/sample'
import { scanCard } from '../src/core/scan'
import type { Drive } from '../src/core/types'

let folder: string
let card: Drive
const boot = (name: string) => join(folder, 'BOOT', name)

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'studio-board-'))
  card = await makeSampleCard(folder)
})
afterEach(() => rm(folder, { recursive: true, force: true }))

describe('scanCard: board answer', () => {
  it('never shows the sample card as genuine', async () => {
    const report = await scanCard(card, true)
    expect(report.board?.answer).not.toBe('known')
    expect(report.board?.answer).toBe('cant-tell')
  })

  it('says likely clone for a clone file, and lists the file it is based on', async () => {
    await writeFile(boot('rf3536k4ka.dtb'), makeDtb('Clone', ['rockchip,rk3326']))
    await writeFile(boot('boot.ini'), 'setenv fdt rf3536k4ka.dtb\n')
    const report = await scanCard(card)
    expect(report.board).toMatchObject({ answer: 'likely-clone', board: null, v20Clone: false })
    expect(report.board!.basedOn).toContain('rf3536k4ka.dtb')
  })

  it('says blank for a card with an empty, mounted partition and no known labels', async () => {
    const empty = join(folder, 'empty')
    await mkdir(empty)
    const blank: Drive = { ...card, partitions: [{ label: null, filesystem: 'vfat', size: 1, mountPath: empty }] }
    const report = await scanCard(blank)
    expect(report.board).toMatchObject({ answer: 'blank', basedOn: [] })
  })

  it('says can\'t tell, not blank, when the start-up folder cannot be read', async () => {
    const gone = join(folder, 'gone')
    const broken: Drive = { ...card, partitions: [{ label: null, filesystem: 'vfat', size: 1, mountPath: gone }] }
    const report = await scanCard(broken)
    expect(report.board?.answer).toBe('cant-tell')
  })
})
