import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { identifyChip, RK3326_NAME } from '../src/core/identify'
import { readChipMemory } from '../src/main/move-state'
import { scanBoot } from '../src/core/scan'
import { makeDtb } from '../src/core/sample'
import type { DtbFile } from '../src/core/types'

// Issue #113: what the start-up files of a card say about its chip. Pure answers from scanBoot's own output.

let folder: string
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'studio-chip-'))
})
afterEach(() => rm(folder, { recursive: true, force: true }))

/** A start-up folder holding the given hardware files. Each is [file name, bytes]. */
async function bootWith(files: [string, Buffer][]): Promise<string> {
  const boot = join(folder, 'BOOT')
  await mkdir(boot, { recursive: true })
  for (const [name, bytes] of files) await writeFile(join(boot, name), bytes)
  return boot
}

const RK3326 = makeDtb('Board', ['rockchip,rk3326'])
const ALLWINNER = makeDtb('Board', ['allwinner,sun50i-a33'])

/** A file as scanBoot reports it, for the pure answer. */
function fake(name: string, compatible: string[], active = false): DtbFile {
  return { name, size: 100, sha256: '0'.repeat(64), compatible, model: null, screenKey: null, active, readable: true, modified: null, problem: null }
}

describe('identifyChip on what scanBoot found', () => {
  it('known: an RK3326 card says RK3326 or PX30, with the file named as evidence', async () => {
    const { dtbs } = await scanBoot(await bootWith([['rk3326-r36s.dtb', RK3326]]))
    const chip = identifyChip(dtbs)
    expect(chip.chip).toBe('rk3326')
    expect(RK3326_NAME).toBe('RK3326 or PX30')
    expect(chip.evidence[0]).toBe('rk3326-r36s.dtb says it is for RK3326 or PX30.')
  })

  it('known: a PX30 file counts as the same family', () => {
    expect(identifyChip([fake('px.dtb', ['rockchip,px30'])]).chip).toBe('rk3326')
  })

  it('other chip: a file that names an Allwinner chip is a different chip, and the answer says which', async () => {
    const { dtbs } = await scanBoot(await bootWith([['a33-board.dtb', ALLWINNER]]))
    expect(identifyChip(dtbs)).toMatchObject({ chip: 'other', found: 'an Allwinner chip' })
  })

  it('other chip: a RK3566 file is another chip', () => {
    expect(identifyChip([fake('r35.dtb', ['rockchip,rk3566'])])).toMatchObject({ chip: 'other', found: 'a Rockchip RK3566' })
  })

  it('mixed: files for two chips on one card are unknown, never a different chip', async () => {
    const { dtbs } = await scanBoot(await bootWith([['rk3326-r36s.dtb', RK3326], ['spare.dtb', ALLWINNER]]))
    const chip = identifyChip(dtbs)
    expect(chip.chip).toBe('unknown')
    expect(chip.found).toBeNull()
    expect(chip.evidence[0]).toContain('name different chips')
  })

  it('the file in use decides: an RK3326 file in use with a spare other-chip file is RK3326', () => {
    expect(identifyChip([fake('in-use.dtb', ['rockchip,rk3326'], true), fake('spare.dtb', ['allwinner,a33'])]).chip).toBe('rk3326')
  })

  it('the file in use decides: an other-chip file in use with a spare RK3326 file is a different chip', () => {
    expect(identifyChip([fake('in-use.dtb', ['allwinner,a33'], true), fake('spare.dtb', ['rockchip,rk3326'])])).toMatchObject({
      chip: 'other',
      found: 'an Allwinner chip'
    })
  })

  it('files in use that disagree are unknown', () => {
    expect(identifyChip([fake('a.dtb', ['rockchip,rk3326'], true), fake('b.dtb', ['allwinner,a33'], true)]).chip).toBe('unknown')
  })

  it('no file in use and both chips present is unknown', () => {
    expect(identifyChip([fake('a.dtb', ['rockchip,rk3326']), fake('b.dtb', ['allwinner,a33'])]).chip).toBe('unknown')
  })

  it('mixed: one file that names two chips is unknown', () => {
    expect(identifyChip([fake('both.dtb', ['rockchip,rk3326', 'allwinner,a33'])]).chip).toBe('unknown')
  })

  it('blank: a start-up part with no hardware files is unknown, with the reason', async () => {
    const { dtbs } = await scanBoot(await bootWith([['boot.ini', Buffer.from('odroidgoa\n')]]))
    expect(identifyChip(dtbs)).toEqual({ chip: 'unknown', found: null, evidence: ['No hardware files (.dtb) were found on the card.'] })
  })

  it('unreadable: a hardware file that is not a device tree is unknown, never a guess', async () => {
    const { dtbs } = await scanBoot(await bootWith([['junk.dtb', Buffer.from('this is not a device tree at all')]]))
    expect(identifyChip(dtbs).chip).toBe('unknown')
  })

  it('broken partition: an empty hardware file is unknown, never a guess', async () => {
    const { dtbs } = await scanBoot(await bootWith([['empty.dtb', Buffer.alloc(0)]]))
    expect(identifyChip(dtbs).chip).toBe('unknown')
  })

  it('broken partition: a cut-off device tree is unknown', async () => {
    const cut = RK3326.subarray(0, 60)
    const { dtbs } = await scanBoot(await bootWith([['cut.dtb', cut]]))
    expect(identifyChip(dtbs).chip).toBe('unknown')
  })

  it('no files at all is unknown', () => {
    expect(identifyChip([])).toMatchObject({ chip: 'unknown', found: null })
  })
})

describe('the saved chip memory', () => {
  const good = { chip: 'other', found: 'an Allwinner chip', evidence: ['a.dtb says it is for an Allwinner chip.'], readOn: '2026-12-20' }
  it('keeps a well-formed memory', () => {
    expect(readChipMemory(good)).toEqual(good)
  })
  it('treats a damaged memory as never read', () => {
    expect(readChipMemory(null)).toBeNull()
    expect(readChipMemory({ ...good, chip: 'bogus' })).toBeNull()
    expect(readChipMemory({ ...good, readOn: 'yesterday' })).toBeNull()
    expect(readChipMemory({ ...good, evidence: 'text' })).toBeNull()
    expect(readChipMemory({ ...good, found: 4 })).toBeNull()
  })
})

/** Every file under a folder with its bytes and modified time, so any write or new file shows. */
async function snapshotTree(dir: string): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  const walk = async (current: string) => {
    for (const name of await readdir(current)) {
      const full = join(current, name)
      const info = await stat(full)
      if (info.isDirectory()) {
        out.set(relative(dir, full) + '/', 'dir')
        await walk(full)
      } else {
        out.set(relative(dir, full), `${info.size}:${info.mtimeMs}:${(await readFile(full)).toString('hex')}`)
      }
    }
  }
  await walk(dir)
  return out
}

describe('the chip check writes nothing to the card', () => {
  it('reads a card with a device tree, boot settings and an unknown file, and leaves every byte and time the same', async () => {
    const boot = await bootWith([
      ['rk3326-r36s.dtb', RK3326],
      ['boot.ini', Buffer.from('setenv x 1\n')],
      ['notes.txt', Buffer.from('left by someone')]
    ])
    const before = await snapshotTree(join(folder, 'BOOT'))
    const { dtbs } = await scanBoot(boot)
    identifyChip(dtbs)
    const after = await snapshotTree(join(folder, 'BOOT'))
    expect(dtbs.length).toBe(1)
    expect(after).toEqual(before)
  })

  it('a card with nothing readable is still left alone', async () => {
    const boot = await bootWith([['rk3326-bad.dtb', Buffer.from('not a device tree')]])
    const before = await snapshotTree(join(folder, 'BOOT'))
    identifyChip((await scanBoot(boot)).dtbs)
    expect(await snapshotTree(join(folder, 'BOOT'))).toEqual(before)
  })
})
