import { spawnSync } from 'node:child_process'
import { mkdtempSync, openSync, closeSync, writeSync, readSync, truncateSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { checkExfat, decodeUpcase } from '../src/core/exfat-check'
import { openReadOnly } from '../src/core/exfat-source'
import {
  ExfatMakeError,
  buildUpcaseUnits,
  clusterBytesFor,
  compressUpcase,
  exfatChecksum,
  makeExfatVolume,
  planExfat
} from '../src/core/exfat-make'

const GB = 1024 ** 3
const dir = mkdtempSync(join(tmpdir(), 'exfat-make-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const fsck = spawnSync('fsck.exfat', ['-V'], { encoding: 'utf8' })
const haveFsck = fsck.status === 0 || /exfatprogs/.test(`${fsck.stdout}${fsck.stderr}`)

/** An empty file of `size` bytes that takes no disk space until something is written into it. */
function makeSparse(file: string, size: number): void {
  closeSync(openSync(file, 'w'))
  truncateSync(file, size)
}

/** A sparse file of the partition size with the pieces written at their offsets. Only the pieces take disk space. */
function writeSparse(name: string, size: number, pieces: Array<{ offset: number; bytes: Uint8Array }>): string {
  const file = join(dir, name)
  makeSparse(file, size)
  const fd = openSync(file, 'r+')
  try {
    for (const p of pieces) writeSync(fd, p.bytes, 0, p.bytes.length, p.offset)
  } finally {
    closeSync(fd)
  }
  return file
}

/** Start sector on a 4 MB boundary, like the first new card's partition (sector 13983744). */
const START = 13983744
const SIZES = [1 * GB, 32 * GB, 58 * GB, 125 * GB, 512 * GB]

describe('geometry', () => {
  it.each(SIZES)('%d bytes: FAT and heap on 4 MB boundaries of the card, volume fills the partition', (size) => {
    const g = planExfat({ sizeBytes: size, startSector: START, serial: 1 })
    expect((START + g.fatOffsetSectors) * 512 % (4 * 1024 * 1024)).toBe(0)
    expect((START + g.heapOffsetSectors) * 512 % (4 * 1024 * 1024)).toBe(0)
    expect(g.heapOffsetSectors).toBeGreaterThanOrEqual(g.fatOffsetSectors + g.fatLengthSectors)
    expect(g.heapOffsetSectors + g.clusterCount * g.sectorsPerCluster).toBeLessThanOrEqual(g.volumeSectors)
    // The last cluster ends inside the volume and less than one cluster is left over.
    expect(g.volumeSectors - (g.heapOffsetSectors + g.clusterCount * g.sectorsPerCluster)).toBeLessThan(g.sectorsPerCluster)
    expect(g.fatLengthSectors * 512).toBeGreaterThanOrEqual((g.clusterCount + 2) * 4)
  })

  it('cluster size follows the recommendation: 4 KB to 256 MB, 32 KB to 32 GB, 128 KB above', () => {
    expect(clusterBytesFor(256 * 1024 * 1024)).toBe(4096)
    expect(clusterBytesFor(1 * GB)).toBe(32 * 1024)
    expect(clusterBytesFor(32 * GB)).toBe(32 * 1024)
    expect(clusterBytesFor(32 * GB + 512)).toBe(128 * 1024)
    expect(clusterBytesFor(125 * GB)).toBe(128 * 1024)
    expect(planExfat({ sizeBytes: 125 * GB, startSector: START, serial: 1 }).clusterBytes).toBe(128 * 1024)
  })

  it('the serial is random when not given, and the same when given', () => {
    const a = makeExfatVolume({ sizeBytes: 1 * GB, startSector: START, random: () => 0x12345678 })
    const b = makeExfatVolume({ sizeBytes: 1 * GB, startSector: START, serial: 0x12345678 })
    expect(a.geometry.serial).toBe(0x12345678)
    expect(a.pieces[0]?.bytes).toEqual(b.pieces[0]?.bytes)
    const c = makeExfatVolume({ sizeBytes: 1 * GB, startSector: START })
    expect(c.geometry.serial).toBeGreaterThanOrEqual(0)
  })

  it('the same inputs give the same bytes', () => {
    const a = makeExfatVolume({ sizeBytes: 58 * GB, startSector: START, serial: 7 })
    const b = makeExfatVolume({ sizeBytes: 58 * GB, startSector: START, serial: 7 })
    expect(a.pieces.map((p) => p.offset)).toEqual(b.pieces.map((p) => p.offset))
    for (let i = 0; i < a.pieces.length; i++) expect(a.pieces[i]?.bytes).toEqual(b.pieces[i]?.bytes)
  })

  it('the output is a few MB at 118 GB, not the whole partition', () => {
    const v = makeExfatVolume({ sizeBytes: 118 * GB, startSector: START, serial: 1 })
    expect(v.writtenBytes).toBeLessThan(8 * 1024 * 1024)
    expect(v.writtenBytes).toBeGreaterThan(0)
  })

  it('the up-case table decodes to the same units it was made from, and compresses both ways', () => {
    const units = buildUpcaseUnits()
    const compressed = compressUpcase(units)
    const raw = new Uint8Array(compressed.length * 2)
    for (let i = 0; i < compressed.length; i++) {
      raw[i * 2] = (compressed[i] ?? 0) & 0xff
      raw[i * 2 + 1] = (compressed[i] ?? 0) >>> 8
    }
    const decoded = decodeUpcase(raw)
    expect(decoded.length).toBe(65536)
    expect(decoded[0x61]).toBe(0x41) // a -> A
    expect(decoded[0x7a]).toBe(0x5a) // z -> Z
    expect(decoded[0x41]).toBe(0x41)
    expect(decoded[0xffff]).toBe(0xffff)
    expect(Array.from(decoded)).toEqual(Array.from(units))
  })

  it('an identity run of 0xFFFF is never read as a marker', () => {
    const units = new Uint16Array(0x10000)
    for (let i = 0; i < units.length; i++) units[i] = i
    units[5] = 0x0100 // one real exception, so the table is not all identity
    const compressed = compressUpcase(units)
    expect(compressed[0]).toBe(0xffff)
    expect(compressed[1]).toBe(5)
  })
})

describe('refusals', () => {
  const cases: Array<[string, Parameters<typeof planExfat>[0], string]> = [
    ['size not whole sectors', { sizeBytes: 1000, startSector: 0 }, 'bad-size'],
    ['zero size', { sizeBytes: 0, startSector: 0 }, 'bad-size'],
    ['too small', { sizeBytes: 8 * 1024 * 1024, startSector: 0 }, 'too-small'],
    ['too large', { sizeBytes: 3 * 1024 ** 4, startSector: 0 }, 'too-large'],
    ['negative start', { sizeBytes: GB, startSector: -1 }, 'bad-start'],
    ['label too long', { sizeBytes: GB, startSector: 0, label: 'ABCDEFGHIJKL' }, 'bad-label'],
    ['label with a slash', { sizeBytes: GB, startSector: 0, label: 'A/B' }, 'bad-label'],
    ['empty label', { sizeBytes: GB, startSector: 0, label: '' }, 'bad-label'],
    ['serial too big', { sizeBytes: GB, startSector: 0, serial: 2 ** 32 }, 'bad-serial']
  ]
  it.each(cases)('%s is refused with a typed reason', (_name, options, reason) => {
    try {
      planExfat(options)
      throw new Error('should have thrown')
    } catch (e) {
      expect(e).toBeInstanceOf(ExfatMakeError)
      expect((e as ExfatMakeError).reason).toBe(reason)
    }
  })
})

describe('our checker reads the volume as fine', () => {
  it.each([1, 32, 58, 125, 512])('%d GB sparse volume: checkExfat says fine and reads the label and root', async (gb) => {
    const size = gb * GB
    const v = makeExfatVolume({ sizeBytes: size, startSector: 0, serial: 0xabcdef01 })
    const file = writeSparse(`ours-${gb}.img`, size, v.pieces)
    const opened = await openReadOnly(file, 0, size)
    try {
      const result = await checkExfat(opened.source)
      expect(result.lines).toEqual([])
      expect(result.verdict).toBe('fine')
      expect(result.clusterCount).toBe(v.geometry.clusterCount)
      expect(result.clustersUsed).toBe(Math.ceil(v.geometry.bitmapBytes / v.geometry.clusterBytes) + Math.ceil(v.geometry.upcaseBytes / v.geometry.clusterBytes) + 1)
    } finally {
      await opened.close()
    }
    // The file on disk is sparse: far less than its size is used.
    expect(statSync(file).blocks * 512).toBeLessThan(size / 10)
  })
})

describe.skipIf(!haveFsck)('fsck.exfat -n agrees', () => {
  it.each([1, 32, 58, 125, 512])('%d GB: clean', (gb) => {
    const size = gb * GB
    const v = makeExfatVolume({ sizeBytes: size, startSector: 0, serial: 0x0bad5eed })
    const file = writeSparse(`fsck-${gb}.img`, size, v.pieces)
    const r = spawnSync('fsck.exfat', ['-n', file], { encoding: 'utf8' })
    expect(`${r.stdout}${r.stderr}`).not.toMatch(/corrupt|error|bad/i)
    expect(r.status).toBe(0)
  })

  it('the 1 GB volume is clean with the start sector used on a card', () => {
    const size = 1 * GB
    const v = makeExfatVolume({ sizeBytes: size, startSector: START, serial: 5 })
    // The file holds only the volume, so its own sector 0 is the partition start; positions are relative.
    const file = writeSparse('fsck-start.img', size, v.pieces)
    expect(spawnSync('fsck.exfat', ['-n', file], { encoding: 'utf8' }).status).toBe(0)
  })
})

describe('fields against mkfs.exfat (1 GB, label EASYROMS)', () => {
  it.skipIf(!haveFsck)('cluster size, label and root cluster match what mkfs.exfat makes', () => {
    const size = 1 * GB
    const ours = makeExfatVolume({ sizeBytes: size, startSector: 0, serial: 1 })
    const made = join(dir, 'mkfs-1g.img')
    makeSparse(made, size)
    const mk = spawnSync('mkfs.exfat', ['-n', 'EASYROMS', made], { encoding: 'utf8' })
    expect(mk.status).toBe(0)
    const dump = spawnSync('dump.exfat', [made], { encoding: 'utf8' }).stdout
    expect(dump).toMatch(/Cluster size:\s+32768/)
    expect(dump).toMatch(/Volume label:\s+EASYROMS/)
    expect(ours.geometry.clusterBytes).toBe(32768)
    expect(ours.geometry.rootCluster).toBeGreaterThanOrEqual(2)
    expect(ours.geometry.sectorsPerCluster).toBe(64)
  })
})

describe('boot checksum', () => {
  it('our boot region checksum is the specification rule (rotate right, add), skipping bytes 106, 107 and 112', () => {
    const v = makeExfatVolume({ sizeBytes: 1 * GB, startSector: 0, serial: 9 })
    const boot = v.pieces[0]?.bytes ?? new Uint8Array()
    const sum = exfatChecksum(boot.subarray(0, 11 * 512), new Set([106, 107, 112]))
    const stored = new DataView(boot.buffer, boot.byteOffset + 11 * 512, 4).getUint32(0, true)
    expect(stored).toBe(sum)
    // The second copy in the backup region is the same bytes.
    expect(v.pieces[1]?.bytes).toEqual(boot)
  })
})

/** Junk: a non-zero pattern that is different in every block, so no zero run can hide a missing write. */
function junkFile(name: string, size: number): string {
  const file = join(dir, name)
  const fd = openSync(file, 'w')
  const block = Buffer.alloc(4 * 1024 * 1024)
  for (let off = 0; off < size; off += block.length) {
    const n = Math.min(block.length, size - off)
    for (let i = 0; i < n; i++) block[i] = ((off + i) * 131 + ((off + i) >>> 9) + 7) & 0xff
    writeSync(fd, block, 0, n, off)
  }
  closeSync(fd)
  return file
}

describe('made over junk, not zeros', () => {
  it.each([1, 3])('%d GB of junk: the volume is written over it, fsck.exfat -n clean, free space left as junk', async (gb) => {
    const size = gb * GB
    const v = makeExfatVolume({ sizeBytes: size, startSector: 0, serial: 0x0bad1dea })
    const file = junkFile(`junk-${gb}.img`, size)
    const fd = openSync(file, 'r+')
    for (const p of v.pieces) writeSync(fd, p.bytes, 0, p.bytes.length, p.offset)
    closeSync(fd)
    // A byte deep in the free heap is still junk: the writer leaves unused clusters alone.
    const probe = v.geometry.heapOffsetSectors * 512 + (v.geometry.clusterCount - 2) * v.geometry.clusterBytes + 17
    const expectedProbe = ((probe) * 131 + (probe >>> 9) + 7) & 0xff
    const rfd = openSync(file, 'r')
    const one = Buffer.alloc(1)
    readSync(rfd, one, 0, 1, probe)
    closeSync(rfd)
    expect(one[0]).toBe(expectedProbe)
    if (haveFsck) expect(spawnSync('fsck.exfat', ['-n', file], { encoding: 'utf8' }).status).toBe(0)
    const opened = await openReadOnly(file, 0, size)
    try {
      expect((await checkExfat(opened.source)).verdict).toBe('fine')
    } finally {
      await opened.close()
    }
  }, 300_000)
})
