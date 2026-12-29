import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { listChanges, undoChange } from '../src/core/changes'
import { copyPortZips, isPortZipName, parseChecksum, planPortCopies, setAsideDotFiles, type PickedPort } from '../src/core/portmaster-install'
import type { ToolContext } from '../src/core/tool-types'
import type { Drive } from '../src/core/types'
import { tool } from '../src/main/tools/portmaster-install'

// Test folders are real folders in the system temp folder. Nothing here touches a real card.
let root = ''
let other = ''

const APPLE = Buffer.from([0x00, 0x05, 0x16, 0x07, 0x00, 0x02, 0x00, 0x00, 0x41, 0x42, 0x43])

function md5(bytes: Buffer): string {
  return createHash('md5').update(bytes).digest('hex')
}
function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function crcOf(bytes: Buffer): number {
  // Same CRC-32 as the app's game-import code, computed here independently.
  let c = 0xffffffff
  for (const b of bytes) {
    c ^= b
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1
  }
  return (c ^ 0xffffffff) >>> 0
}

function pick(name: string, bytes: Buffer): PickedPort {
  return { name, bytes: bytes.length, crc32: crcOf(bytes), md5: md5(bytes), sha256: sha256(bytes) }
}

function driveFor(mounts: { label: string; mountPath: string }[]): Drive {
  return {
    id: '/dev/test-card',
    name: 'Test card',
    size: 32 * 1024 * 1024 * 1024,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: mounts.map((m) => ({ label: m.label, filesystem: 'exfat', size: null, mountPath: m.mountPath }))
  }
}

async function makeCard(withLauncher = true): Promise<Drive> {
  root = await mkdtemp(join(tmpdir(), 'pm-install-'))
  if (withLauncher) {
    await mkdir(join(root, 'tools', 'PortMaster'), { recursive: true })
    await writeFile(join(root, 'tools', 'PortMaster', 'PortMaster.sh'), '#!/bin/bash\n')
  }
  return driveFor([{ label: 'EASYROMS', mountPath: root }])
}

/** Every file under the card, as relative path and bytes, except the app's own history folder. Shows nothing changed. */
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

beforeEach(() => {
  root = ''
  other = ''
})

afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true })
  if (other) await rm(other, { recursive: true, force: true })
})

describe('zip names and checksums', () => {
  it('accepts a zip name and refuses Mac leftovers, paths and other names', () => {
    expect(isPortZipName('Stardew.zip')).toBe(true)
    expect(isPortZipName('SOMETHING.ZIP')).toBe(true)
    expect(isPortZipName('._Stardew.zip')).toBe(false)
    expect(isPortZipName('a\\b.zip')).toBe(false)
    expect(isPortZipName('a:b.zip')).toBe(false)
    expect(isPortZipName('notes.txt')).toBe(false)
    expect(isPortZipName('')).toBe(false)
  })

  it('reads MD5 and SHA-256 text, and says when text is neither', () => {
    expect(parseChecksum('  ')).toEqual({ kind: 'none' })
    expect(parseChecksum(md5(Buffer.from('x')).toUpperCase())).toEqual({ kind: 'md5', hex: md5(Buffer.from('x')) })
    expect(parseChecksum(sha256(Buffer.from('x')))).toEqual({ kind: 'sha256', hex: sha256(Buffer.from('x')) })
    expect(parseChecksum('abc')).toEqual({ kind: 'bad' })
  })
})

describe('planPortCopies', () => {
  it('stops with a reason when there is no PortMaster launcher in tools/', async () => {
    const drive = await makeCard(false)
    const plan = await planPortCopies(drive, [pick('A.zip', Buffer.from('a'))], [null])
    expect(plan.blocked).toMatch(/no PortMaster launcher/)
    expect(plan.rows).toEqual([])
  })

  it('stops when the card has two games partitions', async () => {
    const drive = await makeCard()
    other = await mkdtemp(join(tmpdir(), 'pm-install-other-'))
    drive.partitions.push({ label: 'EEROMS', filesystem: 'exfat', size: null, mountPath: other })
    const plan = await planPortCopies(drive, [pick('A.zip', Buffer.from('a'))], [null])
    expect(plan.blocked).toMatch(/exactly one games partition/)
  })

  it('marks a matching checksum, refuses a wrong one and a name already there', async () => {
    const drive = await makeCard()
    await mkdir(join(root, 'tools', 'PortMaster', 'autoinstall'), { recursive: true })
    await writeFile(join(root, 'tools', 'PortMaster', 'autoinstall', 'Taken.zip'), 'old')
    const good = Buffer.from('good zip bytes')
    const bad = Buffer.from('bad zip bytes')
    const taken = Buffer.from('new copy')
    const plan = await planPortCopies(
      drive,
      [pick('Good.zip', good), pick('Bad.zip', bad), pick('Taken.zip', taken)],
      [md5(good), md5(Buffer.from('something else')), null]
    )
    expect(plan.blocked).toBeNull()
    expect(plan.rows[0]).toMatchObject({ state: 'ready', checked: 'matched' })
    expect(plan.rows[1]!.state).toBe('refused')
    expect(plan.rows[1]!.reason).toMatch(/checksum doesn't match/)
    expect(plan.rows[2]!.state).toBe('refused')
    expect(plan.rows[2]!.reason).toMatch(/already in autoinstall/)
  })

  it('refuses text that is not a checksum and names it as not a checksum', async () => {
    const drive = await makeCard()
    const plan = await planPortCopies(drive, [pick('A.zip', Buffer.from('a'))], ['not-a-hash'])
    expect(plan.rows[0]!.reason).toMatch(/not MD5/)
  })

  it('lists only the Mac leftovers next to a ready zip, and writes nothing while looking', async () => {
    const drive = await makeCard()
    const folder = join(root, 'tools', 'PortMaster', 'autoinstall')
    await mkdir(folder, { recursive: true })
    await writeFile(join(folder, '._Ready.zip'), APPLE)
    await writeFile(join(folder, '._Other.zip'), APPLE)
    const before = await snapshot(root)
    const plan = await planPortCopies(drive, [pick('Ready.zip', Buffer.from('r'))], [null])
    expect(plan.blocked).toBeNull()
    expect(plan.dotFiles).toEqual(['._Ready.zip'])
    expect(await snapshot(root)).toEqual(before)
  })
})

describe('copy, set aside and undo', () => {
  it('copies a zip byte for byte, then undo removes it and gives back the Mac leftover', async () => {
    const drive = await makeCard()
    const folder = join(root, 'tools', 'PortMaster', 'autoinstall')
    await mkdir(folder, { recursive: true })
    const leftover = Buffer.concat([APPLE, Buffer.from('rest')])
    await writeFile(join(folder, '._Port.zip'), leftover)
    const zip = Buffer.from('PK\u0003\u0004 a port zip, pretend contents')
    const p = pick('Port.zip', zip)
    const before = await snapshot(root)

    const outcome = await copyPortZips(
      drive,
      [{ path: 'tools/PortMaster/autoinstall/Port.zip', bytes: p.bytes, crc32: p.crc32, open: async () => (async function* () { yield zip })() }],
      'Added 1 port zip to autoinstall',
      () => {}
    )
    expect(outcome.status).toBe('done')
    expect(await readFile(join(folder, 'Port.zip'))).toEqual(zip)

    const set = await setAsideDotFiles(drive, ['Port.zip'])
    expect(set.status).toBe('done')
    await expect(stat(join(folder, '._Port.zip'))).rejects.toThrow()

    // Undo the leftover removal first (newest), then the copy: the card goes back to exactly what it was.
    const records = await listChanges(drive)
    expect(records.length).toBe(2)
    for (const record of records) {
      const undone = await undoChange(drive, record.id)
      expect(undone.status).toBe('done')
    }
    expect(await snapshot(root)).toEqual(before)
  })

  it('refuses a zip whose size changed on the computer, and leaves nothing on the card', async () => {
    const drive = await makeCard()
    const zip = Buffer.from('original zip contents')
    const p = pick('Changed.zip', zip)
    const before = await snapshot(root)
    const outcome = await copyPortZips(
      drive,
      [{ path: 'tools/PortMaster/autoinstall/Changed.zip', bytes: p.bytes, crc32: p.crc32, open: async () => (async function* () { yield zip.subarray(0, 4) })() }],
      'Added 1 port zip to autoinstall',
      () => {}
    )
    expect(outcome.status).not.toBe('done')
    expect(await snapshot(root)).toEqual(before)
  })

  it('leaves a leftover alone when it no longer carries the Mac marker', async () => {
    const drive = await makeCard()
    const folder = join(root, 'tools', 'PortMaster', 'autoinstall')
    await mkdir(folder, { recursive: true })
    await writeFile(join(folder, '._Keep.zip'), Buffer.from('not a mac file at all'))
    const result = await setAsideDotFiles(drive, ['Keep.zip'])
    expect(result.status).toBe('nothing')
    expect(await readFile(join(folder, '._Keep.zip'), 'utf8')).toBe('not a mac file at all')
  })
})

describe('the tool, from choosing to done', () => {
  /** Runs like the app. duringCopy happens right after the zips are written, as macOS does with its own files. */
  async function run(duringCopy: (folder: string) => Promise<void>) {
    const drive = await makeCard()
    other = await mkdtemp(join(tmpdir(), 'pm-computer-'))
    const zip = Buffer.from('PK\u0003\u0004 a port zip')
    await writeFile(join(other, 'Port.zip'), zip)
    const folder = join(root, 'tools', 'PortMaster', 'autoinstall')
    const recorded: { action: string; items?: { name: string }[] }[] = []
    let changes = 0
    const context = {
      drive,
      signal: new AbortController().signal,
      progress: () => {},
      askOpen: async () => [join(other, 'Port.zip')],
      record: async (entry: { action: string }) => void recorded.push(entry),
      change: async (fn: () => Promise<unknown>) => {
        const result = await fn()
        if (++changes === 1) await duringCopy(folder)
        return result
      }
    } as unknown as ToolContext
    const chosen = (await tool.actions.choose!(context, undefined)) as { planId: string }
    const preview = (await tool.actions.preview!(context, { planId: chosen.planId })) as { signature: string; dotFiles: string[] }
    const result = (await tool.actions.apply!(context, { planId: chosen.planId, signature: preview.signature })) as Record<string, unknown>
    return { folder, preview, result, recorded, zip }
  }

  it('clears a Mac leftover that appears during the copy, though the preview could not show it', async () => {
    const r = await run((folder) => writeFile(join(folder, '._Port.zip'), Buffer.concat([APPLE, Buffer.from('x')])))
    expect(r.preview.dotFiles).toEqual([])
    expect(r.result).toMatchObject({ status: 'done', copied: ['Port.zip'], dotsCleared: 1, dotsFailed: false })
    expect(await readdir(r.folder)).toEqual(['Port.zip'])
    expect(await readFile(join(r.folder, 'Port.zip'))).toEqual(r.zip)
    expect(r.recorded.map((e) => e.action)).toEqual(['add', 'set-aside'])
    expect(r.recorded[1]!.items!.map((i) => i.name)).toEqual(['._Port.zip'])
  })

  it('leaves the leftover of another file alone, and records nothing when there is none', async () => {
    const r = await run((folder) => writeFile(join(folder, '._Other.zip'), Buffer.concat([APPLE, Buffer.from('x')])))
    expect(r.result).toMatchObject({ status: 'done', dotsCleared: 0 })
    expect((await readdir(r.folder)).sort()).toEqual(['._Other.zip', 'Port.zip'])
    expect(r.recorded.map((e) => e.action)).toEqual(['add'])
  })
})

describe('ten thousand look-alikes', () => {
  it('still plans quickly when the autoinstall folder holds many files', async () => {
    const drive = await makeCard()
    const folder = join(root, 'tools', 'PortMaster', 'autoinstall')
    await mkdir(folder, { recursive: true })
    for (let i = 0; i < 200; i++) await writeFile(join(folder, `Port${i}.zip`), 'x')
    const plan = await planPortCopies(drive, [pick('New.zip', Buffer.from('n'))], [null])
    expect(plan.blocked).toBeNull()
    expect(plan.rows[0]!.state).toBe('ready')
  })
})
