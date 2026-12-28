import { createHash, randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crc32, deflateRawSync } from 'node:zlib'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { applyStreamedFiles, listChanges, undoChange } from '../src/core/changes'
import { checkEntries, FAT_MAX_FILE, freeBytesOf, isFat, nameProblem, openOffers, planUnpack, unpackableConsole, type RawEntry, isMacExtra } from '../src/core/archives'
import { consoleInfo } from '../src/core/consoles'
import { openSevenZip } from '../src/core/os-image'
import { makeSampleCard } from '../src/core/sample'
import { tool } from '../src/main/tools/unpack-games'
import type { ToolContext } from '../src/core/tool-types'
import type { Drive } from '../src/core/types'

/*
 * Made-up archives only. Zip files are written here by hand so that a size, a checksum or a name can be made to lie.
 * 7z files are made with the bundled 7-Zip helper.
 */

let base: string
let root: string
let games: string
let drive: Drive
let seven: string
let releaseSeven: () => Promise<void>

beforeAll(async () => {
  base = await mkdtemp(join(tmpdir(), 'studio-unpack-tools-'))
  const handle = await openSevenZip(base)
  seven = handle.path
  releaseSeven = handle.dispose
})

afterAll(async () => {
  await releaseSeven()
  await rm(base, { recursive: true, force: true })
})

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-unpack-'))
  games = join(root, 'EASYROMS')
  await mkdir(games, { recursive: true })
  drive = cardWith('exFAT')
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

function cardWith(filesystem: string, overrides: Partial<Drive> = {}): Drive {
  return {
    id: 'test-card',
    name: 'Test card',
    size: 32_000_000_000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [{ label: 'EASYROMS', filesystem, size: 32_000_000_000, mountPath: games }],
    ...overrides
  }
}

async function put(rel: string, content: string | Buffer = `data:${rel}`): Promise<void> {
  const abs = join(games, ...rel.split('/'))
  await mkdir(join(abs, '..'), { recursive: true })
  await writeFile(abs, content)
}

function sha(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex')
}

async function shaOf(rel: string): Promise<string> {
  return sha(await readFile(join(games, ...rel.split('/'))))
}

/** Every file and folder under the games partition, as "path size", so a card can be compared before and after. */
async function snapshot(dir = games, prefix = ''): Promise<string[]> {
  const out: string[] = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    // The studio's own history folder is kept after an undo, as designed. Everything else must match.
    if (prefix === '' && entry.name === '.rk3326-studio') continue
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    const abs = join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(`${rel}/`)
      out.push(...(await snapshot(abs, rel)))
    } else {
      const info = await stat(abs)
      out.push(`${rel} ${info.size} ${info.mtimeMs}`)
    }
  }
  return out.sort()
}

/* ---------- Made-up zip files ---------- */

interface ZipSpec {
  name: string
  data?: Buffer
  /** Size written in the listing. Defaults to the real size. */
  declared?: number
  /** Checksum written in the listing. Defaults to the real one. */
  crc?: number
  encrypted?: boolean
  symlink?: boolean
  directory?: boolean
  /** Writes the size as a 64-bit value, so it can be larger than 4 GB. */
  zip64?: boolean
  /** Stores the data deflated. Its listed size is then checked while it is read, not when it is listed. */
  deflate?: boolean
}

function buildZip(entries: ZipSpec[]): Buffer {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8')
    const plain = e.directory ? Buffer.alloc(0) : (e.data ?? Buffer.alloc(0))
    // Traditional encryption puts a 12-byte header before the data, as real encrypted archives do.
    const packed = e.deflate ? deflateRawSync(plain) : plain
    const data = e.encrypted ? Buffer.concat([randomBytes(12), packed]) : packed
    const method = e.deflate ? 8 : 0
    const crc = e.crc ?? (e.directory ? 0 : crc32(plain))
    const flags = e.encrypted ? 1 : 0
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(flags, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt16LE(0x21, 12)
    local.writeUInt32LE(crc >>> 0, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(plain.length, 22)
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(0, 28)
    const headerOffset = offset
    locals.push(local, name, data)
    offset += 30 + name.length + data.length

    const declared = e.declared ?? plain.length
    const extra = e.zip64 ? zip64Extra(declared, data.length) : Buffer.alloc(0)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(e.symlink ? (3 << 8) | 20 : 20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(flags, 8)
    central.writeUInt16LE(method, 10)
    central.writeUInt16LE(0x21, 14)
    central.writeUInt32LE(crc >>> 0, 16)
    central.writeUInt32LE(e.zip64 ? 0xffffffff : data.length, 20)
    central.writeUInt32LE(e.zip64 ? 0xffffffff : declared, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt16LE(extra.length, 30)
    central.writeUInt32LE(
      e.symlink ? (0o120777 << 16) >>> 0 : e.directory ? ((0o040755 << 16) | 0x10) >>> 0 : (0o100644 << 16) >>> 0,
      38
    )
    central.writeUInt32LE(headerOffset, 42)
    centrals.push(central, name, extra)
  }
  const central = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(central.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, central, end])
}

function zip64Extra(uncompressed: number, compressed: number): Buffer {
  const extra = Buffer.alloc(4 + 16)
  extra.writeUInt16LE(0x0001, 0)
  extra.writeUInt16LE(16, 2)
  extra.writeBigUInt64LE(BigInt(uncompressed), 4)
  extra.writeBigUInt64LE(BigInt(compressed), 12)
  return extra
}

/** Random bytes, so no two test files look alike and a wrong write can't pass by accident. */
function payload(bytes: number): Buffer {
  return randomBytes(bytes)
}

/** Writes a zip file into a folder on the card and returns its bytes. */
async function zipAt(rel: string, entries: ZipSpec[]): Promise<Buffer> {
  const bytes = buildZip(entries)
  await put(rel, bytes)
  return bytes
}

/** Makes a 7z file of stored (uncompressed) entries with the bundled 7-Zip, inside the card folder `folderRel`. */
async function sevenZipAt(folderRel: string, archiveName: string, files: { rel: string; data: Buffer }[]): Promise<void> {
  const staging = await mkdtemp(join(base, 'stage-'))
  try {
    for (const f of files) {
      const abs = join(staging, ...f.rel.split('/'))
      await mkdir(join(abs, '..'), { recursive: true })
      await writeFile(abs, f.data)
    }
    const folder = join(games, ...folderRel.split('/'))
    await mkdir(folder, { recursive: true })
    execFileSync(seven, ['a', '-t7z', '-mx=0', '-y', join(folder, archiveName), ...files.map((f) => f.rel)], { cwd: staging, stdio: 'ignore' })
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
}

/** Plans, and unpacks every offer (or the ones with the given numbers). */
async function unpackAll(d: Drive = drive, ids?: number[]) {
  const plan = await planUnpack(d, { seven })
  const chosen = plan.offers.filter((o) => ids === undefined || ids.includes(o.id))
  const free = (await freeBytesOf(games)) ?? 0
  const opened = openOffers(chosen, { freeBytes: free, seven })
  try {
    const outcome = await applyStreamedFiles(d, opened.files, 'Unpack test')
    return { plan, outcome, fault: opened.fault() }
  } finally {
    await opened.close()
  }
}

/* ---------- Offers ---------- */

describe('offers', () => {
  it('offers a zipped PSP game and unpacks it byte for byte, keeping the archive', async () => {
    const iso = payload(300_000)
    const archive = await zipAt('psp/Game.zip', [{ name: 'Game.iso', data: iso }])
    const archiveHash = sha(archive)

    const plan = await planUnpack(drive, { seven })
    expect(plan.skipped).toEqual([])
    expect(plan.offers).toHaveLength(1)
    expect(plan.offers[0]!.consoleName).toBe('PlayStation Portable')
    expect(plan.offers[0]!.files.map((f) => f.rel)).toEqual(['psp/Game.iso'])

    const { outcome } = await unpackAll(drive)
    expect(outcome.status).toBe('done')
    expect(await shaOf('psp/Game.iso')).toBe(sha(iso))
    expect(await shaOf('psp/Game.zip')).toBe(archiveHash)
  })

  it('records the unpack so History can list it', async () => {
    await zipAt('psp/Game.zip', [{ name: 'Game.iso', data: payload(1000) }])
    const { outcome } = await unpackAll(drive)
    expect(outcome.status).toBe('done')
    const changes = await listChanges(drive)
    expect(changes).toHaveLength(1)
    expect(changes[0]).toMatchObject({ title: 'Unpack test', files: 1, removes: true })
  })

  it('undo removes the unpacked files and leaves the card as it was', async () => {
    await zipAt('psp/Game.zip', [{ name: 'Sub/Game.iso', data: payload(5000) }, { name: 'Sub/Game.cso', data: payload(70) }])
    const before = await snapshot()
    const { outcome } = await unpackAll(drive)
    expect(outcome.status).toBe('done')
    if (outcome.status !== 'done') return
    expect(existsSync(join(games, 'psp', 'Sub', 'Game.iso'))).toBe(true)

    const undone = await undoChange(drive, outcome.changeId)
    expect(undone.status).toBe('done')
    expect(await snapshot()).toEqual(before)
  })

  it('unpacks a 7z archive into the folder the archive is in, creating folders as needed', async () => {
    const iso = payload(120_000)
    await sevenZipAt('psp/sub', 'Pack.7z', [{ rel: 'Two.iso', data: iso }])
    const archiveHash = await shaOf('psp/sub/Pack.7z')

    const plan = await planUnpack(drive, { seven })
    expect(plan.skipped).toEqual([])
    expect(plan.offers.map((o) => o.files.map((f) => f.rel))).toEqual([['psp/sub/Two.iso']])

    const { outcome } = await unpackAll(drive)
    expect(outcome.status).toBe('done')
    expect(await shaOf('psp/sub/Two.iso')).toBe(sha(iso))
    expect(await shaOf('psp/sub/Pack.7z')).toBe(archiveHash)
  })

  it('keeps the data of a small 7z when 7-Zip finishes before the first read', async () => {
    const data = payload(4000)
    await sevenZipAt('psp/sub', 'Pack.7z', [{ rel: 'Two.iso', data }])
    const plan = await planUnpack(drive, { seven })
    const opened = openOffers(plan.offers, { freeBytes: 1e12, seven })
    try {
      const source = await opened.files[0]!.open()
      // A busy computer: 7-Zip has long exited by the time the first piece is asked for.
      await new Promise((r) => setTimeout(r, 1500))
      const pieces: Uint8Array[] = []
      for await (const piece of source) pieces.push(piece)
      expect(Buffer.concat(pieces).equals(data)).toBe(true)
      expect(opened.fault()).toBeNull()
    } finally {
      await opened.close()
    }
  })

  it('takes back a 7z unpack, including the folders it made', async () => {
    await sevenZipAt('psp/sub', 'Pack.7z', [{ rel: 'Two.iso', data: payload(4000) }])
    const before = await snapshot()
    const { outcome } = await unpackAll(drive)
    if (outcome.status !== 'done') throw new Error('expected done')
    expect((await undoChange(drive, outcome.changeId)).status).toBe('done')
    expect(await snapshot()).toEqual(before)
  })

  it('offers several archives at once, and each one only when ticked', async () => {
    await zipAt('psp/A.zip', [{ name: 'A.iso', data: payload(100) }])
    await zipAt('psp/B.zip', [{ name: 'B.cso', data: payload(200) }])
    const { outcome } = await unpackAll(drive, [1])
    expect(outcome.status).toBe('done')
    expect(existsSync(join(games, 'psp', 'B.cso'))).toBe(true)
    expect(existsSync(join(games, 'psp', 'A.iso'))).toBe(false)
  })

  it('an archive that the console reads itself is never offered', async () => {
    await zipAt('nds/Game.zip', [{ name: 'Game.nds', data: payload(100) }])
    const plan = await planUnpack(drive, { seven })
    expect(plan.offers).toEqual([])
    expect(plan.skipped).toEqual([])
  })
})

/* ---------- Arcade, ScummVM, DOS and ports folders ---------- */

describe('folders that are never unpacked', () => {
  it.each([
    ['neogeocd', 'Game.chd'],
    ['daphne', 'Game.daphne'],
    ['ports', 'run.sh'],
    ['scummvm', 'Game.scummvm'],
    ['cps2', 'game.bin'],
    ['mame', 'game.chd'],
    ['arcade', 'game.bin'],
    ['neogeo', 'game.neo'],
    ['cps1', 'game.bin'],
    ['naomi', 'game.bin'],
    ['atomiswave', 'game.bin'],
    ['dos', 'GAME.EXE']
  ])('never offers an archive in %s', async (folder, inside) => {
    await zipAt(`${folder}/Game.zip`, [{ name: inside, data: payload(64) }])
    const plan = await planUnpack(drive, { seven })
    expect(plan.offers).toEqual([])
    expect(plan.skipped).toEqual([])
    expect(existsSync(join(games, folder, inside))).toBe(false)
  })

  it('treats Neo Geo, CPS, MAME and arcade consoles as never unpackable, whatever their types', () => {
    for (const folder of ['neogeo', 'cps1', 'cps3', 'mame', 'mame2003', 'naomi', 'atomiswave', 'arcade', 'daphne', 'alg']) {
      const info = consoleInfo(folder)
      expect(info, folder).toBeDefined()
      expect(unpackableConsole(info!), folder).toBe(false)
    }
    expect(unpackableConsole(consoleInfo('psp')!)).toBe(true)
    // Neo Geo CD is a disc console, not an arcade set. It is kept out of unpacking by its own flag in the data file.
    expect(consoleInfo('neogeocd')!.arcade).toBe(false)
    expect(unpackableConsole(consoleInfo('neogeocd')!)).toBe(false)
  })
})

/* ---------- Reasons an archive is skipped ---------- */

describe('skipped archives', () => {
  it('reports an archive with a file the console cannot read, and leaves it alone', async () => {
    const bytes = await zipAt('psp/Mixed.zip', [{ name: 'Game.iso', data: payload(50) }, { name: 'readme.txt', data: Buffer.from('hi') }])
    const plan = await planUnpack(drive, { seven })
    expect(plan.offers).toEqual([])
    expect(plan.skipped).toHaveLength(1)
    expect(plan.skipped[0]!.reason).toMatch(/\.txt/)
    expect(sha(await readFile(join(games, 'psp', 'Mixed.zip')))).toBe(sha(bytes))
  })

  it('never overwrites a file that is already on the card', async () => {
    await put('psp/Game.iso', 'the one already here')
    await zipAt('psp/Game.zip', [{ name: 'Game.iso', data: payload(100) }])
    const plan = await planUnpack(drive, { seven })
    expect(plan.offers).toEqual([])
    expect(plan.skipped[0]!.reason).toMatch(/already on the card/)
    expect(await readFile(join(games, 'psp', 'Game.iso'), 'utf8')).toBe('the one already here')
  })

  it('reports a split archive and skips it', async () => {
    await zipAt('psp/Big.zip', [{ name: 'Big.iso', data: payload(100) }])
    await put('psp/Big.z01', 'part one')
    const plan = await planUnpack(drive, { seven })
    expect(plan.offers).toEqual([])
    expect(plan.skipped[0]!.reason).toMatch(/split/)
  })

  it('reports a password-protected archive and skips it', async () => {
    await zipAt('psp/Locked.zip', [{ name: 'Locked.iso', data: payload(100), encrypted: true }])
    const plan = await planUnpack(drive, { seven })
    expect(plan.offers).toEqual([])
    expect(plan.skipped[0]!.reason).toMatch(/password/)
  })

  it('reports a damaged archive and skips it', async () => {
    await put('psp/Broken.zip', randomBytes(4096))
    const plan = await planUnpack(drive, { seven })
    expect(plan.offers).toEqual([])
    expect(plan.skipped[0]!.reason).toMatch(/couldn't be read/)
  })

  it('refuses a 4 GB file on a FAT32 games partition, and says so', async () => {
    await zipAt('psp/Huge.zip', [{ name: 'Huge.iso', data: payload(10), declared: FAT_MAX_FILE + 1, zip64: true, deflate: true }])
    const plan = await planUnpack(cardWith('FAT32'), { seven })
    expect(plan.offers).toEqual([])
    expect(plan.skipped[0]!.reason).toMatch(/FAT32/)
  })

  it('offers the same 4 GB file on exFAT, which can hold it', async () => {
    await zipAt('psp/Huge.zip', [{ name: 'Huge.iso', data: payload(10), declared: FAT_MAX_FILE + 1, zip64: true, deflate: true }])
    const plan = await planUnpack(cardWith('exFAT'), { seven })
    expect(plan.skipped).toEqual([])
    expect(plan.offers).toHaveLength(1)
  })

  it('knows FAT from exFAT', () => {
    expect(isFat('FAT32')).toBe(true)
    expect(isFat('vfat')).toBe(true)
    expect(isFat('exFAT')).toBe(false)
    expect(isFat(null)).toBe(false)
  })

  it('does not offer anything from an unsafe card', async () => {
    await zipAt('psp/Game.zip', [{ name: 'Game.iso', data: payload(10) }])
    const plan = await planUnpack(cardWith('exFAT', { system: true }), { seven })
    expect(plan.offers).toEqual([])
    expect(plan.notes.join(' ')).toMatch(/runs your computer/)
  })
})

/* ---------- Names ---------- */

describe('names from an archive', () => {
  it.each([
    ['../../escape.iso', 'uses an empty name, "." or ".."'],
    ['psp/../../escape.iso', 'uses an empty name, "." or ".."'],
    ['/absolute.iso', 'is an absolute path'],
    ['C:/drive.iso', 'starts with a drive letter'],
    ['back\\slash.iso', 'backslash'],
    ['CON.iso', 'Windows reserves'],
    ['aux.txt', 'Windows reserves'],
    ['bad<name>.iso', "character that Windows and FAT can't hold"],
    ['question?.iso', "character that Windows and FAT can't hold"],
    ['trailing.iso.', 'ends in a dot or space'],
    ['space .iso ', 'ends in a dot or space'],
    ['control\u0001.iso', 'control character'],
    ['double//slash.iso', 'uses an empty name, "." or ".."'],
    ['./dot.iso', 'uses an empty name, "." or ".."'],
    ['x'.repeat(300) + '.iso', 'too long']
  ])('refuses %j', (name, reason) => {
    expect(nameProblem(name)).toMatch(new RegExp(reason.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
  })

  it('accepts an ordinary name with spaces and brackets', () => {
    expect(nameProblem('Folder/Game (USA) [v1.1].iso')).toBeNull()
  })

  it('an archive with a bad name is refused and nothing is written', async () => {
    await zipAt('psp/Evil.zip', [{ name: '../../escape.iso', data: payload(100) }])
    const before = await snapshot()
    const plan = await planUnpack(drive, { seven })
    expect(plan.offers).toEqual([])
    expect(plan.skipped).toHaveLength(1)
    expect(existsSync(join(root, 'escape.iso'))).toBe(false)
    expect(await snapshot()).toEqual(before)
  })

  it('refuses two names that differ only in letter case', async () => {
    await zipAt('psp/Case.zip', [{ name: 'Game.iso', data: payload(10) }, { name: 'game.iso', data: payload(10) }])
    const plan = await planUnpack(drive, { seven })
    expect(plan.offers).toEqual([])
    expect(plan.skipped[0]!.reason).toMatch(/letter case/)
  })

  it('refuses a file and a folder with the same name', () => {
    const info = consoleInfo('psp')!
    const raw: RawEntry[] = [
      { name: 'Game.iso', isDir: false, isLink: false, bytes: 1, crc32: 0, encrypted: false },
      { name: 'Game.iso/inside.iso', isDir: false, isLink: false, bytes: 1, crc32: 0, encrypted: false }
    ]
    expect(checkEntries(raw, info).ok).toBe(false)
  })

  it('refuses a link in an archive', async () => {
    await zipAt('psp/Link.zip', [{ name: 'Game.iso', data: payload(10), symlink: true }])
    const plan = await planUnpack(drive, { seven })
    expect(plan.offers).toEqual([])
    expect(plan.skipped[0]!.reason).toMatch(/link/)
  })

  it('refuses an archive with more than 1,000 entries', async () => {
    const entries: ZipSpec[] = []
    for (let i = 0; i <= 1000; i++) entries.push({ name: `f${i}.iso`, data: Buffer.alloc(1) })
    await zipAt('psp/Many.zip', entries)
    const plan = await planUnpack(drive, { seven })
    expect(plan.offers).toEqual([])
    expect(plan.skipped[0]!.reason).toMatch(/1000 entries/)
  })
})

/* ---------- Sizes and checksums that lie ---------- */

describe('an archive whose listing lies', () => {
  it('stops and leaves no partial file when the data is larger than listed', async () => {
    const real = payload(20_000)
    await zipAt('psp/Lie.zip', [{ name: 'Lie.iso', data: real, declared: 5000, deflate: true }])
    const before = await snapshot()
    const { outcome, fault } = await unpackAll(drive)
    expect(outcome.status).toBe('failed')
    expect(fault).toMatch(/Lie\.zip is damaged/)
    expect(await snapshot()).toEqual(before)
  })

  it('refuses a stored file whose listed size differs from its stored size, when it is listed', async () => {
    await zipAt('psp/Stored.zip', [{ name: 'Stored.iso', data: payload(1000), declared: 9000 }])
    const plan = await planUnpack(drive, { seven })
    expect(plan.offers).toEqual([])
    expect(plan.skipped[0]!.reason).toMatch(/couldn't be read/)
  })

  it('stops when the data is shorter than listed', async () => {
    await zipAt('psp/Short.zip', [{ name: 'Short.iso', data: payload(1000), declared: 9000, deflate: true }])
    const before = await snapshot()
    const { outcome, fault } = await unpackAll(drive)
    expect(outcome.status).toBe('failed')
    expect(fault).toMatch(/damaged/)
    expect(await snapshot()).toEqual(before)
  })

  it('stops on a checksum that does not match the data', async () => {
    const data = payload(4000)
    await zipAt('psp/Bad.zip', [{ name: 'Bad.iso', data, crc: crc32(data) ^ 0x1234 }])
    const before = await snapshot()
    const { outcome, fault } = await unpackAll(drive)
    expect(outcome.status).toBe('failed')
    expect(fault).toMatch(/checksum/)
    expect(await snapshot()).toEqual(before)
  })

  it('a damaged second archive undoes the first, so nothing is left half done', async () => {
    await zipAt('psp/A.zip', [{ name: 'A.iso', data: payload(3000) }])
    await zipAt('psp/B.zip', [{ name: 'B.iso', data: payload(3000), declared: 100, deflate: true }])
    const before = await snapshot()
    const { outcome, plan } = await unpackAll(drive)
    expect(plan.offers).toHaveLength(2)
    expect(outcome.status).toBe('failed')
    expect(await snapshot()).toEqual(before)
  })
})

/* ---------- Space, cancel and the card ---------- */

describe('space and cancel', () => {
  it('leaves nothing behind when cancelled before it starts', async () => {
    await zipAt('psp/Game.zip', [{ name: 'Game.iso', data: payload(50_000) }])
    const before = await snapshot()
    const plan = await planUnpack(drive, { seven })
    const controller = new AbortController()
    controller.abort()
    const opened = openOffers(plan.offers, { freeBytes: 1e12, seven, signal: controller.signal })
    try {
      const outcome = await applyStreamedFiles(drive, opened.files, 'Cancelled', () => {}, controller.signal)
      expect(outcome.status).toBe('failed')
    } finally {
      await opened.close()
    }
    expect(await snapshot()).toEqual(before)
  })

  it('stops when the bytes would need more room than the card has', async () => {
    await sevenZipAt('psp', 'Room.7z', [{ rel: 'Room.iso', data: payload(200_000) }])
    const before = await snapshot()
    const plan = await planUnpack(drive, { seven })
    const opened = openOffers(plan.offers, { freeBytes: 100_000, seven })
    try {
      const outcome = await applyStreamedFiles(drive, opened.files, 'Too big')
      expect(outcome.status).toBe('failed')
      expect(opened.fault()).toMatch(/more room/)
    } finally {
      await opened.close()
    }
    expect(await snapshot()).toEqual(before)
  })

  it('looking changes nothing on the card, and 10,000 games are listed quickly', async () => {
    await mkdir(join(games, 'psp'), { recursive: true })
    for (let i = 0; i < 10_000; i++) await writeFile(join(games, 'psp', `Game${String(i).padStart(5, '0')}.iso`), '')
    await zipAt('psp/Extra.zip', [{ name: 'Extra.iso', data: payload(100) }])
    const before = await snapshot()
    const started = Date.now()
    const plan = await planUnpack(drive, { seven })
    const took = Date.now() - started
    expect(plan.offers).toHaveLength(1)
    expect(took).toBeLessThan(60_000)
    expect(await snapshot()).toEqual(before)
  }, 120_000)
})

/* ---------- The window's tool ---------- */

function contextFor(d: Drive): ToolContext {
  return {
    drive: d,
    vault: root,
    signal: new AbortController().signal,
    progress: () => {},
    change: async (task) => task(),
    record: async () => {},
    askSave: async () => null,
    askOpen: async () => []
  }
}

describe('the tool', () => {
  it('scans, then unpacks only the chosen numbers', async () => {
    await zipAt('psp/A.zip', [{ name: 'A.iso', data: payload(100) }])
    await zipAt('psp/B.zip', [{ name: 'B.iso', data: payload(100) }])
    const ctx = contextFor(drive)
    const scanned = (await tool.actions.scan!(ctx, {})) as { planId: string; offers: { id: number; archive: string }[] }
    expect(scanned.offers.map((o) => o.archive).sort()).toEqual(['A.zip', 'B.zip'])
    const result = (await tool.actions.unpack!(ctx, { planId: scanned.planId, ids: [1] })) as { status: string; files: number }
    expect(result.status).toBe('done')
    expect(result.files).toBe(1)
    const sorted = scanned.offers.find((o) => o.archive === 'B.zip')!
    expect(existsSync(join(games, 'psp', sorted.archive.replace('.zip', '.iso')))).toBe(true)
    expect(existsSync(join(games, 'psp', 'A.iso'))).toBe(false)
  })

  it('refuses numbers that were not in the scan, and a plan id from an older scan', async () => {
    await zipAt('psp/A.zip', [{ name: 'A.iso', data: payload(100) }])
    const ctx = contextFor(drive)
    const scanned = (await tool.actions.scan!(ctx, {})) as { planId: string }
    await expect(tool.actions.unpack!(ctx, { planId: scanned.planId, ids: [9] })).rejects.toThrow('Bad choice')
    await expect(tool.actions.unpack!(ctx, { planId: 'aaaaaaaaaaaa', ids: [0] })).rejects.toThrow()
    await expect(tool.actions.unpack!(ctx, { planId: scanned.planId, ids: ['0'] })).rejects.toThrow('Bad choice')
  })

  it('reports a damaged archive in plain words and leaves no files', async () => {
    await zipAt('psp/Lie.zip', [{ name: 'Lie.iso', data: payload(5000), declared: 100, deflate: true }])
    const before = await snapshot()
    const ctx = contextFor(drive)
    const scanned = (await tool.actions.scan!(ctx, {})) as { planId: string; offers: { id: number }[] }
    const result = (await tool.actions.unpack!(ctx, { planId: scanned.planId, ids: [0] })) as { status: string; message: string }
    expect(result.status).toBe('failed')
    expect(result.message).toMatch(/damaged/)
    expect(await snapshot()).toEqual(before)
  })
})

describe('files a Mac adds to a zip', () => {
  it('are left out, and real names are not', () => {
    for (const name of ['__MACOSX/._Game.iso', '__MACOSX', 'folder/._Game.iso', '.DS_Store']) expect(isMacExtra(name)).toBe(true)
    for (const name of ['Game.iso', 'folder/Game.iso', '_Game.iso']) expect(isMacExtra(name)).toBe(false)
  })
})

describe('progress', () => {
  it('counts up through one big file', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'unpack-progress-'))
    const drive = await makeSampleCard(folder)
    const piece = Buffer.alloc(1000, 7)
    const seen: number[] = []
    const outcome = await applyStreamedFiles(
      drive,
      [{ path: 'psp/Progress.iso', bytes: 5000, crc32: crc32(Buffer.alloc(5000, 7)), open: async () => (async function* () { for (let i = 0; i < 5; i++) yield piece })() }],
      'Progress test',
      (p) => seen.push(p.done)
    )
    expect(outcome.status).toBe('done')
    expect(seen).toEqual([1000, 2000, 3000, 4000, 5000, 5000])
    await rm(folder, { recursive: true, force: true })
  })
})

/* ---------- Setting the original archive aside after an unpack ---------- */

describe('setting the original archive aside', () => {
  type Scanned = { planId: string; offers: { id: number; archive: string }[] }
  type Unpacked = { status: string; files: number; setAside?: { changeId: string; archives: number } }

  /** Unpacks one zipped PSP game through the tool, then returns the ids the window would hold. */
  async function unpackOne(ctx: ToolContext): Promise<{ changeId: string }> {
    const scanned = (await tool.actions.scan!(ctx, {})) as Scanned
    const result = (await tool.actions.unpack!(ctx, { planId: scanned.planId, ids: [0] })) as Unpacked
    expect(result.status).toBe('done')
    expect(result.setAside?.archives).toBe(1)
    return { changeId: result.setAside!.changeId }
  }

  async function setAsideOne(ctx: ToolContext) {
    const preview = (await tool.actions.previewSetAside!(ctx, { changeId: (await listChanges(drive)).find((c) => c.title.startsWith('Unpack'))!.id })) as {
      status: string
      planId: string
    }
    expect(preview.status).toBe('preview')
    return (await tool.actions.setAside!(ctx, { planId: preview.planId })) as { status: string }
  }

  async function setAsideRecordId(): Promise<string> {
    const found = (await listChanges(drive)).find((c) => c.title.startsWith('Set aside'))
    if (!found) throw new Error('no set-aside record')
    return found.id
  }

  it('is never offered for an archive that the console reads without unpacking', async () => {
    await zipAt('arcade/Game.zip', [{ name: 'game.bin', data: payload(100) }])
    const ctx = contextFor(drive)
    const scanned = (await tool.actions.scan!(ctx, {})) as Scanned
    expect(scanned.offers).toHaveLength(0)
  })

  it('moves the archive into the archive folder after a read-back unpack, and puts it back on undo', async () => {
    await zipAt('psp/Game.zip', [{ name: 'Game.iso', data: payload(3000) }])
    const ctx = contextFor(drive)
    const before = await snapshot()
    await unpackOne(ctx)
    expect(await setAsideOne(ctx)).toEqual({ status: 'done', message: expect.any(String) })
    expect(existsSync(join(games, 'psp', 'Game.zip'))).toBe(false)
    expect(existsSync(join(games, 'psp', 'Game.iso'))).toBe(true)

    expect((await undoChange(drive, await setAsideRecordId())).status).toBe('done')
    expect(existsSync(join(games, 'psp', 'Game.zip'))).toBe(true)
    expect((await undoChange(drive, (await listChanges(drive)).find((c) => c.title.startsWith('Unpack'))!.id)).status).toBe('done')
    expect(await snapshot()).toEqual(before)
  })

  it('never leaves the person with neither: undoing the unpack first is refused and keeps the files', async () => {
    await zipAt('psp/Game.zip', [{ name: 'Game.iso', data: payload(3000) }])
    const ctx = contextFor(drive)
    const before = await snapshot()
    const { changeId } = await unpackOne(ctx)
    await setAsideOne(ctx)
    const setAsideId = await setAsideRecordId()

    const refused = await undoChange(drive, changeId)
    expect(refused.status).toBe('partial')
    expect(refused.status === 'partial' && refused.files).toBe(0)
    expect(existsSync(join(games, 'psp', 'Game.iso'))).toBe(true)
    expect(existsSync(join(games, '.rk3326-studio', 'archive', setAsideId, 'psp', 'Game.zip'))).toBe(true)

    expect((await undoChange(drive, setAsideId)).status).toBe('done')
    expect(existsSync(join(games, 'psp', 'Game.zip'))).toBe(true)
    expect(existsSync(join(games, 'psp', 'Game.iso'))).toBe(true)
    expect((await undoChange(drive, changeId)).status).toBe('done')
    expect(await snapshot()).toEqual(before)
  })

  it('sets nothing aside when the unpack was undone after the preview', async () => {
    await zipAt('psp/Game.zip', [{ name: 'Game.iso', data: payload(3000) }])
    const ctx = contextFor(drive)
    const { changeId } = await unpackOne(ctx)
    const preview = (await tool.actions.previewSetAside!(ctx, { changeId })) as { planId: string }
    expect((await undoChange(drive, changeId)).status).toBe('done')
    const result = (await tool.actions.setAside!(ctx, { planId: preview.planId })) as { status: string }
    expect(result.status).toBe('failed')
    expect(existsSync(join(games, 'psp', 'Game.zip'))).toBe(true)
  })

  it('still undoes the set-aside alone, and then the unpack, with the card as it was', async () => {
    await zipAt('psp/Game.zip', [{ name: 'Game.iso', data: payload(3000) }])
    const ctx = contextFor(drive)
    const before = await snapshot()
    const { changeId } = await unpackOne(ctx)
    await setAsideOne(ctx)
    expect((await undoChange(drive, await setAsideRecordId())).status).toBe('done')
    expect((await undoChange(drive, changeId)).status).toBe('done')
    expect(await snapshot()).toEqual(before)
  })

  it('refuses to set aside when an unpacked file no longer matches, and moves nothing', async () => {
    await zipAt('psp/Game.zip', [{ name: 'Game.iso', data: payload(3000) }])
    const ctx = contextFor(drive)
    const { changeId } = await unpackOne(ctx)
    await writeFile(join(games, 'psp', 'Game.iso'), 'changed')
    const preview = (await tool.actions.previewSetAside!(ctx, { changeId })) as { status: string; message: string }
    expect(preview.status).toBe('failed')
    expect(preview.message).toMatch(/Game\.iso/)
    expect(existsSync(join(games, 'psp', 'Game.zip'))).toBe(true)
  })

  it('refuses to set aside when the archive has changed since the unpack', async () => {
    await zipAt('psp/Game.zip', [{ name: 'Game.iso', data: payload(3000) }])
    const ctx = contextFor(drive)
    const { changeId } = await unpackOne(ctx)
    await writeFile(join(games, 'psp', 'Game.zip'), 'something else entirely')
    const preview = (await tool.actions.previewSetAside!(ctx, { changeId })) as { status: string }
    expect(preview.status).toBe('failed')
    expect(existsSync(join(games, 'psp', 'Game.zip'))).toBe(true)
  })

  it('takes only a change id from the window, and an id can be used once', async () => {
    await zipAt('psp/Game.zip', [{ name: 'Game.iso', data: payload(3000) }])
    const ctx = contextFor(drive)
    await expect(tool.actions.previewSetAside!(ctx, { changeId: '../../etc' })).rejects.toThrow('Bad choice')
    await expect(tool.actions.setAside!(ctx, { planId: 'x' })).rejects.toThrow('Bad choice')
    const { changeId } = await unpackOne(ctx)
    const preview = (await tool.actions.previewSetAside!(ctx, { changeId })) as { planId: string }
    await tool.actions.setAside!(ctx, { planId: preview.planId })
    await expect(tool.actions.setAside!(ctx, { planId: preview.planId })).rejects.toThrow('Preview again first')
  })
})
