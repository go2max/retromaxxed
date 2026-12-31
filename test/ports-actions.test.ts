import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { listChanges, undoChange } from '../src/core/changes'
import { listPorts, type PortRow } from '../src/core/ports'
import { backupPort, plainText, previewSetAside, setAsideApply } from '../src/core/ports-actions'
import type { Drive } from '../src/core/types'

// Test folders are real folders in the system temp folder. Nothing here touches a real card.
let root = ''
let vault = ''

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ports-act-'))
  vault = await mkdtemp(join(tmpdir(), 'ports-vault-'))
  await mkdir(join(root, 'ports'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
  await rm(vault, { recursive: true, force: true })
})

function driveAt(mountPath: string): Drive {
  return {
    id: '/dev/test-card',
    name: 'Test card',
    size: 32 * 1024 * 1024 * 1024,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'exfat', size: null, mountPath }]
  }
}

async function put(rel: string, content: number | string): Promise<void> {
  const abs = join(root, 'ports', rel)
  await mkdir(abs.slice(0, abs.lastIndexOf('/')), { recursive: true })
  await writeFile(abs, typeof content === 'string' ? content : Buffer.alloc(content, 9))
}

/** Every file under the card as relative path and hex bytes, except the app's own history folder. */
async function snapshot(folder: string, prefix = ''): Promise<string[]> {
  const out: string[] = []
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    if (prefix === '' && entry.name === '.rk3326-studio') continue
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) out.push(...(await snapshot(join(folder, entry.name), rel)))
    else out.push(`${rel}:${(await readFile(join(folder, entry.name))).toString('hex')}`)
  }
  return out.sort()
}

async function rowNamed(drive: Drive, name: string): Promise<PortRow> {
  const list = await listPorts(join(root, 'ports'))
  const hit = list.rows.find((r) => r.name === name)
  if (!hit) throw new Error(`no row ${name}`)
  return hit
}

describe('set aside', () => {
  it('moves a port, and undo puts back exactly the same bytes', async () => {
    await put('hero.sh', 'GAMEDIR=/roms/ports/hero\n')
    await put('hero/game.bin', 3000)
    await put('hero/data/more.pak', 12)
    const drive = driveAt(root)
    const before = await snapshot(root)
    const row = await rowNamed(drive, 'hero')
    const preview = await previewSetAside(drive, [row], 'Set aside ports')
    expect(preview.ok).toBe(true)
    if (!preview.ok) return
    const outcome = await setAsideApply(drive, preview.plan)
    expect(outcome.status).toBe('done')
    // The script is gone and the folder is left empty (moves don't remove folders). Nothing is left inside it.
    const after = await listPorts(join(root, 'ports'))
    expect(after.rows.every((r) => r.script === null && r.fileCount === 0)).toBe(true)

    const records = await listChanges(drive)
    const mine = records.find((r) => r.id === preview.plan.id)
    expect(mine).toBeDefined()
    const undone = await undoChange(drive, mine!.id)
    expect(undone.status).toBe('done')
    expect(await snapshot(root)).toEqual(before)
  })

  it('sets aside a port with saves: the game moves, the saves stay exactly where they are, undo is exact', async () => {
    await put('hero.sh', 'GAMEDIR=/roms/ports/hero\n')
    await put('hero/game.bin', 3000)
    await put('hero/saves/slot1.sav', 77)
    const drive = driveAt(root)
    const before = await snapshot(root)
    const preview = await previewSetAside(drive, [await rowNamed(drive, 'hero')], 'Set aside ports')
    expect(preview.ok).toBe(true)
    if (!preview.ok) return
    expect(preview.keptSaves).toEqual([{ name: 'hero', count: 1 }])
    expect(preview.plan.steps.map((s) => s.from).sort()).toEqual(['ports/hero.sh', 'ports/hero/game.bin'])
    expect(await setAsideApply(drive, preview.plan)).toMatchObject({ status: 'done' })
    expect(await readFile(join(root, 'ports/hero/saves/slot1.sav'))).toHaveLength(77)
    const mine = (await listChanges(drive)).find((r) => r.id === preview.plan.id)!
    expect((await undoChange(drive, mine.id)).status).toBe('done')
    expect(await snapshot(root)).toEqual(before)
  })

  it('a file added after the preview shows up in a new preview, so the set-aside can refuse the old plan', async () => {
    await put('hero.sh', '#!/bin/sh\n')
    await put('hero/game.bin', 50)
    const drive = driveAt(root)
    const row = await rowNamed(drive, 'hero')
    const first = await previewSetAside(drive, [row], 'Set aside ports')
    expect(first.ok).toBe(true)
    if (!first.ok) return
    await put('hero/added-later.txt', 'new after the preview\n')
    const again = await previewSetAside(drive, [await rowNamed(drive, 'hero')], 'Set aside ports')
    expect(again.ok).toBe(true)
    if (!again.ok) return
    // Not the same files as the plan the window holds: the tool refuses the set-aside (see src/main/tools/ports.ts).
    expect(again.plan.steps.map((s) => s.from).sort()).not.toEqual(first.plan.steps.map((s) => s.from).sort())
    expect(again.plan.steps.map((s) => s.from)).toContain('ports/hero/added-later.txt')
  })

  it('never moves a shared folder: only the chosen script goes', async () => {
    await put('one.sh', 'GAMEDIR=/roms/ports/shared\n')
    await put('two.sh', 'GAMEDIR=/roms/ports/shared\n')
    await put('shared/x.bin', 10)
    const drive = driveAt(root)
    const row = await rowNamed(drive, 'one')
    const preview = await previewSetAside(drive, [row], 'Set aside ports')
    expect(preview.ok).toBe(true)
    if (!preview.ok) return
    expect(preview.plan.steps.map((s) => s.from)).toEqual(['ports/one.sh'])
    await setAsideApply(drive, preview.plan)
    const left = (await listPorts(join(root, 'ports'))).rows.map((r) => r.script).sort()
    expect(left).toEqual(['two.sh'])
    expect(await readFile(join(root, 'ports/shared/x.bin'))).toHaveLength(10)
  })

  it('refuses an unknown script and leaves it where it is', async () => {
    await put('mystery.sh', 'echo hi\n')
    const drive = driveAt(root)
    const before = await snapshot(root)
    const preview = await previewSetAside(drive, [await rowNamed(drive, 'mystery')], 'Set aside ports')
    expect(preview.ok).toBe(false)
    expect(await snapshot(root)).toEqual(before)
  })

  it('refuses a port with a damaged port.json', async () => {
    await put('bad.sh', 'GAMEDIR=/roms/ports/bad\n')
    await put('bad/port.json', '{ nope')
    await put('bad/x', 1)
    const drive = driveAt(root)
    const preview = await previewSetAside(drive, [await rowNamed(drive, 'bad')], 'Set aside ports')
    expect(preview.ok).toBe(false)
  })

  it('refuses a port with a link inside, and moves nothing', async () => {
    await put('lnk.sh', 'GAMEDIR=/roms/ports/lnk\n')
    await put('lnk/real.bin', 5)
    await symlink(join(root, 'ports/lnk/real.bin'), join(root, 'ports/lnk/alias.bin'))
    const drive = driveAt(root)
    const before = await snapshot(root)
    const preview = await previewSetAside(drive, [await rowNamed(drive, 'lnk')], 'Set aside ports')
    expect(preview.ok).toBe(false)
    expect(await snapshot(root)).toEqual(before)
  })

  it('refuses when the card has no games partition', async () => {
    const drive: Drive = { ...driveAt(root), partitions: [] }
    const preview = await previewSetAside(drive, [], 'Set aside ports')
    expect(preview.ok).toBe(false)
  })
})

describe('backup', () => {
  it('copies the script and every file inside, saves included, and checks each copy', async () => {
    await put('hero.sh', 'GAMEDIR=/roms/ports/hero\n')
    await put('hero/game.bin', 3000)
    await put('hero/saves/slot1.sav', 77)
    const drive = driveAt(root)
    const before = await snapshot(root)
    const result = await backupPort(drive, vault, await rowNamed(drive, 'hero'), '2026-12-29T00-00-00', undefined)
    expect(result.ok).toBe(true)
    expect(result.files).toBe(3)
    expect(result.bytes).toBe(3000 + 77 + 'GAMEDIR=/roms/ports/hero\n'.length)
    const copied = await snapshot(join(vault, 'ports-backups', result.folder!))
    expect(copied.map((c) => c.split(':')[0]).sort()).toEqual(['hero.sh', 'hero/game.bin', 'hero/saves/slot1.sav'])
    // The card is unchanged by looking or copying.
    expect(await snapshot(root)).toEqual(before)
  })

  it('never overwrites an earlier backup of the same port', async () => {
    await put('hero.sh', 'x\n')
    const drive = driveAt(root)
    const row = await rowNamed(drive, 'hero')
    expect((await backupPort(drive, vault, row, 'same', undefined)).ok).toBe(true)
    const again = await backupPort(drive, vault, row, 'same', undefined)
    expect(again.ok).toBe(false)
  })

  it('says so and writes nothing when the computer folder cannot be made', async () => {
    await put('hero.sh', 'x\n')
    const drive = driveAt(root)
    const notAFolder = join(vault, 'file')
    await writeFile(notAFolder, 'x')
    const result = await backupPort(drive, notAFolder, await rowNamed(drive, 'hero'), 's', undefined)
    expect(result.ok).toBe(false)
    expect(result.reason).toMatch(/nothing was copied/)
  })
})

describe('instructions text', () => {
  it('strips control and bidi characters and cuts long text', () => {
    const out = plainText(`Hello\u202e\u0007 world\r\n${'a'.repeat(5000)}`)
    expect(out).not.toMatch(/[\u0007\u202e]/)
    expect(out.length).toBeLessThanOrEqual(2001)
    expect(out.startsWith('Hello world')).toBe(true)
  })
})
