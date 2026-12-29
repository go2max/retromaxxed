import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import * as yazl from 'yazl'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { bootFileHashes } from '../src/core/backup'
import {
  checkBlackScreen,
  checkStartUpFiles,
  diagnose,
  readLibrary,
  startUpNames,
  type Evidence,
  type LibraryFile
} from '../src/core/black-screen'
import { makeDtb, makeSampleCard, SAMPLE_PANEL_INIT } from '../src/core/sample'
import type { Drive, DtbFile, ScreenResult } from '../src/core/types'

const SAMPLE_KEY = 'b6cb1dea14b2929d86831af7f395beaad975fd943af8b493dcb38dd5d1507e23'
const OTHER_KEY = 'e'.repeat(64)
const SHA = 'f'.repeat(64)
const KNOWN: ScreenResult = { status: 'known', panel: 'Sample panel', models: ['Sample handheld'], mayBeClone: false, evidence: [] }
const UNKNOWN: ScreenResult = { status: 'unknown', panel: null, models: [], mayBeClone: false, evidence: [] }

function dtb(over: Partial<DtbFile> = {}): DtbFile {
  return {
    name: 'rk3326-r35s-linux.dtb',
    size: 1000,
    sha256: SHA,
    compatible: ['rockchip,rk3326'],
    model: null,
    screenKey: SAMPLE_KEY,
    active: true,
    readable: true,
    modified: null,
    problem: null,
    ...over
  }
}

function evidence(over: Partial<Evidence> = {}): Evidence {
  return {
    symptom: 'logo-then-black',
    recent: 'nothing',
    bootReadable: true,
    dtbs: [dtb()],
    chip: { chip: 'rk3326', found: null, evidence: [] },
    screen: KNOWN,
    cloneHint: null,
    startUp: { iniPresent: true, missing: [], otherStart: null },
    backup: null,
    library: [],
    ...over
  }
}

function causeOf(over: Partial<Evidence>) {
  return diagnose(evidence(over)).cause
}

const everything = (d: ReturnType<typeof diagnose>) => JSON.stringify(d)

describe('diagnose: which cause wins', () => {
  it('says a complete card is complete, not healthy, and that this does not prove the screen fits', () => {
    const d = diagnose(evidence({ symptom: 'nothing', recent: 'nothing' }))
    expect(d.cause).toBe('complete')
    expect(d.sureness).toBe('possible')
    expect(d.headline).toBe('The start-up files are complete.')
    expect(everything(d)).toContain('does not prove the file fits')
    expect(everything(d)).not.toContain('healthy')
    expect(d.explanation.join(' ')).toContain('Sample panel')
  })

  it('lists the four steps in order for a complete card: original card, wrong screen, charge, dead parts', () => {
    const d = diagnose(evidence({ symptom: 'nothing', recent: 'nothing' }))
    expect(d.steps.map((s) => s.text.split(' ')[0])).toEqual(['Try', 'Charge', 'Only'])
    expect(d.steps[0]!.text).toContain('original card')
    expect(d.steps[1]!.text).toContain('battery fully')
    expect(d.steps[2]!.text).toContain('dead battery')
  })

  it('gives the wrong-screen advice to a complete card after a new image', () => {
    const library: LibraryFile[] = [{ board: 'R36S-V12 Panel 4', compatible: ['rockchip,rk3326'], screenKey: SAMPLE_KEY }]
    const d = diagnose(evidence({ recent: 'new-image', backup: null, library }))
    expect(d.cause).toBe('complete')
    expect(d.steps.map((s) => s.text).join(' ')).toContain('most likely cause')
    expect(d.steps.find((s) => s.screen === 'files')?.text).toContain('R36S-V12 Panel 4')
  })

  it('gives the wrong-screen advice with the backup, and says when to trust it', () => {
    const d = diagnose(
      evidence({ symptom: 'sound-only', recent: 'nothing', backup: { date: '2026-02-14', hashes: new Map([['rk3326-r35s-linux.dtb', 'a'.repeat(64)]]) } })
    )
    const files = d.steps.find((s) => s.screen === 'backup')!
    expect(files.text).toContain('2026-02-14')
    expect(files.text).toContain('if the picture worked when you made that backup')
  })

  it('offers no board for a complete card when the card names none', () => {
    const d = diagnose(evidence({ recent: 'copied-files', backup: null }))
    expect(d.steps.map((s) => s.text).join(' ')).toContain('no hardware file is offered')
    expect(d.steps.some((s) => s.screen === 'files')).toBe(false)
  })

  it('never says the cause is outside the card, for any result', () => {
    const cases: Partial<Evidence>[] = [
      {},
      { symptom: 'nothing', recent: 'new-image' },
      { symptom: 'blinking-light', recent: 'nothing' },
      { symptom: 'sound-only', recent: 'copied-files', library: [{ board: 'B', compatible: ['rockchip,rk3326'], screenKey: SAMPLE_KEY }] },
      { bootReadable: false, dtbs: [] },
      { chip: { chip: 'other', found: 'an Allwinner chip', evidence: [] } },
      { startUp: { iniPresent: false, missing: [], otherStart: null } },
      { startUp: { iniPresent: false, missing: [], otherStart: 'boot.scr' } },
      { startUp: { iniPresent: true, missing: ['Image'], otherStart: null } },
      { dtbs: [] },
      { dtbs: [dtb({ readable: false, screenKey: null })] },
      { screen: { ...UNKNOWN, status: 'conflict' } },
      { screen: UNKNOWN, dtbs: [dtb({ screenKey: null })] },
      { backup: { date: '2026-02-14', hashes: new Map([['rk3326-r35s-linux.dtb', 'a'.repeat(64)]]) } },
      { screen: { ...KNOWN, mayBeClone: true } }
    ]
    for (const over of cases) {
      const text = JSON.stringify(diagnose(evidence(over)))
      expect(text.toLowerCase()).not.toContain('outside the card')
      expect(text.toLowerCase()).not.toContain('healthy')
    }
  })

  it('says the start-up partition cannot be read, with no file offered', () => {
    const d = diagnose(evidence({ bootReadable: false, dtbs: [] }))
    expect(d.cause).toBe('unreadable')
    expect(d.steps.some((s) => s.screen === 'files')).toBe(false)
    expect(everything(d)).toContain('original card')
  })

  it('says a card for another chip is the wrong card, and names the chip', () => {
    const d = diagnose(evidence({ chip: { chip: 'other', found: 'an Allwinner chip', evidence: [] } }))
    expect(d.cause).toBe('other-chip')
    expect(d.explanation.join(' ')).toContain('an Allwinner chip')
  })

  it('finds files that boot.ini loads but the card does not hold', () => {
    const d = diagnose(evidence({ startUp: { iniPresent: true, missing: ['Image'], otherStart: null } }))
    expect(d.cause).toBe('missing-files')
    expect(d.explanation.join(' ')).toContain('Image')
  })

  it('offers the backed-up copy when the backup holds the missing file', () => {
    const d = diagnose(
      evidence({
        startUp: { iniPresent: true, missing: ['rk3326-r35s-linux.dtb'], otherStart: null },
        backup: { date: '2026-03-01', hashes: new Map([['rk3326-r35s-linux.dtb', SHA]]) }
      })
    )
    expect(d.cause).toBe('missing-files')
    const put = d.steps.find((s) => s.screen === 'backup')
    expect(put?.text).toContain('2026-03-01')
    expect(put?.text).toContain('On the Backup tab, put back')
    // The file isn't on the card, so there is no file to keep.
    expect(put?.text).not.toContain('Undo')
  })

  it('says there is no hardware file at all', () => {
    expect(causeOf({ dtbs: [] })).toBe('no-hardware-file')
  })

  it('finds a hardware file that cannot be read', () => {
    expect(causeOf({ dtbs: [dtb({ readable: false, screenKey: null })] })).toBe('damaged-file')
  })

  it('finds hardware files in use that name different screens', () => {
    const d = diagnose(evidence({ screen: { ...UNKNOWN, status: 'conflict' } }))
    expect(d.cause).toBe('conflict')
    expect(d.sureness).toBe('likely')
  })

  it('finds a hardware file that differs from the backup, and dates the backup', () => {
    const d = diagnose(evidence({ backup: { date: '2026-02-14', hashes: new Map([['rk3326-r35s-linux.dtb', 'a'.repeat(64)]]) } }))
    expect(d.cause).toBe('changed')
    expect(d.sureness).toBe('likely')
    expect(d.explanation.join(' ')).toContain('This file is different from your backup of 2026-02-14')
    const restore = d.steps.find((s) => s.screen === 'backup')
    expect(restore?.text).toContain('On the Backup tab, put back')
    expect(restore?.text).toContain('rk3326-r35s-linux.dtb')
    expect(restore?.text).toContain('Undo can put it back')
    expect(d.steps.some((s) => s.screen === 'files' && s.text.includes('2026-02-14'))).toBe(false)
    expect(d.helpBundle).toBe(false)
  })

  it('says a healthy card is healthy only when every file in use matches the backup, and nothing is wrong', () => {
    const matching = { date: '2026-02-14', hashes: new Map([['rk3326-r35s-linux.dtb', SHA]]) }
    const d = diagnose(evidence({ symptom: 'nothing', recent: 'nothing', backup: matching }))
    expect(d.cause).toBe('healthy')
    expect(d.headline).toBe('Nothing looks wrong here.')
    expect(d.steps.some((s) => s.screen === 'backup' || s.screen === 'files')).toBe(false)
    expect(d.helpBundle).toBe(false)
    expect(everything(d)).toContain('does not prove the screen fits')
  })

  it('never calls a card healthy after a new or copied image, or a logo or sound symptom', () => {
    const matching = { date: '2026-02-14', hashes: new Map([['rk3326-r35s-linux.dtb', SHA]]) }
    expect(causeOf({ symptom: 'nothing', recent: 'copied-files', backup: matching })).toBe('complete')
    expect(causeOf({ symptom: 'nothing', recent: 'new-image', backup: matching })).toBe('complete')
    expect(causeOf({ symptom: 'sound-only', recent: 'nothing', backup: matching })).toBe('complete')
  })

  it('does not say healthy when a file in use has no backup copy', () => {
    expect(causeOf({ symptom: 'nothing', recent: 'nothing', backup: { date: '2026-02-14', hashes: new Map() } })).toBe('complete')
  })

  it('offers the help bundle only when nothing above fits', () => {
    expect(diagnose(evidence({ symptom: 'nothing' })).helpBundle).toBe(true)
    expect(diagnose(evidence({ screen: UNKNOWN })).helpBundle).toBe(true)
    expect(diagnose(evidence({ dtbs: [] })).helpBundle).toBe(false)
  })

  it('treats a file that matches its backup as unchanged', () => {
    expect(causeOf({ backup: { date: '2026-02-14', hashes: new Map([['rk3326-r35s-linux.dtb', SHA]]) } })).toBe('complete')
  })

  it('finds a wrong panel when the card holds board folders with the same name but another screen', () => {
    const library: LibraryFile[] = [
      { board: 'R36S-V12 Panel 4', compatible: ['rockchip,rk3326'], screenKey: OTHER_KEY }
    ]
    const d = diagnose(evidence({ library }))
    expect(d.cause).toBe('panel-mismatch')
    expect(d.steps.find((s) => s.screen === 'files')?.text).toContain('R36S-V12 Panel 4')
  })

  it('does not call it a mismatch when a board folder uses the same screen', () => {
    const library: LibraryFile[] = [{ board: 'R36S-V12 Panel 4', compatible: ['rockchip,rk3326'], screenKey: SAMPLE_KEY }]
    expect(causeOf({ library })).toBe('complete')
  })

  it('says a screen we do not know is only possible, and offers no board when none is identified', () => {
    const d = diagnose(evidence({ screen: UNKNOWN, dtbs: [dtb({ screenKey: null })] }))
    expect(d.cause).toBe('unknown-screen')
    expect(d.sureness).toBe('possible')
    expect(d.steps.some((s) => s.screen === 'files')).toBe(false)
    expect(everything(d)).toContain("no hardware file is offered")
  })

  it('offers several boards as a choice, never one guess', () => {
    const library: LibraryFile[] = [
      { board: 'Board A', compatible: ['rockchip,rk3326'], screenKey: null },
      { board: 'Board B', compatible: ['rockchip,rk3326'], screenKey: null }
    ]
    const d = diagnose(evidence({ screen: UNKNOWN, dtbs: [dtb({ screenKey: null })], library }))
    expect(d.steps.find((s) => s.screen === 'files')?.text).toContain('Choose the one printed on the board')
  })
})

describe('diagnose: the words around the result', () => {
  it('always warns against formatting the card', () => {
    expect(diagnose(evidence({ symptom: 'nothing' })).warnings.join(' ')).toContain('Do not format the card')
  })

  it('says a dead battery or screen looks the same, when nothing shows', () => {
    expect(everything(diagnose(evidence({ symptom: 'nothing', dtbs: [] })))).toContain('dead battery')
  })

  it('warns about clones and speaker damage, when the screen is a clone screen', () => {
    const d = diagnose(evidence({ screen: { ...KNOWN, mayBeClone: true } }))
    expect(d.warnings.join(' ')).toContain('speaker damage')
  })

  it('suggests the original card as a step in every result that is not healthy', () => {
    for (const d of [diagnose(evidence({ dtbs: [] })), diagnose(evidence({ bootReadable: false, dtbs: [] }))]) {
      expect(everything(d)).toContain('original card')
    }
  })

  it('notes a new image may need its own hardware file', () => {
    const d = diagnose(evidence({ recent: 'new-image', screen: UNKNOWN, dtbs: [dtb({ screenKey: null })] }))
    expect(everything(d)).toContain('new image')
  })
})

describe('start-up lists', () => {
  it('says a card with no boot.ini has no start-up list yet, and offers the model choice', () => {
    const library: LibraryFile[] = [{ board: 'R36S-V12 Panel 4', compatible: ['rockchip,rk3326'], screenKey: SAMPLE_KEY }]
    const d = diagnose(evidence({ startUp: { iniPresent: false, missing: [], otherStart: null }, library }))
    expect(d.cause).toBe('no-start-list')
    expect(d.sureness).toBe('sure')
    expect(d.headline).toBe('This card has no start-up list yet.')
    expect(d.steps.find((s) => s.screen === 'files')?.text).toContain('R36S-V12 Panel 4')
  })

  it('does not claim a missing boot.ini when the card starts another way, and says that kind is not checked', () => {
    for (const otherStart of ['extlinux/extlinux.conf', 'boot.scr']) {
      const d = diagnose(evidence({ startUp: { iniPresent: false, missing: [], otherStart } }))
      expect(d.cause).toBe('unchecked-start-up')
      expect(d.cause).not.toBe('no-start-list')
      expect(d.explanation.join(' ')).toContain(otherStart)
      expect(d.explanation.join(' ')).toContain('cannot say whether')
    }
  })

  it('does not report a missing uInitrd as the cause', () => {
    const d = diagnose(evidence({ startUp: { iniPresent: true, missing: ['uInitrd'], otherStart: null } }))
    expect(d.cause).toBe('complete')
    expect(everything(d)).not.toContain('uInitrd')
  })

  it('still reports a missing kernel or hardware file, and names only the non-ramdisk ones', () => {
    const kernel = diagnose(evidence({ startUp: { iniPresent: true, missing: ['Image'], otherStart: null } }))
    expect(kernel.cause).toBe('missing-files')
    expect(kernel.sureness).toBe('sure')
    const mixed = diagnose(evidence({ startUp: { iniPresent: true, missing: ['uInitrd', 'Image'], otherStart: null } }))
    expect(mixed.cause).toBe('missing-files')
    expect(mixed.explanation.join(' ')).toContain('boot.ini loads Image')
    expect(mixed.explanation.join(' ')).not.toContain('uInitrd')
  })
})

describe('start-up type on real files', () => {
  let root: string
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'bs-type-'))
  })
  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('notes an extlinux.conf or boot.scr when there is no boot.ini', async () => {
    await mkdir(join(root, 'extlinux'))
    await writeFile(join(root, 'extlinux', 'extlinux.conf'), 'x')
    expect(await checkStartUpFiles(root)).toEqual({ iniPresent: false, missing: [], otherStart: 'extlinux/extlinux.conf' })
    await rm(join(root, 'extlinux'), { recursive: true, force: true })
    await writeFile(join(root, 'boot.scr'), 'x')
    expect(await checkStartUpFiles(root)).toEqual({ iniPresent: false, missing: [], otherStart: 'boot.scr' })
  })

  it('reports a sample card with its boot.ini removed as having no start-up list', async () => {
    const card = join(root, 'card')
    const drive = await makeSampleCard(card)
    await rm(join(card, 'BOOT', 'boot.ini'))
    const { diagnosis } = await checkBlackScreen(drive, join(root, 'vault'), { symptom: 'nothing', recent: 'nothing' })
    expect(diagnosis.cause).toBe('no-start-list')
  })
})

describe('startUpNames', () => {
  it('reads load lines and .dtb names, skipping commented lines and variables', () => {
    const ini = [
      'odroidgoa-uboot-config',
      '# load mmc 1:1 ${dtb_loadaddr} old-screen.dtb',
      'load mmc 1:1 ${kernel_loadaddr} Image',
      'load mmc 1:1 ${dtb_loadaddr} rk3326-r35s-linux.dtb',
      'load mmc 1:1 ${other} "${name}.dtb"'
    ].join('\n')
    const names = startUpNames(ini)
    expect(names).toEqual(['Image', 'rk3326-r35s-linux.dtb'])
  })

  it('never looks outside the start-up folder for a name that climbs out of it', () => {
    const names = startUpNames('load mmc 1:1 ${x} ../../outside/hidden.dtb')
    expect(names.every((n) => !n.includes('/') && !n.includes('..'))).toBe(true)
  })
})

describe('on real files', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'bs-test-'))
  })
  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  /** Names, sizes and times of every file under a folder: to show looking changes nothing. */
  async function listing(folder: string): Promise<string[]> {
    const out: string[] = []
    const walk = async (dir: string) => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name)
        if (entry.isDirectory()) await walk(path)
        else {
          const info = await stat(path)
          out.push(`${path.slice(folder.length)}|${info.size}|${info.mtimeMs}`)
        }
      }
    }
    await walk(folder)
    return out.sort()
  }

  function driveAt(folder: string, partitions: Drive['partitions']): Drive {
    return { id: 'test-card', name: 'Test card', size: 8e9, bus: 'usb', removable: true, system: false, partitions }
  }

  it('reports the sample card as complete, and changes nothing on it', async () => {
    const card = join(root, 'card')
    const drive = await makeSampleCard(card)
    const before = await listing(card)
    const vault = join(root, 'vault')
    await mkdir(vault)
    const { diagnosis } = await checkBlackScreen(drive, vault, { symptom: 'nothing', recent: 'nothing' })
    expect(diagnosis.cause).toBe('complete')
    expect(await listing(card)).toEqual(before)
    // Paths on the computer never reach the window.
    expect(JSON.stringify(diagnosis)).not.toContain(root)
  })

  it('finds a file that boot.ini loads and the card does not hold', async () => {
    const card = join(root, 'card')
    const drive = await makeSampleCard(card)
    await writeFile(join(card, 'BOOT', 'boot.ini'), 'load mmc 1:1 ${dtb_loadaddr} rk3326-r35s-linux.dtb\nload mmc 1:1 ${k} Image\n')
    const { diagnosis } = await checkBlackScreen(drive, join(root, 'vault'), { symptom: 'nothing', recent: 'nothing' })
    expect(diagnosis.cause).toBe('missing-files')
    expect(diagnosis.explanation.join(' ')).toContain('Image')
  })

  it('finds a card whose start-up partition is not there', async () => {
    const drive = driveAt(root, [{ label: 'EASYROMS', filesystem: 'exFAT', size: 1, mountPath: null }])
    const { diagnosis } = await checkBlackScreen(drive, join(root, 'vault'), { symptom: 'nothing', recent: 'nothing' })
    expect(diagnosis.cause).toBe('unreadable')
  })

  it('compares the card with the newest complete backup', async () => {
    const card = join(root, 'card')
    const drive = await makeSampleCard(card)
    const vault = join(root, 'vault')
    await mkdir(vault)
    await writeBackup(join(vault, 'Sample card 2026-01-05.zip'), [
      { path: 'boot/rk3326-r35s-linux.dtb', sha256: 'a'.repeat(64), kind: 'boot' }
    ])
    const { diagnosis } = await checkBlackScreen(drive, vault, { symptom: 'logo-then-black', recent: 'copied-files' })
    expect(diagnosis.cause).toBe('changed')
    expect(diagnosis.steps.find((s) => s.screen === 'backup')?.text).toMatch(/backup of \d{4}-\d{2}-\d{2}, /)
  })

  it('leaves the card byte for byte unchanged when it matches the newest backup, and says nothing is wrong', async () => {
    const card = join(root, 'card')
    const drive = await makeSampleCard(card)
    const vault = join(root, 'vault')
    await mkdir(vault)
    const dtbBytes = await readFile(join(card, 'BOOT', 'rk3326-r35s-linux.dtb'))
    const sha = createHash('sha256').update(dtbBytes).digest('hex')
    await writeBackup(join(vault, 'Sample card 2026-01-05.zip'), [{ path: 'boot/rk3326-r35s-linux.dtb', sha256: sha, kind: 'boot' }])
    const before = await listing(card)
    const { diagnosis } = await checkBlackScreen(drive, vault, { symptom: 'nothing', recent: 'nothing' })
    expect(diagnosis.cause).toBe('healthy')
    expect(diagnosis.headline).toBe('Nothing looks wrong here.')
    expect(await listing(card)).toEqual(before)
    expect(await readFile(join(card, 'BOOT', 'rk3326-r35s-linux.dtb'))).toEqual(dtbBytes)
  })

  it('treats a damaged backup as no backup: no restore is offered', async () => {
    const card = join(root, 'card')
    const drive = await makeSampleCard(card)
    const vault = join(root, 'vault')
    await mkdir(vault)
    await writeFile(join(vault, 'Sample card 2026-01-05.zip'), 'not a zip file at all')
    const { diagnosis } = await checkBlackScreen(drive, vault, { symptom: 'nothing', recent: 'copied-files' })
    expect(diagnosis.steps.some((s) => s.screen === 'backup')).toBe(false)
    expect(diagnosis.cause).not.toBe('changed')
  })

  it('reads start-up files from boot.ini, ignoring case, and skips a missing one', async () => {
    const folder = join(root, 'boot')
    await mkdir(folder)
    await writeFile(join(folder, 'Kernel.DTB'), 'x')
    await writeFile(join(folder, 'boot.ini'), 'load mmc 1:1 ${a} kernel.dtb\nload mmc 1:1 ${b} gone.dtb\n')
    expect(await checkStartUpFiles(folder)).toEqual({ iniPresent: true, missing: ['gone.dtb'], otherStart: null })
  })

  it('reads model folders on the card, and their hardware files', async () => {
    const folder = join(root, 'boot')
    const board = join(folder, 'dtb', 'r36s', 'R36S-V12 Panel 4')
    await mkdir(board, { recursive: true })
    await writeFile(join(board, 'boot.ini'), 'x')
    await writeFile(join(board, 'panel.dtb'), makeDtb('Board', ['rockchip,rk3326'], { panelInit: SAMPLE_PANEL_INIT }))
    const library = await readLibrary(folder, [])
    expect(library).toEqual([{ board: 'R36S-V12 Panel 4', compatible: ['rockchip,rk3326'], screenKey: SAMPLE_KEY }])
  })
})

describe('bootFileHashes', () => {
  let root: string
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'bs-hash-'))
  })
  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('reads the start-up file hashes from a backup manifest, and returns null for a missing backup', async () => {
    await mkdir(join(root, 'vault'))
    await writeBackup(join(root, 'vault', 'Card 2026-01-05.zip'), [
      { path: 'boot/Rk3326.dtb', sha256: 'b'.repeat(64), kind: 'boot' },
      { path: 'games/a.zip', sha256: 'c'.repeat(64), kind: 'save' }
    ])
    const hashes = await bootFileHashes(join(root, 'vault'), 'Card 2026-01-05.zip')
    expect([...hashes!.entries()]).toEqual([['rk3326.dtb', 'b'.repeat(64)]])
    expect(await bootFileHashes(join(root, 'vault'), 'nope.zip')).toBeNull()
  })

  it('returns null for a file that is not a backup', async () => {
    await mkdir(join(root, 'vault'))
    await writeFile(join(root, 'vault', 'Card.zip'), 'not a zip')
    expect(await bootFileHashes(join(root, 'vault'), 'Card.zip')).toBeNull()
  })
})

/** A small backup zip with a manifest. The files themselves are empty: only the manifest is read. */
async function writeBackup(path: string, files: { path: string; sha256: string; kind: string }[]): Promise<void> {
  const zip = new yazl.ZipFile()
  zip.addBuffer(
    Buffer.from(JSON.stringify({ version: 2, files: files.map((f) => ({ path: f.path, size: 0, sha256: f.sha256, kind: f.kind })) })),
    'manifest.json'
  )
  zip.end()
  await pipeline(zip.outputStream, createWriteStream(path))
}

