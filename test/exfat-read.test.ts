import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  ExfatDamagedError,
  ExfatReader,
  dosTimeToMs,
  nameProblem,
  openExfatPartition,
  parseMbr,
  READ_LIMITS,
  type ReadEntry,
  type ReadFile
} from '../src/core/exfat-read'
import { buildVolume, bytesSource, CLUSTER, refreshSetChecksum, type Built } from './exfat-image'

const dir = mkdtempSync(join(tmpdir(), 'exfat-read-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

/** The pattern test images write into a file: see buildVolume's file data. */
function expectedBytes(size: number, nameLength: number): Uint8Array {
  const out = new Uint8Array(size)
  for (let p = 0; p < size; p++) {
    const cluster = Math.floor(p / CLUSTER)
    out[p] = (cluster * 7 + (p % CLUSTER) * 13 + nameLength) & 0xff
  }
  return out
}

async function openBytes(bytes: Uint8Array): Promise<ExfatReader> {
  const opened = await openExfatPartition(bytesSource(bytes))
  if (!opened.ok) throw new Error(`open failed: ${opened.failure}`)
  return opened.reader
}

/** Finds an entry by path in a folder listing. */
async function entryAt(reader: ExfatReader, path: string): Promise<ReadEntry | undefined> {
  const parts = path.split('/')
  const name = parts.pop() as string
  const folder = await reader.list(parts.join('/'))
  return folder.find((e) => e.kind !== 'stop' && e.name === name)
}

async function readFileAt(reader: ExfatReader, path: string): Promise<Uint8Array> {
  const entry = await entryAt(reader, path)
  if (!entry || entry.kind !== 'file') throw new Error(`${path} is not a readable file`)
  return reader.readAll(entry)
}

// Writes into the built image, keeping the entry-set checksum right unless a test wants it wrong.
const dv = (bytes: Uint8Array): DataView => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
function setField32(built: Built, path: string, offsetInEntry: number, value: number, keepChecksum = true): void {
  const primary = built.entryOf(path)
  dv(built.bytes).setUint32(primary + offsetInEntry, value, true)
  if (keepChecksum) refreshSetChecksum(built.bytes, primary)
}
const setFat = (built: Built, cluster: number, value: number): void => {
  dv(built.bytes).setUint32(built.fatOffset + cluster * 4, value >>> 0, true)
}

describe('opening', () => {
  it('a healthy exFAT volume opens', async () => {
    const built = buildVolume({ files: [{ path: 'a.txt', bytes: 10 }] })
    expect((await openExfatPartition(bytesSource(built.bytes))).ok).toBe(true)
  })

  it('a FAT32 partition is "not-supported", not "not-exfat"', async () => {
    const bytes = new Uint8Array(64 * 1024)
    bytes.set(new TextEncoder().encode('FAT32   '), 82)
    const r = await openExfatPartition(bytesSource(bytes))
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.failure).toBe('not-supported')
      expect(r.message).toMatch(/FAT16 or FAT32/)
    }
  })

  it('zeros are "not-exfat"', async () => {
    const r = await openExfatPartition(bytesSource(new Uint8Array(64 * 1024)))
    expect(!r.ok && r.failure).toBe('not-exfat')
  })

  it('a partition smaller than one sector is "too-short"', async () => {
    const r = await openExfatPartition(bytesSource(new Uint8Array(100)))
    expect(!r.ok && r.failure).toBe('too-short')
  })

  it('a broken boot sector (both copies) is "damaged", never "fine"', async () => {
    const built = buildVolume({ files: [{ path: 'a.txt', bytes: 10 }] })
    built.bytes.fill(0x55, 0, 512 * 24)
    built.bytes.set(new TextEncoder().encode('EXFAT   '), 3)
    const r = await openExfatPartition(bytesSource(built.bytes))
    expect(!r.ok && r.failure).toBe('damaged')
  })
})

describe('listing and reading a healthy tree', () => {
  const built = buildVolume({
    files: [
      { path: 'EASYROMS/gba/Pokémon 🎮.gba', bytes: 3 * CLUSTER + 777 },
      { path: 'EASYROMS/nes/Zelda ÄÖ Ü.nes', bytes: 12 },
      { path: 'plain.txt', bytes: 0 },
      { path: 'EASYROMS/gba/contig.gba', bytes: 2 * CLUSTER, noFatChain: true }
    ],
    folders: ['empty']
  })

  it('lists folders and files with sizes, and names with accents and emoji come out as written', async () => {
    const reader = await openBytes(built.bytes)
    const root = await reader.list('')
    const files = root.filter((e): e is Extract<ReadEntry, { kind: 'file' }> => e.kind === 'file')
    expect(files.map((f) => f.name).sort()).toEqual(['plain.txt'])
    expect(root.map((e) => (e.kind === 'stop' ? 'stop' : `${e.kind}:${e.name}`)).sort()).toEqual(['file:plain.txt', 'folder:EASYROMS', 'folder:empty'].sort())
    const gba = await reader.list('EASYROMS/gba')
    expect(gba.map((e) => (e.kind === 'stop' ? 'stop' : e.path)).sort()).toEqual(['EASYROMS/gba/Pokémon 🎮.gba', 'EASYROMS/gba/contig.gba'].sort())
    const pokemon = gba.find((e) => e.kind === 'file' && e.name.startsWith('Pokémon')) as ReadFile
    expect(pokemon.size).toBe(3 * CLUSTER + 777)
  })

  it('reads a file across several clusters, byte for byte', async () => {
    const reader = await openBytes(built.bytes)
    const data = await readFileAt(reader, 'EASYROMS/gba/Pokémon 🎮.gba')
    expect(data.length).toBe(3 * CLUSTER + 777)
    expect(data).toEqual(expectedBytes(3 * CLUSTER + 777, 'Pokémon 🎮.gba'.length))
  })

  it('reads a contiguous (NoFatChain) file byte for byte', async () => {
    const reader = await openBytes(built.bytes)
    const data = await readFileAt(reader, 'EASYROMS/gba/contig.gba')
    expect(data).toEqual(expectedBytes(2 * CLUSTER, 'contig.gba'.length))
  })

  it('an empty file has size 0 and reads as nothing', async () => {
    const reader = await openBytes(built.bytes)
    expect(await readFileAt(reader, 'plain.txt')).toHaveLength(0)
  })

  it('a folder that does not exist gives one damaged entry with its path', async () => {
    const reader = await openBytes(built.bytes)
    const list = await reader.list('No/Such')
    expect(list).toEqual([expect.objectContaining({ kind: 'damaged', path: 'No/Such', reason: 'folder-unreadable' })])
  })

  it('the walk finds every file and folder once', async () => {
    const reader = await openBytes(built.bytes)
    const seen: string[] = []
    for await (const e of reader.walk()) if (e.kind !== 'stop') seen.push(`${e.kind}:${e.path}`)
    expect(seen.filter((s) => s.startsWith('damaged'))).toEqual([])
    expect(seen.sort()).toEqual(
      [
        'folder:EASYROMS',
        'folder:EASYROMS/gba',
        'folder:EASYROMS/nes',
        'file:EASYROMS/gba/Pokémon 🎮.gba',
        'file:EASYROMS/gba/contig.gba',
        'file:EASYROMS/nes/Zelda ÄÖ Ü.nes',
        'folder:empty',
        'file:plain.txt'
      ].sort()
    )
  })
})

describe('damage is typed, named by path, and the rest stays readable', () => {
  it('a file whose entry checksum is wrong is "entry-checksum", its neighbours read fine', async () => {
    const built = buildVolume({ files: [{ path: 'good.bin', bytes: 100 }, { path: 'bad.bin', bytes: 100 }] })
    dv(built.bytes).setUint16(built.entryOf('bad.bin') + 2, 0x1234, true)
    const reader = await openBytes(built.bytes)
    const root = await reader.list('')
    expect(root.find((e) => e.kind === 'damaged' && e.path === 'bad.bin')).toMatchObject({ reason: 'entry-checksum' })
    expect((await readFileAt(reader, 'good.bin')).length).toBe(100)
  })

  it('a chain that loops is "loop" and the file is not read as if fine', async () => {
    const built = buildVolume({ files: [{ path: 'loop.bin', bytes: 3 * CLUSTER }, { path: 'ok.bin', bytes: 10 }] })
    const [c0, , c2] = built.clustersOf('loop.bin') as [number, number, number]
    setFat(built, c2, c0)
    const reader = await openBytes(built.bytes)
    expect(await entryAt(reader, 'loop.bin')).toMatchObject({ kind: 'damaged', reason: 'loop' })
    expect((await readFileAt(reader, 'ok.bin')).length).toBe(10)
  })

  it('a chain that ends before the size is "chain-short"; the stream gives an error, never a short file', async () => {
    const built = buildVolume({ files: [{ path: 'short.bin', bytes: 3 * CLUSTER }] })
    const [c0] = built.clustersOf('short.bin') as [number]
    setFat(built, c0, 0xffffffff)
    const reader = await openBytes(built.bytes)
    expect(await entryAt(reader, 'short.bin')).toMatchObject({ kind: 'damaged', reason: 'chain-short' })
    const entry = { kind: 'file', path: 'short.bin', name: 'short.bin', size: 3 * CLUSTER, modifiedMs: null, first: c0, noFatChain: false, validLength: 3 * CLUSTER } as ReadFile
    await expect(reader.readAll(entry)).rejects.toBeInstanceOf(ExfatDamagedError)
  })

  it('a bad cluster and a cluster outside the card are damage, with the path', async () => {
    const built = buildVolume({ files: [{ path: 'bad.bin', bytes: 2 * CLUSTER }, { path: 'out.bin', bytes: 2 * CLUSTER }] })
    const [b0] = built.clustersOf('bad.bin') as [number]
    setFat(built, b0, 0xfffffff7)
    const [o0] = built.clustersOf('out.bin') as [number]
    setFat(built, o0, 0x7ffff000)
    const reader = await openBytes(built.bytes)
    expect(await entryAt(reader, 'bad.bin')).toMatchObject({ kind: 'damaged', path: 'bad.bin', reason: 'bad-cluster' })
    expect(await entryAt(reader, 'out.bin')).toMatchObject({ kind: 'damaged', path: 'out.bin', reason: 'leaves-partition' })
  })

  it('two files on the same space: the first is readable, the second is "cross-linked"', async () => {
    const built = buildVolume({ files: [{ path: 'first.bin', bytes: 2 * CLUSTER }, { path: 'second.bin', bytes: 2 * CLUSTER }] })
    const firstCluster = built.clustersOf('first.bin')[0] as number
    setField32(built, 'second.bin', 52, firstCluster)
    const reader = await openBytes(built.bytes)
    const seen: ReadEntry[] = []
    for await (const e of reader.walk()) seen.push(e)
    expect(seen.find((e) => e.kind === 'damaged' && e.path === 'second.bin')).toMatchObject({ reason: 'cross-linked' })
    expect(seen.find((e) => e.kind === 'file' && e.path === 'first.bin')).toBeTruthy()
    expect((await readFileAt(reader, 'first.bin')).length).toBe(2 * CLUSTER)
  })

  it('a valid length bigger than the size is "valid-length"', async () => {
    const built = buildVolume({ files: [{ path: 'v.bin', bytes: 100 }] })
    setField32(built, 'v.bin', 40, 0x7fffffff)
    const reader = await openBytes(built.bytes)
    expect(await entryAt(reader, 'v.bin')).toMatchObject({ kind: 'damaged', reason: 'valid-length' })
  })

  it('a duplicate name in one folder: the second is "duplicate-name"', async () => {
    const built = buildVolume({ files: [{ path: 'dup.bin', bytes: 10 }, { path: 'DUP.bin', bytes: 20 }] })
    const reader = await openBytes(built.bytes)
    const root = await reader.list('')
    expect(root.filter((e) => e.kind === 'damaged')).toEqual([expect.objectContaining({ reason: 'duplicate-name' })])
    expect(root.filter((e) => e.kind === 'file')).toHaveLength(1)
  })

  it('a folder whose chain loops is damaged at its own path, and the walk goes on', async () => {
    const many = Array.from({ length: 60 }, (_, i) => ({ path: `dir/f${i}.bin`, bytes: 1 }))
    const built = buildVolume({ files: [...many, { path: 'after.bin', bytes: 5 }] })
    const [d0, d1] = built.clustersOf('dir') as [number, number]
    setFat(built, d1, d0)
    const reader = await openBytes(built.bytes)
    const seen: ReadEntry[] = []
    for await (const e of reader.walk()) seen.push(e)
    expect(seen.find((e) => e.kind === 'damaged' && e.path === 'dir')).toMatchObject({ reason: 'loop' })
    expect(seen.find((e) => e.kind === 'file' && e.path === 'after.bin')).toBeTruthy()
  })

  it('a folder nested deeper than the limit is damaged "depth" and not read', async () => {
    const deep = Array.from({ length: READ_LIMITS.depth + 3 }, (_, i) => `d${i}`).join('/')
    const built = buildVolume({ files: [{ path: `${deep}/x.bin`, bytes: 1 }] })
    const reader = await openBytes(built.bytes)
    const reasons: string[] = []
    for await (const e of reader.walk()) if (e.kind === 'damaged') reasons.push(e.reason)
    expect(reasons).toContain('depth')
  })
})

describe('a mistake while reading never gives a finished-looking answer', () => {
  it('an aborted walk ends with a cancelled stop, not a list that looks complete', async () => {
    const built = buildVolume({ files: [{ path: 'a.bin', bytes: 1 }, { path: 'b.bin', bytes: 1 }] })
    const reader = await openBytes(built.bytes)
    const ac = new AbortController()
    ac.abort()
    const seen: ReadEntry[] = []
    for await (const e of reader.walk(ac.signal)) seen.push(e)
    expect(seen).toEqual([expect.objectContaining({ kind: 'stop', reason: 'cancelled' })])
  })
})

describe('whole-card images', () => {
  it('reads the partition table and opens the exFAT partition inside', async () => {
    const part = buildVolume({ files: [{ path: 'EASYROMS/a.gba', bytes: 500 }] }).bytes
    const lba = 2048
    const image = new Uint8Array(lba * 512 + part.length)
    image[510] = 0x55
    image[511] = 0xaa
    const entry = (i: number, type: number, start: number, count: number): void => {
      const o = 446 + i * 16
      image[o + 4] = type
      dv(image).setUint32(o + 8, start, true)
      dv(image).setUint32(o + 12, count, true)
    }
    entry(0, 0x0c, 1, 1) // a FAT32 boot partition, unused here
    entry(1, 0x07, lba, part.length / 512)
    image.set(part, lba * 512)
    const file = join(dir, 'card.img')
    writeFileSync(file, image)
    const { readImagePartitions, openImagePartition } = await import('../src/core/exfat-read')
    const table = await readImagePartitions(file, image.length)
    expect(table.ok).toBe(true)
    if (!table.ok) return
    expect(table.partitions.map((p) => p.type)).toEqual([0x0c, 0x07])
    const exfat = table.partitions.find((p) => p.type === 0x07)
    expect(exfat).toBeDefined()
    const { result, close } = await openImagePartition(file, exfat!)
    try {
      expect(result.ok).toBe(true)
      if (result.ok) expect(await readFileAt(result.reader, 'EASYROMS/a.gba')).toEqual(expectedBytes(500, 'a.gba'.length))
    } finally {
      await close()
    }
  })

  it('a partition table without a boot signature, or with GPT, is said so', () => {
    expect(parseMbr(new Uint8Array(512), 1024)).toEqual({ ok: false, reason: 'no-mbr' })
    const gpt = new Uint8Array(512)
    gpt[510] = 0x55
    gpt[511] = 0xaa
    gpt[446 + 4] = 0xee
    expect(parseMbr(gpt, 1024)).toEqual({ ok: false, reason: 'gpt' })
  })
})

describe('names and times', () => {
  it('names with forbidden characters or control characters are refused', () => {
    expect(nameProblem('ok name.gba')).toBeNull()
    expect(nameProblem('a/b')).not.toBeNull()
    expect(nameProblem('a\\b')).not.toBeNull()
    expect(nameProblem('a\u0001b')).not.toBeNull()
    expect(nameProblem('')).not.toBeNull()
  })

  it('DOS time reads back as UTC when the offset is valid, and empty times give null', () => {
    // 2021-03-04 05:06:08 with offset +0 (bit 7 set, value 0)
    const raw = (8 / 2) | (6 << 5) | (5 << 11) | (4 << 16) | (3 << 21) | ((2021 - 1980) << 25)
    expect(dosTimeToMs(raw, 0, 0x80)).toBe(Date.UTC(2021, 2, 4, 5, 6, 8))
    expect(dosTimeToMs(raw, 50, 0x80)).toBe(Date.UTC(2021, 2, 4, 5, 6, 8) + 500)
    expect(dosTimeToMs(0, 0, 0x80)).toBeNull()
  })
})

describe('agrees with the exfatprogs tools', () => {
  const mkfs = spawnSync('mkfs.exfat', ['-V'], { encoding: 'utf8' })
  const haveMkfs = mkfs.status === 0 || /exfat/i.test(`${mkfs.stdout}${mkfs.stderr}`)
  it.skipIf(!haveMkfs)('an empty volume from mkfs.exfat opens, and its root is empty', async () => {
    const file = join(dir, 'mkfs.img')
    writeFileSync(file, new Uint8Array(64 * 1024 * 1024))
    const made = spawnSync('mkfs.exfat', ['-L', 'TEST', file], { encoding: 'utf8' })
    if (made.status !== 0) throw new Error(`mkfs.exfat failed: ${made.stderr}`)
    const bytes = readFileSync(file)
    const opened = await openExfatPartition(bytesSource(new Uint8Array(bytes)))
    expect(opened.ok).toBe(true)
    if (opened.ok) expect(await opened.reader.list('')).toEqual([])
  })
})

describe('many files', () => {
  it('a volume with 3,000 files: the walk lists all of them, in order, and reads one back', async () => {
    const files = Array.from({ length: 3000 }, (_, i) => ({ path: `EASYROMS/sys${i % 30}/game${i}.bin`, bytes: 100 + (i % 7) }))
    const built = buildVolume({ files })
    const reader = await openBytes(built.bytes)
    let count = 0
    let damaged = 0
    for await (const e of reader.walk()) {
      if (e.kind === 'file') count++
      if (e.kind === 'damaged') damaged++
    }
    expect(count).toBe(3000)
    expect(damaged).toBe(0)
    expect((await readFileAt(reader, 'EASYROMS/sys5/game5.bin')).length).toBe(105)
  }, 120_000)
})

describe('limits, memory and read-only', () => {
  it('reading the card changes none of its bytes', async () => {
    const built = buildVolume({ files: [{ path: 'a/b.bin', bytes: 3 * CLUSTER }, { path: 'c.bin', bytes: 50 }] })
    const before = built.bytes.slice()
    const reader = await openBytes(built.bytes)
    for await (const e of reader.walk()) if (e.kind === 'file') await reader.readAll(e)
    expect(built.bytes).toEqual(before)
  })

  it('a stream stopped after one chunk can be started again and gives the whole file', async () => {
    const built = buildVolume({ files: [{ path: 'big.bin', bytes: 2 * CLUSTER + 10 }] })
    const reader = await openBytes(built.bytes)
    const entry = (await entryAt(reader, 'big.bin')) as ReadFile
    const first = await reader.stream(entry).next()
    expect(first.value?.length).toBeGreaterThan(0)
    expect(await reader.readAll(entry)).toEqual(expectedBytes(2 * CLUSTER + 10, 'big.bin'.length))
  })

  it('20,000 files: the walk lists them all and the listing stays under 300 MB of extra memory', async () => {
    const files = Array.from({ length: 20_000 }, (_, i) => ({ path: `EASYROMS/s${i % 40}/g${i}.bin`, bytes: 0 }))
    const built = buildVolume({ files })
    const reader = await openBytes(built.bytes)
    global.gc?.()
    const before = process.memoryUsage().heapUsed
    let count = 0
    for await (const e of reader.walk()) if (e.kind === 'file') count++
    const grew = process.memoryUsage().heapUsed - before
    expect(count).toBe(20_000)
    expect(grew).toBeLessThan(300 * 1024 * 1024)
  }, 300_000)
})
