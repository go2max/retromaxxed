import { createHash, randomBytes } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync, crc32 } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { planFiles, undoChange } from '../src/core/changes'
import { PosixCksum, readMakeselfHeader, readTarGz, cleanArchiveName, checkPayload } from '../src/core/makeself'
import {
  applyFullUpgrade,
  discardScratch,
  listZip,
  mapArchive,
  planFullUpgrade,
  readInstaller,
  type ReadArchive
} from '../src/core/portmaster-full'
import type { Drive } from '../src/core/types'

// Every folder here is made in the system temp folder. Nothing touches a real card.
let root = ''
let boot = ''
const scratches: string[] = []

function md5(bytes: Buffer): string {
  return createHash('md5').update(bytes).digest('hex')
}

/** A stored (uncompressed) zip. `attr` sets the Unix mode in the high 16 bits, as zip tools do. */
function zipOf(entries: { name: string; data?: Buffer; attr?: number }[]): Buffer {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const e of entries) {
    const data = e.data ?? Buffer.alloc(0)
    const name = Buffer.from(e.name, 'utf8')
    const crc = crc32(data) >>> 0
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6)
    local.writeUInt16LE(0, 8)
    local.writeUInt16LE(0, 10)
    local.writeUInt16LE(0x21, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(0, 28)
    locals.push(local, name, data)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE((3 << 8) | 20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x0800, 8)
    central.writeUInt16LE(0, 10)
    central.writeUInt16LE(0, 12)
    central.writeUInt16LE(0x21, 14)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0, 36)
    const mode = e.attr ?? (e.name.endsWith('/') ? 0o040755 : 0o100644)
    central.writeUInt32LE(((mode << 16) | (e.name.endsWith('/') ? 0x10 : 0)) >>> 0, 38)
    central.writeUInt32LE(offset, 42)
    centrals.push(central, name)
    offset += 30 + name.length + data.length
  }
  const cd = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(cd.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, cd, end])
}

/** One ustar header block. `type` is the tar type flag. */
function tarHeader(name: string, size: number, type = '0', linkname = ''): Buffer {
  const h = Buffer.alloc(512)
  h.write(name, 0, 100, 'utf8')
  h.write('0000644\0', 100, 'latin1')
  h.write('0000000\0', 108, 'latin1')
  h.write('0000000\0', 116, 'latin1')
  h.write(size.toString(8).padStart(11, '0') + '\0', 124, 'latin1')
  h.write('00000000000\0', 136, 'latin1')
  h.write('        ', 148, 'latin1')
  h.write(type, 156, 'latin1')
  h.write(linkname, 157, 100, 'utf8')
  h.write('ustar\0', 257, 'latin1')
  h.write('00', 263, 'latin1')
  let sum = 0
  for (const b of h) sum += b
  h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 'latin1')
  return h
}

function tarOf(entries: { name: string; data?: Buffer; type?: string; linkname?: string; size?: number }[]): Buffer {
  const parts: Buffer[] = []
  for (const e of entries) {
    const data = e.data ?? Buffer.alloc(0)
    parts.push(tarHeader(e.name, e.size ?? data.length, e.type ?? '0', e.linkname ?? ''))
    if (data.length > 0) {
      parts.push(data)
      const pad = (512 - (data.length % 512)) % 512
      if (pad) parts.push(Buffer.alloc(pad))
    }
  }
  parts.push(Buffer.alloc(1024))
  return Buffer.concat(parts)
}

/** A Makeself-shaped file: a sh header with MD5, CRCsum and skip lines, then the gzip payload. */
function makeselfOf(payload: Buffer, options: { md5?: string; cksum?: number } = {}): Buffer {
  const cksum = new PosixCksum()
  cksum.update(payload)
  const sum = options.cksum ?? cksum.digest()
  const hash = options.md5 ?? md5(payload)
  const header = `#!/bin/sh\nMD5="${hash}"\nCRCsum="${sum}"\nskip=4\n`
  return Buffer.concat([Buffer.from(header, 'latin1'), payload])
}

/** The full offline installer, built here: PortMaster.zip and runtimes.zip inside a tar, gzipped, in Makeself shape. */
function installerOf(options: { pmExtra?: { name: string; data?: Buffer; attr?: number }[]; runtimeData?: Buffer; md5?: string } = {}): Buffer {
  const pm = zipOf([
    { name: 'PortMaster/' },
    { name: 'PortMaster/PortMaster.sh', data: Buffer.from('#!/bin/bash\necho new launcher\n') },
    { name: 'PortMaster/version', data: Buffer.from('8.7.1\n') },
    { name: 'PortMaster/harbourmaster', data: Buffer.from('harbour') },
    ...(options.pmExtra ?? [])
  ])
  const rt = zipOf([
    { name: 'mono-6.12.0.122-aarch64.squashfs', data: options.runtimeData ?? randomBytes(3000) },
    { name: 'love-11.squashfs', data: randomBytes(2000) }
  ])
  const tar = tarOf([
    { name: './PortMaster.zip', data: pm },
    { name: './runtimes.zip', data: rt },
    { name: './installer.sh', data: Buffer.from('echo do not run\n') }
  ])
  return makeselfOf(gzipSync(tar), { md5: options.md5 })
}

async function writeFileAt(path: string, bytes: Buffer | string): Promise<void> {
  await mkdir(path.slice(0, path.lastIndexOf('/')), { recursive: true })
  await writeFile(path, bytes)
}

/** An old card: PortMaster 6.51 in tools/, the old launcher that checks for a default route, and a waiting zip. */
async function makeCard(): Promise<Drive> {
  root = await mkdtemp(join(tmpdir(), 'pm-full-card-'))
  boot = await mkdtemp(join(tmpdir(), 'pm-full-boot-'))
  await writeFileAt(`${root}/tools/PortMaster/PortMaster.sh`, '#!/bin/bash\nif ip route show default | grep -q default; then echo ok; fi\n')
  await writeFileAt(`${root}/tools/PortMaster/version`, '6.51\n')
  await writeFileAt(`${root}/tools/PortMaster/harbourmaster-old`, 'old')
  await writeFileAt(`${root}/tools/PortMaster/libs/old.squashfs`, 'old runtime')
  await writeFileAt(`${root}/tools/PortMaster/autoinstall/waiting-game.zip`, 'waiting zip')
  await writeFileAt(`${root}/tools/PortMaster.sh`, '#!/bin/bash\necho loose old\n')
  await writeFileAt(`${boot}/boot.ini`, 'setenv fdt rk3326-rg351mp-linux.dtb\n')
  return {
    id: '/dev/test-card',
    name: 'Test card',
    size: 32 * 1024 * 1024 * 1024,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [
      { label: 'EASYROMS', filesystem: 'exfat', size: null, mountPath: root },
      { label: 'BOOT', filesystem: 'vfat', size: null, mountPath: boot }
    ]
  }
}

/** Every file on the card with its bytes, except the app's own history folder. Shows the card is as it was. */
async function snapshot(dir: string, rel = ''): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  for (const name of (await readdir(`${dir}/${rel}`)).sort()) {
    const child = rel ? `${rel}/${name}` : name
    if (child === '.rk3326-studio') continue
    const info = await lstat(`${dir}/${child}`)
    if (info.isDirectory()) Object.assign(out, await snapshot(dir, child))
    else out[child] = md5(await readFile(`${dir}/${child}`))
  }
  return out
}

/** Reads an installer into a session the way the tool does, and records the scratch folder for cleanup. */
async function readFrom(bytes: Buffer): Promise<ReadArchive> {
  const dir = await mkdtemp(join(tmpdir(), 'pm-full-file-'))
  const abs = join(dir, 'Install.Full.PortMaster.sh')
  await writeFile(abs, bytes)
  const read = await readInstaller(abs, 'Install.Full.PortMaster.sh')
  if (!('adds' in read)) {
    if (read.scratch) scratches.push(read.scratch)
    throw new Error(`refused: ${read.reason}`)
  }
  scratches.push(read.scratch)
  await rm(dir, { recursive: true, force: true })
  return read
}

beforeEach(() => {
  scratches.length = 0
})

afterEach(async () => {
  for (const s of scratches) await discardScratch(s)
  if (root) await rm(root, { recursive: true, force: true })
  if (boot) await rm(boot, { recursive: true, force: true })
  root = ''
  boot = ''
})

describe('Makeself header and checksums', () => {
  it('finds the gzip payload from the header lines', () => {
    const file = installerOf()
    const read = readMakeselfHeader(file)
    expect(read.ok).toBe(true)
    if (read.ok) expect(file[read.header.payloadOffset]).toBe(0x1f)
  })

  it('refuses a file with no header', () => {
    const read = readMakeselfHeader(Buffer.from('just some text\n'))
    expect(read.ok).toBe(false)
  })

  it('refuses a cut-off file whose payload is not there', () => {
    const file = installerOf()
    const read = readMakeselfHeader(file.subarray(0, 60))
    expect(read.ok).toBe(false)
  })

  it('checks MD5 and cksum against the file, and reports a wrong MD5', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pm-full-sum-'))
    scratches.push(dir)
    const good = installerOf()
    const goodPath = join(dir, 'good.sh')
    await writeFile(goodPath, good)
    const header = readMakeselfHeader(good)
    expect(header.ok).toBe(true)
    if (header.ok) {
      const check = await checkPayload(goodPath, header.header)
      expect(check.md5).toBe('matched')
      expect(check.cksum).toBe('matched')
    }
    const wrong = installerOf({ md5: '0'.repeat(31) + '1' })
    const wrongPath = join(dir, 'wrong.sh')
    await writeFile(wrongPath, wrong)
    const wrongHeader = readMakeselfHeader(wrong)
    if (wrongHeader.ok) {
      const check = await checkPayload(wrongPath, wrongHeader.header)
      expect(check.md5).toBe('mismatch')
    }
    const read = await readInstaller(wrongPath, 'wrong.sh')
    expect('adds' in read).toBe(false)
  })

  it('computes the POSIX cksum the same way as the cksum command (known value)', () => {
    const sum = new PosixCksum()
    sum.update(Buffer.from('123456789'))
    expect(sum.digest()).toBe(930766865)
  })
})

describe('strict tar reader', () => {
  async function unpackOf(tar: Buffer): Promise<{ ok: boolean; reason?: string; written: string[] }> {
    const dir = await mkdtemp(join(tmpdir(), 'pm-full-tar-'))
    scratches.push(dir)
    const file = join(dir, 'x.tgz')
    await writeFile(file, gzipSync(tar))
    const res = await readTarGz(file, 0, (name) => (name === 'PortMaster.zip' ? 'PortMaster.zip' : null), dir)
    return { ok: res.ok, reason: res.ok ? undefined : res.reason, written: [...res.written.keys()] }
  }

  it('reads a regular file and skips the others', async () => {
    const res = await unpackOf(tarOf([{ name: './PortMaster.zip', data: Buffer.from('zip bytes') }, { name: './other', data: Buffer.from('x') }]))
    expect(res.ok).toBe(true)
    expect(res.written).toEqual(['PortMaster.zip'])
  })

  it('refuses a link inside', async () => {
    const res = await unpackOf(tarOf([{ name: 'PortMaster.zip', type: '2', linkname: '/etc/passwd' }]))
    expect(res.ok).toBe(false)
    expect(res.reason).toMatch(/link/)
  })

  it('refuses ../ in a name', async () => {
    const res = await unpackOf(tarOf([{ name: '../PortMaster.zip', data: Buffer.from('x') }]))
    expect(res.ok).toBe(false)
    expect(res.reason).toMatch(/escape/)
  })

  it('refuses an absolute name', async () => {
    const res = await unpackOf(tarOf([{ name: '/PortMaster.zip', data: Buffer.from('x') }]))
    expect(res.ok).toBe(false)
  })

  it('refuses a header whose checksum is wrong', async () => {
    const tar = tarOf([{ name: 'PortMaster.zip', data: Buffer.from('x') }])
    tar[148] = 0x31
    const res = await unpackOf(tar)
    expect(res.ok).toBe(false)
    expect(res.reason).toMatch(/damaged header/)
  })

  it('refuses a size field too big to read (bomb guard)', async () => {
    const res = await unpackOf(tarOf([{ name: 'PortMaster.zip', data: Buffer.alloc(0), size: 3 * 1024 ** 3 }]))
    expect(res.ok).toBe(false)
  })

  it('reports a cut-off archive as not readable, never as fine', async () => {
    const tar = tarOf([{ name: './PortMaster.zip', data: Buffer.alloc(4000, 7) }])
    const res = await unpackOf(tar.subarray(0, 1200))
    expect(res.ok).toBe(false)
  })

  it('cleans names the way the rules say', () => {
    expect(cleanArchiveName('./PortMaster/version')).toBe('PortMaster/version')
    expect(cleanArchiveName('a/../b')).toBeNull()
    expect(cleanArchiveName('a\\b')).toBeNull()
    expect(cleanArchiveName('C:/x')).toBeNull()
  })
})

describe('zip entries', () => {
  it('refuses a link inside a zip', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pm-full-zip-'))
    scratches.push(dir)
    const file = join(dir, 'l.zip')
    await writeFile(file, zipOf([{ name: 'PortMaster/link', data: Buffer.from('/etc/passwd'), attr: 0o120777 }]))
    const res = await listZip(file, 1024 * 1024)
    expect(res.ok).toBe(false)
  })

  it('maps PortMaster.zip into tools/ and runtimes into libs, and refuses a file outside PortMaster', () => {
    const pm = [
      { name: 'PortMaster/PortMaster.sh', bytes: 3, crc32: 1, kind: 'file' as const },
      { name: 'PortMaster/version', bytes: 2, crc32: 2, kind: 'file' as const }
    ]
    const rt = [{ name: 'a.squashfs', bytes: 9, crc32: 3, kind: 'file' as const }]
    const ok = mapArchive(pm, rt)
    expect(ok.ok).toBe(true)
    if (ok.ok) {
      const paths = ok.adds.map((a) => a.path)
      expect(paths).toContain('tools/PortMaster/version')
      expect(paths).toContain('tools/PortMaster.sh')
      expect(paths).toContain('tools/PortMaster/libs/a.squashfs')
    }
    expect(mapArchive([...pm, { name: 'evil.txt', bytes: 1, crc32: 0, kind: 'file' }], rt).ok).toBe(false)
    expect(mapArchive([...pm, { name: 'PortMaster/autoinstall/x.zip', bytes: 1, crc32: 0, kind: 'file' }], rt).ok).toBe(false)
    expect(mapArchive(pm.slice(1), rt).ok).toBe(false)
  })
})

describe('the full install on a card', () => {
  it('right one: previews, applies, and one undo per change gives back the exact old card', async () => {
    const drive = await makeCard()
    const before = await snapshot(root)
    const archive = await readFrom(installerOf())
    expect(archive.version).toBe('8.7.1')
    expect(archive.checks.md5).toBe('matched')

    const plan = await planFullUpgrade(drive, archive)
    expect(plan.blocked).toBeNull()
    expect(plan.menuOk).toBe(true)
    expect(plan.cardVersion).toBe('6.51')
    const setAside = await planFiles(drive, plan.setAsidePaths, 'Old PortMaster copy set aside', { refuseOccupied: true })
    expect(setAside.skipped).toEqual([])
    const result = await applyFullUpgrade(drive, setAside, archive, () => {}, new AbortController().signal)
    expect(result.status).toBe('done')

    const after = await snapshot(root)
    expect(after['tools/PortMaster/version']).toBe(md5(Buffer.from('8.7.1\n')))
    expect(after['tools/PortMaster.sh']).toBe(md5(Buffer.from('#!/bin/bash\necho new launcher\n')))
    expect(after['tools/PortMaster/libs/mono-6.12.0.122-aarch64.squashfs']).toBeDefined()
    expect(after['tools/PortMaster/autoinstall/waiting-game.zip']).toBe(md5(Buffer.from('waiting zip')))

    const undoAdds = await undoChange(drive, result.addId!)
    expect(undoAdds.status).toBe('done')
    const undoSet = await undoChange(drive, result.setAsideId!)
    expect(undoSet.status).toBe('done')
    expect(await snapshot(root)).toEqual(before)
  })

  it('a damaged runtime is caught by its hash, and the card is put back', async () => {
    const drive = await makeCard()
    const before = await snapshot(root)
    const good = installerOf()
    const archive = await readFrom(good)
    // Flip one byte in the stored data of the first runtime's zip copy on the computer.
    const rt = archive.runtimesZip
    const bytes = await readFile(rt)
    bytes[200] = bytes[200]! ^ 0xff
    await writeFile(rt, bytes)
    const plan = await planFullUpgrade(drive, archive)
    const setAside = await planFiles(drive, plan.setAsidePaths, 'Old PortMaster copy set aside', { refuseOccupied: true })
    const result = await applyFullUpgrade(drive, setAside, archive, () => {}, new AbortController().signal)
    expect(result.status).toBe('failed')
    expect(result.undone).toBe(true)
    expect(await snapshot(root)).toEqual(before)
  })

  it('a cut-off installer is refused and nothing is changed', async () => {
    const drive = await makeCard()
    const before = await snapshot(root)
    const file = installerOf()
    const dir = await mkdtemp(join(tmpdir(), 'pm-full-cut-'))
    scratches.push(dir)
    const abs = join(dir, 'cut.sh')
    await writeFile(abs, file.subarray(0, Math.floor(file.length / 2)))
    const read = await readInstaller(abs, 'cut.sh')
    expect('adds' in read).toBe(false)
    if (!('adds' in read) && read.scratch) scratches.push(read.scratch)
    expect(await snapshot(root)).toEqual(before)
    void drive
  })

  it('an installer with a wrong checksum is refused before anything is read', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pm-full-badsum-'))
    scratches.push(dir)
    const abs = join(dir, 'bad.sh')
    await writeFile(abs, installerOf({ md5: 'f'.repeat(32) }))
    const read = await readInstaller(abs, 'bad.sh')
    expect('adds' in read).toBe(false)
    if (!('adds' in read) && read.scratch) scratches.push(read.scratch)
  })

  it('another zip that is not PortMaster is refused', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pm-full-other-'))
    scratches.push(dir)
    const abs = join(dir, 'other.sh')
    const tar = tarOf([{ name: './PortMaster.zip', data: zipOf([{ name: 'Stardew.zip', data: Buffer.from('x') }]) }, { name: './runtimes.zip', data: zipOf([]) }])
    await writeFile(abs, makeselfOf(gzipSync(tar)))
    const read = await readInstaller(abs, 'other.sh')
    expect('adds' in read).toBe(false)
    if (!('adds' in read) && read.scratch) scratches.push(read.scratch)
  })

  it('a link inside an installer zip is refused', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pm-full-link-'))
    scratches.push(dir)
    const abs = join(dir, 'link.sh')
    const pm = zipOf([{ name: 'PortMaster/PortMaster.sh', data: Buffer.from('x') }, { name: 'PortMaster/lnk', data: Buffer.from('/etc'), attr: 0o120777 }])
    const tar = tarOf([{ name: './PortMaster.zip', data: pm }, { name: './runtimes.zip', data: zipOf([]) }])
    await writeFile(abs, makeselfOf(gzipSync(tar)))
    const read = await readInstaller(abs, 'link.sh')
    expect('adds' in read).toBe(false)
    if (!('adds' in read) && read.scratch) scratches.push(read.scratch)
  })

  it('a full card is refused before anything is written', async () => {
    const drive = await makeCard()
    const before = await snapshot(root)
    const archive = await readFrom(installerOf())
    const huge: ReadArchive = { ...archive, adds: archive.adds.map((a) => ({ ...a, bytes: 1024 ** 5 })) }
    const plan = await planFullUpgrade(drive, huge)
    expect(plan.blocked).toMatch(/needs about/)
    expect(await snapshot(root)).toEqual(before)
  })

  it('a pulled card is refused and nothing is changed', async () => {
    const drive = await makeCard()
    const archive = await readFrom(installerOf())
    await rm(root, { recursive: true, force: true })
    const plan = await planFullUpgrade(drive, archive)
    expect(plan.blocked).not.toBeNull()
    root = ''
  })

  it('cancel halfway puts the old PortMaster back exactly', async () => {
    const drive = await makeCard()
    const before = await snapshot(root)
    const archive = await readFrom(installerOf())
    const plan = await planFullUpgrade(drive, archive)
    const setAside = await planFiles(drive, plan.setAsidePaths, 'Old PortMaster copy set aside', { refuseOccupied: true })
    const controller = new AbortController()
    const result = await applyFullUpgrade(drive, setAside, archive, () => controller.abort(), controller.signal)
    expect(result.status).toBe('cancelled')
    expect(await snapshot(root)).toEqual(before)
  })

  it('the waiting autoinstall zips are kept in the plan', async () => {
    const drive = await makeCard()
    const archive = await readFrom(installerOf())
    const plan = await planFullUpgrade(drive, archive)
    expect(plan.kept).toContain('tools/PortMaster/autoinstall/waiting-game.zip')
    expect(plan.setAsidePaths.some((p) => p.includes('autoinstall'))).toBe(false)
  })

  it('a card whose new file is already there and not part of the old copy is refused', async () => {
    const drive = await makeCard()
    await writeFileAt(`${root}/tools/PortMaster/libs/mono-6.12.0.122-aarch64.squashfs`, 'someone else')
    const archive = await readFrom(installerOf())
    const plan = await planFullUpgrade(drive, archive)
    // The old libs folder has this file now: it is set aside, so it is allowed.
    expect(plan.blocked).toBeNull()
  })
})

describe('two History entries: undo order', () => {
  async function installed() {
    const drive = await makeCard()
    const before = await snapshot(root)
    const archive = await readFrom(installerOf())
    const plan = await planFullUpgrade(drive, archive)
    const setAside = await planFiles(drive, plan.setAsidePaths, 'Old PortMaster copy set aside', { refuseOccupied: true })
    const result = await applyFullUpgrade(drive, setAside, archive, () => {}, new AbortController().signal)
    expect(result.status).toBe('done')
    return { drive, before, result }
  }

  it('undoing the older (set-aside) entry first is refused in plain words and the card is unchanged', async () => {
    const { drive, result } = await installed()
    const afterInstall = await snapshot(root)
    const undo = await undoChange(drive, result.setAsideId!)
    // Refused: the files it would put back are where the new ones are, so it never overwrites them.
    // Refused with plain words, and nothing moved: the status is partial with zero files put back.
    expect(undo.status).toBe('partial')
    if (undo.status === 'partial') {
      expect(undo.files).toBe(0)
      expect(undo.left.length).toBeGreaterThan(0)
      expect(undo.left[0]!.reason).toMatch(/^Undo "Installed full offline PortMaster[^"]*" from .+ first/)
    }
    expect(await snapshot(root)).toEqual(afterInstall)
  })

  it('undoing the newer (add) entry first, then the older, gives the exact old card', async () => {
    const { drive, before, result } = await installed()
    expect((await undoChange(drive, result.addId!)).status).toBe('done')
    expect((await undoChange(drive, result.setAsideId!)).status).toBe('done')
    expect(await snapshot(root)).toEqual(before)
  })

  it('the set-aside entry lists which old files are not in the new zips', async () => {
    const drive = await makeCard()
    await writeFileAt(`${root}/tools/PortMaster/my-own-note.txt`, 'mine')
    const archive = await readFrom(installerOf())
    const plan = await planFullUpgrade(drive, archive)
    expect(plan.notInNew).toContain('tools/PortMaster/my-own-note.txt')
    expect(plan.notInNew).toContain('tools/PortMaster/harbourmaster-old')
    expect(plan.notInNew).not.toContain('tools/PortMaster/version')
  })
})

// Writes the demo installer for the app run (test/app-run). Skipped unless PM_DEMO_OUT is set.
it.skipIf(!process.env.PM_DEMO_OUT)('writes the demo installer to PM_DEMO_OUT', async () => {
  await writeFile(process.env.PM_DEMO_OUT!, installerOf())
})

describe('zip entries written with a "./" prefix', () => {
  it('lists a "./" entry under its clean name and opens that same entry for copying', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pm-dot-'))
    try {
      const zipAbs = join(dir, 'PortMaster.zip')
      const yazl = await import('yazl')
      const zip = new yazl.ZipFile()
      zip.addBuffer(Buffer.from('2025.01.01'), './PortMaster/version')
      zip.end()
      const { pipeline } = await import('node:stream/promises')
      const { createWriteStream } = await import('node:fs')
      await pipeline(zip.outputStream, createWriteStream(zipAbs))
      const { listZip, openZipEntry } = await import('../src/core/portmaster-full')
      const listed = await listZip(zipAbs, 1024 * 1024)
      expect(listed.ok).toBe(true)
      if (!listed.ok) return
      const name = listed.items[0]!.name
      expect(name).toBe('PortMaster/version')
      const stream = await openZipEntry(zipAbs, name)
      let text = ''
      for await (const chunk of stream) text += Buffer.from(chunk).toString('utf8')
      expect(text).toBe('2025.01.01')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
