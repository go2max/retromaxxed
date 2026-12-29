import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile, lstat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { applyModel, imagesSizeFor, listModels, ORIGINALS_FOLDER, pickModel, planModel } from '../src/core/models'
import { cstring, makeDtb } from '../src/core/sample'
import type { Partition } from '../src/core/types'

const sha = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex')
/** Screen keys are the SHA-256 of the panel-init-sequence value. These two stand for two different screens. */
const PANEL_A = cstring('panel-A-init-test')
const PANEL_B = cstring('panel-B-init-test')
const KEY_A = sha(PANEL_A)
const KEY_B = sha(PANEL_B)

let root: string

/** Whether this computer lets a test make a link. Windows often needs a privilege for that. */
async function probeLinks(): Promise<boolean> {
  const dir = await mkdtemp(join(tmpdir(), 'models-link-'))
  try {
    await writeFile(join(dir, 'target'), 'x')
    await symlink(join(dir, 'target'), join(dir, 'link'))
    return true
  } catch {
    return false
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
const linkWorks = await probeLinks()

/** A small fake start-up partition, the way a new card's BOOT partition looks. Returns its folder. */
async function makeCard(): Promise<string> {
  const card = await mkdtemp(join(root, 'card-'))
  const put = async (rel: string, data: Buffer | string) => {
    const full = join(card, rel)
    await mkdir(join(full, '..'), { recursive: true })
    await writeFile(full, data)
  }
  // The card's own start-up files (the ones a new image brings). Its r36_devices.ini marks a known layout.
  await put('dtb/r36_devices.ini', '[Test device]\nvariant = r36s\n')
  await put('boot.ini', 'setenv old "yes"\n')
  await put('Image', 'kernel-bytes')
  await put('rk3326-r36s-linux.dtb', 'old-root-dtb')
  await put('extra-old.dtb', 'old-spare-dtb')
  await put('logo.bmp', 'old-logo')
  // Boot images, by screen size.
  for (const size of ['640', '720', '1024', '1280']) {
    await put(`dtb/images/${size}/logo.bmp`, `logo-${size}`)
    await put(`dtb/images/${size}/low_battery.bmp`, `battery-${size}`)
  }
  // Model folders: dtb/<group>/<board>/ with a boot.ini and hardware files.
  await put('dtb/r36s/R36S-V21 2024-12-18 2551/boot.ini', 'boot for A')
  await put('dtb/r36s/R36S-V21 2024-12-18 2551/rk3326-r36s-linux.dtb', makeDtb('Model A', ['rockchip,rk3326'], { panelInit: PANEL_A }))
  await put('dtb/r36s/R36S-V21 2024-12-18 2551/rg351mp-uboot.dtb', makeDtb('Model A uboot', ['rockchip,rk3326']))
  await put('dtb/r36s/HL-R36H-ProMax-V20 2025-11-18/boot.ini', 'boot for ProMax')
  await put('dtb/r36s/HL-R36H-ProMax-V20 2025-11-18/rk3326-r36s-linux.dtb', makeDtb('ProMax', ['rockchip,rk3326'], { panelInit: PANEL_B }))
  await put('dtb/r36s/R36S-Plus-V20 2025-03-18 2551/boot.ini', 'boot for plus')
  await put('dtb/r36s/R36S-Plus-V20 2025-03-18 2551/rk3326-r36s-linux.dtb', makeDtb('Plus', ['rockchip,rk3326']))
  await put('dtb/r36s/HL-R50H-V11 2026-03-31 2617/boot.ini', 'boot for R50H')
  await put('dtb/r36s/HL-R50H-V11 2026-03-31 2617/rk3326-r36s-linux.dtb', makeDtb('R50H', ['rockchip,rk3326']))
  await put('dtb/r36s/HL-R50S-V30 2025-12-18/boot.ini', 'boot for R50S')
  await put('dtb/r36s/HL-R50S-V30 2025-12-18/rk3326-r36s-linux.dtb', makeDtb('R50S', ['rockchip,rk3326']))
  await put('dtb/clone/G80CA-MB V1.2-20250423 Panel 8/boot.ini', 'boot for clone')
  await put('dtb/clone/G80CA-MB V1.2-20250423 Panel 8/rk3326-r36s-linux.dtb', makeDtb('Clone', ['rockchip,rk3326'], { panelInit: PANEL_A }))
  await put('dtb/soysauce/Y3506_V03_20241210/boot.ini', 'boot for soy v03')
  await put('dtb/soysauce/Y3506_V03_20241210/rk3326-r36s-linux.dtb', makeDtb('Soy v03', ['rockchip,rk3326']))
  await put('dtb/soysauce/Y3506_V05_20251215 2551/boot.ini', 'boot for soy')
  await put('dtb/soysauce/Y3506_V05_20251215 2551/rk3326-r36s-linux.dtb', makeDtb('Soy', ['rockchip,rk3326']))
  // Not model folders: no boot.ini.
  await put('dtb/r36s/Not-A-Model/rk3326-r36s-linux.dtb', makeDtb('Stray', ['rockchip,rk3326']))
  return card
}

/** Every file and folder under the card, with the hash of each file. Used to prove a card is unchanged. */
async function snapshot(dir: string, rel = ''): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  for (const name of await readdir(join(dir, rel))) {
    const path = rel === '' ? name : `${rel}/${name}`
    const info = await lstat(join(dir, path))
    if (info.isDirectory()) {
      out[`${path}/`] = 'dir'
      Object.assign(out, await snapshot(dir, path))
    } else if (info.isFile()) {
      out[path] = sha(await readFile(join(dir, path)))
    } else {
      out[path] = 'link'
    }
  }
  return out
}

function partitionOf(card: string, label: string | null = 'BOOT'): Partition {
  return { label, filesystem: 'FAT32', size: null, mountPath: card }
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'models-test-'))
})

afterAll(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('imagesSizeFor', () => {
  it('follows the script: ProMax, R45H and R46H get 1024; R36S-Plus 720; R50H 1280; everything else 640', () => {
    expect(imagesSizeFor('HL-R36H-ProMax-V20 2025-11-18')).toBe('1024')
    expect(imagesSizeFor('HL-R45H-V22 2026-03-09')).toBe('1024')
    expect(imagesSizeFor('HL-R46H-V20 2025-09-09')).toBe('1024')
    expect(imagesSizeFor('R36S-Plus-V20 2025-03-18 2551')).toBe('720')
    expect(imagesSizeFor('HL-R50H-V11 2026-03-31 2617')).toBe('1280')
    expect(imagesSizeFor('HL-R50S-V30 2025-12-18')).toBe('640')
    expect(imagesSizeFor('R36S-V22 2024-12-18')).toBe('640')
    expect(imagesSizeFor('g80ca-mb v1.2-20250423 panel 8')).toBe('640')
  })
})

describe('listModels', () => {
  it('lists dtb/<group>/<board>/ folders that have a boot.ini, with their group', async () => {
    const card = await makeCard()
    const models = await listModels(card, [])
    const folders = models.map((m) => m.folder)
    expect(folders).toContain('dtb/r36s/R36S-V21 2024-12-18 2551')
    expect(folders).toContain('dtb/clone/G80CA-MB V1.2-20250423 Panel 8')
    expect(folders).toContain('dtb/soysauce/Y3506_V05_20251215 2551')
    expect(folders).not.toContain('dtb/r36s/Not-A-Model')
    expect(folders.some((f) => f.startsWith('dtb/images'))).toBe(false)
    const a = models.find((m) => m.board === 'R36S-V21 2024-12-18 2551')!
    expect(a.group).toBe('original')
    expect(models.find((m) => m.board === 'Y3506_V05_20251215 2551')?.group).toBe('soy-sauce')
    expect(models.find((m) => m.group === 'clone')?.board).toBe('G80CA-MB V1.2-20250423 Panel 8')
  })

  it('marks folders whose .dtb screen matches an old screen key, and lists them first', async () => {
    const card = await makeCard()
    const models = await listModels(card, [KEY_A])
    expect(models.filter((m) => m.sameScreen).map((m) => m.board).sort()).toEqual([
      'G80CA-MB V1.2-20250423 Panel 8',
      'R36S-V21 2024-12-18 2551'
    ])
    expect(models.slice(0, 2).every((m) => m.sameScreen)).toBe(true)
    expect(models.slice(2).some((m) => m.sameScreen)).toBe(false)
    // Original before clone, as the group order says.
    expect(models[0]!.group).toBe('original')
  })

  it('finds nothing as a same-screen match when the old card has no screen keys', async () => {
    const card = await makeCard()
    const models = await listModels(card, [])
    expect(models.some((m) => m.sameScreen)).toBe(false)
  })

  it('returns nothing for a partition without a dtb tree', async () => {
    const card = await mkdtemp(join(root, 'empty-'))
    expect(await listModels(card, [KEY_A])).toEqual([])
  })

  it('lists arkos4clone consoles/<device>/ folders with no group', async () => {
    const card = await makeCard()
    await mkdir(join(card, 'consoles', 'r36max type1'), { recursive: true })
    await writeFile(join(card, 'consoles', 'r36max type1', 'boot.ini'), 'x')
    const found = (await listModels(card, [])).find((m) => m.folder === 'consoles/r36max type1')
    expect(found).toEqual({ folder: 'consoles/r36max type1', board: 'r36max type1', group: null, sameScreen: false })
  })

  it.skipIf(!linkWorks)('does not follow a link to a model folder', async () => {
    const card = await makeCard()
    await symlink(join(card, 'dtb/r36s/R36S-V21 2024-12-18 2551'), join(card, 'dtb/r36s/Linked-Model'), 'junction')
    const models = await listModels(card, [KEY_A])
    expect(models.map((m) => m.folder)).not.toContain('dtb/r36s/Linked-Model')
  })

  it('only reads: the card is the same before and after', async () => {
    const card = await makeCard()
    const before = await snapshot(card)
    await listModels(card, [KEY_A, KEY_B])
    await planModel(partitionOf(card), 'dtb/r36s/R36S-V21 2024-12-18 2551')
    expect(await snapshot(card)).toEqual(before)
  })
})

describe('case-insensitive folder names', () => {
  it('finds a folder whose name differs only in case, and uses the card spelling in the plan', async () => {
    const card = await makeCard()
    const plan = await planModel(partitionOf(card), 'dtb/soysauce/y3506_v03_20241210')
    expect(plan.refusal).toBeNull()
    expect(plan.folder).toBe('dtb/soysauce/Y3506_V03_20241210')
    expect(plan.board).toBe('Y3506_V03_20241210')
    expect(plan.group).toBe('soy-sauce')
    const outcome = await applyModel(partitionOf(card), 'dtb/soysauce/y3506_v03_20241210')
    expect(outcome.status).toBe('done')
    expect(await readFile(join(card, 'boot.ini'), 'utf8')).toBe('boot for soy v03')
  })

  it('refuses a folder name that matches nothing', async () => {
    const card = await makeCard()
    expect((await planModel(partitionOf(card), 'dtb/soysauce/y3506_v09_nothing')).refusal).toMatch(/not a model folder on this card/)
  })
})

describe('pickModel', () => {
  it('picks the one folder whose screen matches', async () => {
    const card = await makeCard()
    const models = await listModels(card, [KEY_B])
    expect(pickModel(models)).toEqual({ status: 'picked', folder: 'dtb/r36s/HL-R36H-ProMax-V20 2025-11-18' })
  })

  it('returns the list when several folders match', async () => {
    const card = await makeCard()
    const models = await listModels(card, [KEY_A])
    const picked = pickModel(models)
    expect(picked.status).toBe('choose')
    if (picked.status === 'choose') expect(picked.folders).toHaveLength(models.length)
  })

  it('returns the list when none match', async () => {
    const card = await makeCard()
    const picked = pickModel(await listModels(card, []))
    expect(picked.status).toBe('choose')
  })
})

describe('planModel', () => {
  it('plans the script steps for a model: images from the screen size, model files, originals moved aside', async () => {
    const card = await makeCard()
    const plan = await planModel(partitionOf(card), 'dtb/r36s/R36S-V21 2024-12-18 2551')
    expect(plan.refusal).toBeNull()
    expect(plan.imagesFolder).toBe('dtb/images/640')
    expect(plan.writes.map((w) => w.name).sort()).toEqual(['boot.ini', 'logo.bmp', 'low_battery.bmp', 'rg351mp-uboot.dtb', 'rk3326-r36s-linux.dtb'])
    // The script deletes every root .dtb, and overwrites boot.ini and logo.bmp. Those are moved aside, not deleted.
    expect(plan.moveAside).toEqual(['boot.ini', 'extra-old.dtb', 'logo.bmp', 'rk3326-r36s-linux.dtb'])
    // The kernel is not part of the model, so it is left alone.
    expect(plan.moveAside).not.toContain('Image')
    expect(plan.writes.find((w) => w.name === 'logo.bmp')!.from).toContain(join('dtb', 'images', '640'))
    expect(plan.bytes).toBe(plan.writes.reduce((n, w) => n + w.bytes, 0))
  })

  it('takes the boot images for ProMax, R36S-Plus and R50H from the matching folders', async () => {
    const card = await makeCard()
    const cases: [string, string][] = [
      ['dtb/r36s/HL-R36H-ProMax-V20 2025-11-18', 'dtb/images/1024'],
      ['dtb/r36s/R36S-Plus-V20 2025-03-18 2551', 'dtb/images/720'],
      ['dtb/r36s/HL-R50H-V11 2026-03-31 2617', 'dtb/images/1280'],
      ['dtb/r36s/HL-R50S-V30 2025-12-18', 'dtb/images/640']
    ]
    for (const [folder, images] of cases) {
      const plan = await planModel(partitionOf(card), folder)
      expect(plan.imagesFolder, folder).toBe(images)
      const logo = plan.writes.find((w) => w.name === 'logo.bmp')!
      expect(logo.from, folder).toBe(join(card, ...images.split('/'), 'logo.bmp'))
    }
  })

  it('refuses a partition with no dtb tree or no dtb/r36_devices.ini', async () => {
    const card = await makeCard()
    await rm(join(card, 'dtb', 'r36_devices.ini'))
    expect((await planModel(partitionOf(card), 'dtb/r36s/R36S-V21 2024-12-18 2551')).refusal).toMatch(/does not look like a new card/)
    const bare = await mkdtemp(join(root, 'bare-'))
    expect((await planModel(partitionOf(bare), 'dtb/r36s/R36S-V21 2024-12-18 2551')).refusal).toMatch(/does not look like a new card/)
  })

  it('does not need a boot.ini in the root of an unselected card', async () => {
    const card = await makeCard()
    await rm(join(card, 'boot.ini'))
    expect((await planModel(partitionOf(card), 'dtb/r36s/R36S-V21 2024-12-18 2551')).refusal).toBeNull()
  })

  it('refuses a games or other-system partition by its label', async () => {
    const card = await makeCard()
    for (const label of ['EASYROMS', 'EEROMS', 'EmuELEC']) {
      expect((await planModel(partitionOf(card, label), 'dtb/r36s/R36S-V21 2024-12-18 2551')).refusal, label).toMatch(/not the start-up partition/)
    }
  })

  it('lets another model be chosen, keeping every earlier set of files', async () => {
    const card = await makeCard()
    const first = await applyModel(partitionOf(card), 'dtb/r36s/R36S-V21 2024-12-18 2551')
    const second = await applyModel(partitionOf(card), 'dtb/clone/G80CA-MB V1.2-20250423 Panel 8')
    expect([first.status, second.status]).toEqual(['done', 'done'])
    expect(await readFile(join(card, 'boot.ini'), 'utf8')).toBe('boot for clone')
    expect(await readFile(join(card, ORIGINALS_FOLDER, 'boot.ini'), 'utf8')).toBe('setenv old "yes"\n')
    expect(await readFile(join(card, `${ORIGINALS_FOLDER}-2`, 'boot.ini'), 'utf8')).toBe('boot for A')
  })

  it('refuses a model whose boot.ini asks for a hardware file it does not bring', async () => {
    const card = await makeCard()
    const ini = join(card, 'dtb/r36s/R36S-V21 2024-12-18 2551/boot.ini')
    await writeFile(ini, 'load mmc 1:1 ${dtb_loadaddr} rk3326-rg351mp-linux.dtb\n')
    expect((await planModel(partitionOf(card), 'dtb/r36s/R36S-V21 2024-12-18 2551')).refusal).toMatch(/incomplete/)
    await writeFile(ini, 'load mmc 1:1 ${dtb_loadaddr} rk3326-r36s-linux.dtb\n')
    expect((await planModel(partitionOf(card), 'dtb/r36s/R36S-V21 2024-12-18 2551')).refusal).toBeNull()
  })

  it('refuses a folder with no boot.ini, a folder with a subfolder, a folder name it does not know', async () => {
    const card = await makeCard()
    expect((await planModel(partitionOf(card), 'dtb/r36s/Not-A-Model')).refusal).toMatch(/not a model folder/)
    await mkdir(join(card, 'dtb/r36s/R36S-V21 2024-12-18 2551/sub'))
    expect((await planModel(partitionOf(card), 'dtb/r36s/R36S-V21 2024-12-18 2551')).refusal).toMatch(/subfolder/)
    expect((await planModel(partitionOf(card), '../etc')).refusal).toMatch(/not a model folder this app knows/)
    expect((await planModel(partitionOf(card), 'dtb\\r36s\\R36S-V21 2024-12-18 2551')).refusal).toMatch(/not a model folder this app knows/)
    expect((await planModel(partitionOf(card), 'consoles/anything')).refusal).toMatch(/kernel and logo/)
  })

  it('refuses a partition that is not mounted', async () => {
    expect((await planModel({ label: 'BOOT', filesystem: null, size: null, mountPath: null }, 'dtb/r36s/x')).refusal).toMatch(/not readable/)
  })
})

describe('applyModel', () => {
  it('writes the model, moves the originals to rk3326-studio-original/, and reads every file back', async () => {
    const card = await makeCard()
    const before = await snapshot(card)
    const outcome = await applyModel(partitionOf(card), 'dtb/r36s/R36S-V21 2024-12-18 2551')
    expect(outcome.status).toBe('done')
    if (outcome.status !== 'done') return
    expect(outcome.copied).toBe(5)
    expect(outcome.moved.sort()).toEqual(['boot.ini', 'extra-old.dtb', 'logo.bmp', 'rk3326-r36s-linux.dtb'])

    // The new files are in place, with the model's contents.
    expect(await readFile(join(card, 'boot.ini'), 'utf8')).toBe('boot for A')
    expect(await readFile(join(card, 'logo.bmp'), 'utf8')).toBe('logo-640')
    expect(await readFile(join(card, 'low_battery.bmp'), 'utf8')).toBe('battery-640')
    expect(sha(await readFile(join(card, 'rk3326-r36s-linux.dtb')))).toBe(sha(makeDtb('Model A', ['rockchip,rk3326'], { panelInit: PANEL_A })))
    expect(await readFile(join(card, 'Image'), 'utf8')).toBe('kernel-bytes')
    expect(await stat(join(card, 'extra-old.dtb')).catch(() => null)).toBeNull()

    // The originals are kept, byte for byte, in the folder.
    const kept = join(card, ORIGINALS_FOLDER)
    expect(await readFile(join(kept, 'rk3326-r36s-linux.dtb'), 'utf8')).toBe('old-root-dtb')
    expect(await readFile(join(kept, 'extra-old.dtb'), 'utf8')).toBe('old-spare-dtb')
    expect(await readFile(join(kept, 'logo.bmp'), 'utf8')).toBe('old-logo')
    expect(await readFile(join(kept, 'boot.ini'), 'utf8')).toBe('setenv old "yes"\n')
    expect(before['boot.ini']).toBe(sha('setenv old "yes"\n'))
  })

  it('puts everything back when a file fails to write part-way', async () => {
    const card = await makeCard()
    const before = await snapshot(card)
    const outcome = await applyModel(partitionOf(card), 'dtb/r36s/R36S-V21 2024-12-18 2551', {
      afterWrite: (_path, index) => {
        if (index === 2) throw new Error('simulated write failure')
      }
    })
    expect(outcome).toMatchObject({ status: 'failed', reason: 'other', copied: 2, restored: true })
    expect(await snapshot(card)).toEqual(before)
  })

  it('puts everything back when a file reads back different from what was written', async () => {
    const card = await makeCard()
    const before = await snapshot(card)
    const outcome = await applyModel(partitionOf(card), 'dtb/r36s/R36S-V21 2024-12-18 2551', {
      afterWrite: async (path, index) => {
        if (index === 3) await writeFile(path, 'junk that is not the file')
      }
    })
    expect(outcome).toMatchObject({ status: 'failed', reason: 'other', copied: 3, restored: true })
    expect(await snapshot(card)).toEqual(before)
  })

  it('changes nothing for a folder it refuses', async () => {
    const card = await makeCard()
    const before = await snapshot(card)
    const outcome = await applyModel(partitionOf(card), 'dtb/r36s/Not-A-Model')
    expect(outcome).toMatchObject({ status: 'failed', reason: 'not-allowed', copied: 0 })
    expect(await snapshot(card)).toEqual(before)
  })

  it('applies the ProMax folder with its own boot image and screen', async () => {
    const card = await makeCard()
    const outcome = await applyModel(partitionOf(card), 'dtb/r36s/HL-R36H-ProMax-V20 2025-11-18')
    expect(outcome.status).toBe('done')
    expect(await readFile(join(card, 'logo.bmp'), 'utf8')).toBe('logo-1024')
    expect(await readFile(join(card, 'boot.ini'), 'utf8')).toBe('boot for ProMax')
  })
})

/* ---------- Differences between folders that share a screen ---------- */

import { walkDtb } from '../src/core/dtb'
import { describeDifferences, factsOf, kindOf } from '../src/core/models'
import { encodeDtb, type DtbItem } from '../src/core/sample'

const u32 = (n: number) => {
  const b = Buffer.alloc(4)
  b.writeUInt32BE(n)
  return b
}

/** A small hardware file: the model name, the screen, a battery, and a joypad. */
function hardware(opts: { model: string; capacity: number; joypad: string; amux?: number }): Buffer {
  const items: DtbItem[] = [
    { prop: 'model', value: cstring(opts.model) },
    { prop: 'compatible', value: cstring('rockchip,rk3326') },
    { prop: 'panel-init-sequence', value: PANEL_A },
    { node: 'battery', items: [{ prop: 'design_capacity', value: u32(opts.capacity) }] },
    {
      node: 'odroidgo3-joypad',
      items: [
        { prop: 'compatible', value: cstring('odroidgo3-joypad') },
        { prop: 'joypad-name', value: cstring(opts.joypad) },
        { prop: 'io-channel-names', value: cstring('amux_adc') },
        { prop: 'amux-count', value: u32(opts.amux ?? 3) }
      ]
    }
  ]
  return encodeDtb({ node: '', items })
}

/** A card with the given folders. Each folder has a boot.ini naming its hardware file. */
async function hardwareCard(folders: Record<string, Buffer | null>): Promise<string> {
  const card = await mkdtemp(join(root, 'diff-'))
  for (const [name, bytes] of Object.entries(folders)) {
    const dir = join(card, 'dtb', 'r36s', name)
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'boot.ini'), `setenv dtb "rk3326-r36s-linux.dtb"\n`)
    if (bytes !== null) await writeFile(join(dir, 'rk3326-r36s-linux.dtb'), bytes)
  }
  return card
}

describe('walkDtb', () => {
  it('lists every property with its node path, and numbers repeated names', () => {
    const bytes = encodeDtb({
      node: '',
      items: [
        { prop: 'model', value: cstring('m') },
        { node: 'pad', items: [{ prop: 'gpios', value: u32(1) }, { prop: 'gpios', value: u32(2) }] }
      ]
    })
    const w = walkDtb(bytes)!
    expect(w.complete).toBe(true)
    expect(w.properties.map((p) => `${p.path}|${p.name}|${p.index}`)).toEqual(['/|model|0', '/pad|gpios|0', '/pad|gpios|1'])
  })

  it('returns null for bytes that are not a DTB, and incomplete for a damaged one', () => {
    expect(walkDtb(Buffer.alloc(100))).toBeNull()
    const bytes = hardware({ model: 'x', capacity: 1, joypad: 'p' })
    const cut = Buffer.from(bytes.subarray(0, bytes.length - 40))
    const w = walkDtb(cut)
    expect(w === null || w.complete === false).toBe(true)
  })
})

describe('kindOf', () => {
  it('names the kind from the node path and property', () => {
    expect(kindOf('/', 'model')).toBe('name-only')
    expect(kindOf('/battery', 'design_capacity')).toBe('battery')
    expect(kindOf('/i2c@ff180000/pmic@20/charger', 'max_chrg_current')).toBe('battery')
    expect(kindOf('/odroidgo3-joypad', 'amux-count')).toBe('controls')
    expect(kindOf('/backlight', 'brightness-levels')).toBe('lights')
    expect(kindOf('/gpio_leds/heartbeat', 'gpios')).toBe('lights')
    expect(kindOf('/i2c@ff180000/pmic@20/codec', 'spk-volume')).toBe('sound')
    expect(kindOf('/dwmmc@ff370000', 'status')).toBe('storage')
    expect(kindOf('/dsi@ff450000/panel@0', 'status')).toBe('screen-timing')
    expect(kindOf('/ddr_timing', 'pd_idle')).toBe('other')
  })
})

describe('factsOf', () => {
  it('reads the joypad, amux and battery facts, and leaves out what is missing', () => {
    const walked = walkDtb(hardware({ model: 'a', capacity: 4000, joypad: 'GO-Pad', amux: 2 }))!
    const facts = factsOf(walked.properties)
    expect(facts.get('battery design capacity')).toBe(Buffer.from(u32(4000)).toString('hex'))
    expect(facts.get('joypad type')).toBe('odroidgo3-joypad|GO-Pad')
    expect(facts.has('amux gpios')).toBe(false)
    expect(facts.has('button gpios')).toBe(false)
  })
})

describe('describeDifferences', () => {
  it('groups folders by the kind of difference from a reference, and orders by the old card without removing any', async () => {
    const card = await hardwareCard({
      'Battery-100': hardware({ model: 'Same name', capacity: 100, joypad: 'pad-1' }),
      'Battery-200': hardware({ model: 'Same name', capacity: 200, joypad: 'pad-1' }),
      'Joypad-2': hardware({ model: 'Same name', capacity: 100, joypad: 'pad-2' }),
      'No-File': null
    })
    const models = await listModels(card, [KEY_A])
    const old = hardware({ model: 'Old', capacity: 100, joypad: 'pad-1' })
    const report = await describeDifferences(partitionOf(card), models.map((m) => ({ ...m, sameScreen: true })), old)

    expect(report.reference).toBe('dtb/r36s/Battery-100')
    const byFolder = new Map(report.groups.flatMap((g) => g.folders.map((f) => [f.board, { g, f }] as const)))
    expect(byFolder.get('Battery-100')!.f.kinds).toEqual([])
    expect(byFolder.get('Battery-200')!.f.kinds).toEqual(['battery'])
    expect(byFolder.get('Joypad-2')!.f.kinds).toEqual(['controls'])
    expect(byFolder.get('Battery-100')!.f.likeOldCard).toEqual({ matches: 3, compared: 3 })
    expect(byFolder.get('Battery-200')!.f.likeOldCard).toEqual({ matches: 2, compared: 3 })
    // The unreadable folder is kept, marked partial, with 'other'.
    expect(byFolder.get('No-File')!.f).toMatchObject({ partial: true, kinds: ['other'] })
    expect(report.groups.map((g) => g.kinds)).toEqual([[], ['battery'], ['controls'], ['other']])
  })

  it('only compares folders that share the screen', async () => {
    const card = await hardwareCard({ 'Only-One': hardware({ model: 'A', capacity: 1, joypad: 'p' }) })
    const models = await listModels(card, [])
    const report = await describeDifferences(partitionOf(card), models)
    expect(report.groups).toEqual([])
    expect(report.reference).toBeNull()
  })

  it('gives no old-card order when no old card is given', async () => {
    const card = await hardwareCard({ 'Only-One': hardware({ model: 'A', capacity: 1, joypad: 'p' }) })
    const models = (await listModels(card, [KEY_A])).map((m) => ({ ...m, sameScreen: true }))
    const report = await describeDifferences(partitionOf(card), models)
    expect(report.groups[0]!.folders[0]!.likeOldCard).toBeNull()
  })
})
