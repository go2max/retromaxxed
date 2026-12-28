import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { chmod, copyFile, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { crc32 } from 'node:zlib'
import * as yazl from 'yazl'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parseChecksumListText, type ChecksumList } from '../src/core/checksum-lists'
import { checkConsole, findEntry, headerRule, parse7zListing, presentConsoles, type ConsoleCheck, type FileResult, sumUp, type Status } from '../src/core/game-verify'
import { defaultSevenZipPath } from '../src/core/os-image'

const run = promisify(execFile)
let root: string
let games: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-verify-'))
  games = join(root, 'EASYROMS')
  await mkdir(games, { recursive: true })
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

function hashesOf(bytes: Buffer) {
  return {
    size: bytes.length,
    crc: (crc32(bytes) >>> 0).toString(16).padStart(8, '0'),
    md5: createHash('md5').update(bytes).digest('hex'),
    sha1: createHash('sha1').update(bytes).digest('hex')
  }
}

/** Builds a list in the Logiqx form from { rom name, the bytes the list hashes }. */
function listOf(roms: { rom: string; data: Buffer }[]): ChecksumList {
  const body = roms
    .map(({ rom, data }) => {
      const h = hashesOf(data)
      return `<game name="${rom}"><rom name="${rom}" size="${h.size}" crc="${h.crc}" md5="${h.md5}" sha1="${h.sha1}"/></game>`
    })
    .join('\n')
  return parseChecksumListText(`<datafile><header><name>Test list</name></header>\n${body}\n</datafile>`)
}

/** A deterministic, unremarkable byte string of a given length. */
function bytesOf(length: number, seed: number): Buffer {
  const out = Buffer.alloc(length)
  let x = seed * 2654435761 + 1
  for (let i = 0; i < length; i++) {
    x = (x * 1103515245 + 12345) & 0x7fffffff
    out[i] = 1 + (x % 254)
  }
  return out
}

async function putFile(folder: string, name: string, bytes: Buffer): Promise<void> {
  await mkdir(join(games, folder), { recursive: true })
  await writeFile(join(games, folder, name), bytes)
}

async function zipOf(entries: { name: string; data: Buffer; compress: boolean }[], path: string): Promise<void> {
  const zip = new yazl.ZipFile()
  for (const e of entries) zip.addBuffer(e.data, e.name, { compress: e.compress })
  const chunks: Buffer[] = []
  await new Promise<void>((resolve, reject) => {
    zip.outputStream.on('data', (c: Buffer) => chunks.push(c))
    zip.outputStream.on('end', () => resolve())
    zip.outputStream.on('error', reject)
    zip.end()
  })
  await writeFile(path, Buffer.concat(chunks))
}

function check(folder: string, list: ChecksumList, options: { mode?: 'quick' | 'full'; signal?: AbortSignal; sevenZipPath?: string } = {}) {
  return checkConsole({
    gamesRoot: games,
    folder,
    list,
    mode: options.mode ?? 'full',
    sevenZipPath: options.sevenZipPath ?? '/nonexistent/7za',
    signal: options.signal ?? new AbortController().signal,
    progress: () => {}
  })
}

function one(result: ConsoleCheck, name: string): FileResult {
  const found = result.files.find((f) => f.name === name)
  if (!found) throw new Error(`No result for ${name}: ${result.files.map((f) => f.name).join(', ')}`)
  return found
}

describe('a plain file', () => {
  it('matches the list under its own name', async () => {
    const data = bytesOf(4096, 1)
    await putFile('nes', 'Game (USA).nes', data)
    const result = await check('nes', listOf([{ rom: 'Game (USA).nes', data }]))
    expect(one(result, 'Game (USA).nes')).toMatchObject({ status: 'matches', how: 'Matches as is.' })
    expect(result.counts.matches).toBe(1)
  })

  it('is matches-with-another-name when the list calls it something else, and never offers a rename', async () => {
    const data = bytesOf(2048, 2)
    await putFile('nes', 'wrong name.nes', data)
    const result = await check('nes', listOf([{ rom: 'Right Name (Europe).nes', data }]))
    expect(one(result, 'wrong name.nes')).toMatchObject({ status: 'other-name', listName: 'Right Name (Europe).nes' })
  })

  it('is not on the list when one byte has changed, and is not called bad', async () => {
    const data = bytesOf(2048, 3)
    const changed = Buffer.from(data)
    changed[100] = changed[100]! ^ 0xff
    await putFile('nes', 'Game.nes', changed)
    const result = await check('nes', listOf([{ rom: 'Game.nes', data }]))
    const row = one(result, 'Game.nes')
    expect(row.status).toBe('not-on-list')
    expect(row.reason).toBe('Not on this list.')
    expect(JSON.stringify(result)).not.toMatch(/\bbad\b|broken|corrupt/i)
  })

  it('labels a homebrew file that is simply not on the list as not on the list', async () => {
    await putFile('nes', 'Homebrew Demo.nes', bytesOf(999, 9))
    const result = await check('nes', listOf([{ rom: 'Something Else.nes', data: bytesOf(999, 10) }]))
    expect(one(result, 'Homebrew Demo.nes').status).toBe('not-on-list')
  })

  it('reports a compressed disc and a track sheet as not checked, with the reason', async () => {
    await mkdir(join(games, 'psx'), { recursive: true })
    await writeFile(join(games, 'psx', 'Disc.chd'), bytesOf(300, 4))
    await writeFile(join(games, 'psx', 'Disc.cue'), 'FILE "Disc.bin" BINARY')
    const result = await check('psx', listOf([{ rom: 'x.bin', data: bytesOf(10, 5) }]))
    expect(one(result, 'Disc.chd')).toMatchObject({ status: 'not-checked' })
    expect(one(result, 'Disc.chd').reason).toMatch(/A compressed disc/)
    expect(one(result, 'Disc.cue').status).toBe('not-checked')
  })

  it('does not follow a symbolic link', async () => {
    const data = bytesOf(512, 6)
    await putFile('nes', 'real.nes', data)
    try {
      await symlink(join(games, 'nes', 'real.nes'), join(games, 'nes', 'link.nes'))
    } catch {
      return // Windows without link rights: nothing to check here.
    }
    const result = await check('nes', listOf([{ rom: 'real.nes', data }]))
    expect(one(result, 'link.nes').status).toBe('not-checked')
    expect(one(result, 'real.nes').status).toBe('matches')
  })
})

describe('copier headers', () => {
  it('skips an iNES header for NES and says so', async () => {
    const data = bytesOf(8192, 7)
    const file = Buffer.concat([Buffer.from('NES\x1a', 'latin1'), Buffer.alloc(12), data])
    await putFile('nes', 'Headered.nes', file)
    const result = await check('nes', listOf([{ rom: 'Headered.nes', data }]))
    expect(one(result, 'Headered.nes')).toMatchObject({ status: 'matches' })
    expect(one(result, 'Headered.nes').how).toBe('Matches after skipping the 16-byte iNES header.')
  })

  it('skips a 512-byte copier header on SNES when the size leaves 512 over', async () => {
    const data = bytesOf(32768, 8)
    const file = Buffer.concat([Buffer.alloc(512, 0x20), data])
    await putFile('snes', 'Copier.sfc', file)
    const result = await check('snes', listOf([{ rom: 'Copier.sfc', data }]))
    expect(one(result, 'Copier.sfc').how).toBe('Matches after skipping the 512-byte copier header.')
  })

  it('skips the Atari 7800 and Lynx headers', async () => {
    const a78 = bytesOf(4096, 11)
    // The Atari 7800 header is 128 bytes: a 1, the text ATARI7800, and padding.
    const a78File = Buffer.concat([Buffer.from([1, ...Buffer.from('ATARI7800', 'latin1')]), Buffer.alloc(118), a78])
    await putFile('atari7800', 'Cart.a78', a78File)
    const lnx = bytesOf(2048, 12)
    const lnxFile = Buffer.concat([Buffer.from('LYNX\0', 'latin1'), Buffer.alloc(59), lnx])
    await putFile('atarilynx', 'Cart.lnx', lnxFile)
    const list = listOf([
      { rom: 'Cart.a78', data: a78 },
      { rom: 'Cart.lnx', data: lnx }
    ])
    const result = await check('atari7800', list)
    expect(one(result, 'Cart.a78').how).toMatch(/Atari 7800 header/)
    const lynx = await check('atarilynx', list)
    expect(one(lynx, 'Cart.lnx').how).toMatch(/Lynx header/)
  })

  it('applies no header rule outside the consoles it belongs to', () => {
    const head = Buffer.from('NES\x1a' + '\0'.repeat(12), 'latin1')
    expect(headerRule('nes', head, 9000)).toEqual({ label: 'iNES', skip: 16 })
    expect(headerRule('gba', head, 9000)).toBeNull()
    expect(headerRule('nes', head, 16)).toBeNull()
  })
})

describe('zip files', () => {
  it('quick: matches on the zip record without unpacking, and says so', async () => {
    const data = bytesOf(3000, 13)
    await mkdir(join(games, 'gba'), { recursive: true })
    await zipOf([{ name: 'Game.gba', data, compress: true }], join(games, 'gba', 'Game.zip'))
    const result = await check('gba', listOf([{ rom: 'Game.gba', data }]), { mode: 'quick' })
    const row = one(result, 'Game.zip')
    expect(row.status).toBe('matches')
    expect(row.inner?.[0]).toMatchObject({ name: 'Game.gba', status: 'matches' })
    expect(row.inner?.[0]?.how).toMatch(/own CRC and size/)
  })

  it('full: unpacks each file in pieces and matches by hash', async () => {
    const data = bytesOf(300_000, 14)
    await mkdir(join(games, 'gba'), { recursive: true })
    await zipOf([{ name: 'Game.gba', data, compress: true }], join(games, 'gba', 'Game.zip'))
    const result = await check('gba', listOf([{ rom: 'Game.gba', data }]), { mode: 'full' })
    expect(one(result, 'Game.zip').inner?.[0]).toMatchObject({ status: 'matches', how: 'Matches as is.' })
  })

  it('full: catches a zip whose own record lies about its CRC', async () => {
    const data = bytesOf(5000, 15)
    await mkdir(join(games, 'gba'), { recursive: true })
    const path = join(games, 'gba', 'Lying.zip')
    await zipOf([{ name: 'Game.gba', data, compress: true }], path)
    const bytes = await readFile(path)
    const central = bytes.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]))
    bytes.writeUInt32LE(0xdeadbeef, central + 16)
    await writeFile(path, bytes)
    const list = listOf([{ rom: 'Game.gba', data }])
    // Quick trusts the record, so the lie is believed and the file is simply not found under that CRC.
    expect(one(await check('gba', list, { mode: 'quick' }), 'Lying.zip').inner?.[0]?.status).toBe('not-on-list')
    const full = one(await check('gba', list, { mode: 'full' }), 'Lying.zip')
    expect(full.status).toBe('unreadable')
    expect(full.inner?.[0]?.reason).toMatch(/damaged/)
  })

  it('reports a cut-off zip as could not be read, not as not on the list', async () => {
    const data = bytesOf(5000, 16)
    await mkdir(join(games, 'gba'), { recursive: true })
    const path = join(games, 'gba', 'Cut.zip')
    await zipOf([{ name: 'Game.gba', data, compress: true }], path)
    await truncate(path, 40)
    const result = await check('gba', listOf([{ rom: 'Game.gba', data }]), { mode: 'full' })
    expect(one(result, 'Cut.zip')).toMatchObject({ status: 'unreadable' })
    expect(one(result, 'Cut.zip').reason).toMatch(/damaged/)
  })

  it('a zip with a name that is not a zip at all is damaged, not bad game data', async () => {
    await mkdir(join(games, 'gba'), { recursive: true })
    await writeFile(join(games, 'gba', 'Junk.zip'), bytesOf(700, 17))
    const result = await check('gba', listOf([{ rom: 'x.gba', data: bytesOf(3, 18) }]), { mode: 'quick' })
    expect(one(result, 'Junk.zip').status).toBe('unreadable')
  })
})

describe('7z files', () => {
  it('parses the listing from 7-Zip, skipping folders and links', () => {
    const text = `7-Zip 24

Path = x.7z
Type = 7z

----------
Path = folder
Folder = +
Attributes = D....

Path = Game.gba
Size = 2048
CRC = 1A2B3C4D
Attributes = A....
Encrypted = -
`
    expect(parse7zListing(text)).toEqual([{ name: 'Game.gba', size: 2048, crc: '1a2b3c4d', encrypted: false }])
  })

  it('checks a real 7z archive with the bundled 7-Zip helper, when it can be run here', async () => {
    const source = defaultSevenZipPath()
    const helper = join(root, process.platform === 'win32' ? '7za.exe' : '7za')
    try {
      await copyFile(source, helper)
      await chmod(helper, 0o755)
      await run(helper, ['-h'], { timeout: 20_000 })
    } catch {
      return // The helper can't be run on this computer. Nothing to check here.
    }
    const data = bytesOf(20_000, 19)
    await mkdir(join(games, 'gba'), { recursive: true })
    await writeFile(join(root, 'Game.gba'), data)
    await run(helper, ['a', '-bd', '-y', join(games, 'gba', 'Game.7z'), 'Game.gba'], { cwd: root, timeout: 20_000 })
    const list = listOf([{ rom: 'Game.gba', data }])
    const quick = one(await check('gba', list, { mode: 'quick', sevenZipPath: helper }), 'Game.7z')
    expect(quick).toMatchObject({ status: 'matches' })
    const full = one(await check('gba', list, { mode: 'full', sevenZipPath: helper }), 'Game.7z')
    expect(full.inner?.[0]).toMatchObject({ name: 'Game.gba', status: 'matches' })
  }, 60_000)

  it('says the helper is missing, rather than failing', async () => {
    await mkdir(join(games, 'gba'), { recursive: true })
    await writeFile(join(games, 'gba', 'Game.7z'), bytesOf(200, 20))
    const result = await check('gba', listOf([{ rom: 'x.gba', data: bytesOf(3, 21) }]), { sevenZipPath: '/nonexistent/7za' })
    const row = one(result, 'Game.7z')
    expect(row.status).toBe('not-checked')
    expect(row.reason).toMatch(/7-Zip helper/)
  })
})

describe('the card and the run', () => {
  it('changes nothing on the card: same names, sizes, times and contents before and after', async () => {
    const data = bytesOf(2000, 22)
    await putFile('nes', 'Game.nes', data)
    await putFile('nes', 'Other.nes', bytesOf(1500, 23))
    await mkdir(join(games, 'nes', 'images'), { recursive: true })
    await writeFile(join(games, 'nes', 'images', 'art.png'), bytesOf(90, 24))
    const before = await snapshot(games)
    await check('nes', listOf([{ rom: 'Game.nes', data }]), { mode: 'full' })
    expect(await snapshot(games)).toEqual(before)
  })

  it('stops when cancelled and keeps what it had checked', async () => {
    for (let i = 0; i < 5; i++) await putFile('nes', `Game ${i}.nes`, bytesOf(100, 30 + i))
    const controller = new AbortController()
    const result = await checkConsole({
      gamesRoot: games,
      folder: 'nes',
      list: listOf([{ rom: 'nothing.nes', data: bytesOf(3, 99) }]),
      mode: 'full',
      sevenZipPath: '/nonexistent/7za',
      signal: controller.signal,
      progress: () => controller.abort()
    })
    expect(result.stopped).toBe(true)
    expect(result.files.length).toBeLessThan(5)
  })

  it('lists only the consoles that are on the card, by their real folder names', async () => {
    await mkdir(join(games, 'NES'), { recursive: true })
    await mkdir(join(games, 'gba'), { recursive: true })
    await mkdir(join(games, 'not-a-console'), { recursive: true })
    const found = await presentConsoles(games)
    expect(found.map((c) => c.folder).sort()).toEqual(['NES', 'gba'])
  })

  it('keeps a 10,000-game folder quick and gives every game a result', async () => {
    const roms: { rom: string; data: Buffer }[] = []
    await mkdir(join(games, 'nes'), { recursive: true })
    for (let i = 0; i < 10_000; i++) {
      const name = `Game ${String(i).padStart(5, '0')}.nes`
      const data = Buffer.from(`game number ${i}`)
      roms.push({ rom: name, data })
      await writeFile(join(games, 'nes', name), data)
    }
    const result = await check('nes', listOf(roms), { mode: 'full' })
    expect(result.files).toHaveLength(10_000)
    expect(result.counts.matches).toBe(10_000)
  }, 180_000)

  it('finds an entry by any of its hashes and prefers the same name', () => {
    const a = Buffer.from('same bytes')
    const list = parseChecksumListText(`<datafile>
<game name="One"><rom name="One.nes" size="${a.length}" crc="${hashesOf(a).crc}"/></game>
<game name="Two"><rom name="Two.nes" size="${a.length}" crc="${hashesOf(a).crc}"/></game>
</datafile>`)
    const hashes = { ...hashesOf(a) }
    expect(findEntry(list, hashes, 'Two.nes')?.rom).toBe('Two.nes')
    expect(findEntry(list, { ...hashes, size: a.length + 1 }, 'Two.nes')).toBeNull()
  })
})

/** Every file under a folder with its size, time and content hash. */
async function snapshot(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  const walk = async (folder: string) => {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const full = join(folder, entry.name)
      if (entry.isDirectory()) await walk(full)
      else {
        const info = await stat(full)
        const hash = createHash('sha256').update(await readFile(full)).digest('hex')
        out[full.slice(dir.length)] = `${info.size}:${info.mtimeMs}:${hash}`
      }
    }
  }
  await walk(dir)
  return out
}

describe('sumUp', () => {
  const of = (...statuses: Status[]) => sumUp(statuses.map((status, i) => ({ name: `f${i}`, status })))
  it('lets a match win over a readme beside it, but never hides damage', () => {
    expect(of('matches', 'not-on-list')).toBe('matches')
    expect(of('not-on-list', 'other-name')).toBe('other-name')
    expect(of('not-on-list', 'not-checked')).toBe('not-on-list')
    expect(of('matches', 'unreadable')).toBe('unreadable')
    expect(of()).toBe('not-checked')
  })
})
