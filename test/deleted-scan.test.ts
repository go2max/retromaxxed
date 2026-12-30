import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { copyDeleted, destinationProblem, scanPartition } from '../src/core/deleted-scan'
import { entrySetChecksum } from '../src/core/deleted-exfat'
import type { DeletedFile, PartitionScan } from '../src/core/deleted-types'
import { buildVolume, bytesSource, CLUSTER, type Built } from './exfat-image'
import { makeFat32, type Fat32File } from './fat32-image'

const dir = mkdtempSync(join(tmpdir(), 'deleted-scan-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')
const hasTool = (name: string): boolean => spawnSync('sh', ['-c', `command -v ${name}`]).status === 0

/** The bytes a file holds in an exFAT image built by the test builder, read from its clusters. */
function contentOf(built: Built, path: string, size: number): Uint8Array {
  const out = new Uint8Array(size)
  let at = 0
  for (const c of built.clustersOf(path)) {
    if (at >= size) break
    const n = Math.min(CLUSTER, size - at)
    const start = built.offsetOfCluster(c)
    out.set(built.bytes.subarray(start, start + n), at)
    at += n
  }
  return out
}

/** Marks an exFAT file deleted: its entry types lose the "in use" bit, its bitmap bits clear, its FAT chain may too. */
function deleteExfat(built: Built, path: string, options: { keepBitmap?: boolean; clearChain?: boolean } = {}): void {
  const p = built.entryOf(path)
  const count = (built.bytes[p + 1] ?? 0) + 1
  built.bytes[p] = 0x05
  built.bytes[p + 32] = 0x40
  for (let k = 2; k < count; k++) built.bytes[p + k * 32] = 0x41
  const dv = new DataView(built.bytes.buffer, built.bytes.byteOffset, built.bytes.byteLength)
  for (const c of built.clustersOf(path)) {
    if (!options.keepBitmap) {
      const at = built.bitmapOffset + ((c - 2) >> 3)
      built.bytes[at] = (built.bytes[at] ?? 0) & ~(1 << ((c - 2) & 7))
    }
    if (options.clearChain) dv.setUint32(built.fatOffset + c * 4, 0, true)
  }
}

/** Sets a cluster as in use in the allocation bitmap, as a file written over it would. */
function claimCluster(built: Built, cluster: number): void {
  const at = built.bitmapOffset + ((cluster - 2) >> 3)
  built.bytes[at] = (built.bytes[at] ?? 0) | (1 << ((cluster - 2) & 7))
}

const pattern = (size: number, seed: number): Uint8Array => Uint8Array.from({ length: size }, (_, i) => (i * 31 + seed * 17 + (i >> 9)) & 0xff)

/** Scans a whole image as one partition and returns the scan. */
async function scanBytes(bytes: Uint8Array): Promise<PartitionScan> {
  return scanPartition(bytesSource(bytes), 1)
}

function findByName(scan: PartitionScan, name: string): DeletedFile {
  const hit = scan.found.find((f) => f.name === name)
  if (!hit) throw new Error(`no deleted file named ${name}: ${scan.found.map((f) => f.name).join(', ')}`)
  return hit
}

async function copyTo(bytes: Uint8Array, file: DeletedFile, name: string) {
  const destination = join(dir, name)
  return { result: await copyDeleted(bytesSource(bytes), file, destination), destination }
}

describe('exFAT: deleted files', () => {
  it('a deleted save whose chain is still listed is likely complete, and copies back byte for byte', async () => {
    const built = buildVolume({ files: [{ path: 'saves/game.srm', bytes: 9000 }, { path: 'keep.txt', bytes: 10 }] })
    const want = contentOf(built, 'saves/game.srm', 9000)
    deleteExfat(built, 'saves/game.srm')
    const scan = await scanBytes(built.bytes)
    expect(scan.status).toBe('scanned')
    const file = findByName(scan, 'game.srm')
    expect(file.rating).toBe('likely-complete')
    expect(file.nameWhole).toBe(true)
    expect(file.folder).toBe('saves')
    expect(file.size).toBe(9000)
    expect(file.savable).toBe(true)
    const { result, destination } = await copyTo(built.bytes, file, 'game.srm')
    expect(result.ok).toBe(true)
    expect(sha(new Uint8Array(readFileSync(destination)))).toBe(sha(want))
  })

  it('a deleted save stored as one run (no FAT chain) is likely complete and copies back byte for byte', async () => {
    const built = buildVolume({ files: [{ path: 'run.bin', bytes: 3 * CLUSTER - 100, noFatChain: true }] })
    const want = contentOf(built, 'run.bin', 3 * CLUSTER - 100)
    deleteExfat(built, 'run.bin')
    const file = findByName(await scanBytes(built.bytes), 'run.bin')
    expect(file.rating).toBe('likely-complete')
    const { result, destination } = await copyTo(built.bytes, file, 'run.bin')
    expect(result.ok).toBe(true)
    expect(sha(new Uint8Array(readFileSync(destination)))).toBe(sha(want))
  })

  it('a save written over after deletion is rated damaged, never likely complete', async () => {
    const built = buildVolume({ files: [{ path: 'game.srm', bytes: 2 * CLUSTER }] })
    deleteExfat(built, 'game.srm', { keepBitmap: true })
    claimCluster(built, built.clustersOf('game.srm')[1] as number)
    const file = findByName(await scanBytes(built.bytes), 'game.srm')
    expect(file.rating).toBe('damaged')
    expect(file.reason).toMatch(/in use again/)
  })

  it('a save whose chain was cleared and whose space is free is perhaps complete, and can be copied', async () => {
    const built = buildVolume({ files: [{ path: 'game.srm', bytes: 5000 }] })
    const want = contentOf(built, 'game.srm', 5000)
    deleteExfat(built, 'game.srm', { clearChain: true })
    const file = findByName(await scanBytes(built.bytes), 'game.srm')
    expect(file.rating).toBe('perhaps-complete')
    expect(file.reason).toMatch(/only if it was stored in one piece/)
    expect(file.savable).toBe(true)
    const { result, destination } = await copyTo(built.bytes, file, 'cleared.srm')
    expect(result.ok).toBe(true)
    expect(sha(new Uint8Array(readFileSync(destination)))).toBe(sha(want))
  })

  it('a save of one cluster whose chain was cleared and whose cluster is free is likely complete', async () => {
    const built = buildVolume({ files: [{ path: 'tiny.srm', bytes: 300 }] })
    deleteExfat(built, 'tiny.srm', { clearChain: true })
    expect(findByName(await scanBytes(built.bytes), 'tiny.srm').rating).toBe('likely-complete')
  })

  it('a save whose chain was cleared and whose space is partly in use is damaged', async () => {
    const built = buildVolume({ files: [{ path: 'game.srm', bytes: 2 * CLUSTER }] })
    deleteExfat(built, 'game.srm', { clearChain: true, keepBitmap: true })
    claimCluster(built, built.clustersOf('game.srm')[1] as number)
    const file = findByName(await scanBytes(built.bytes), 'game.srm')
    expect(file.rating).toBe('damaged')
    expect(file.savable).toBe(true)
  })

  it('a deleted entry whose checksum no longer matches is unknown, not fine', async () => {
    const built = buildVolume({ files: [{ path: 'game.srm', bytes: 5000 }] })
    deleteExfat(built, 'game.srm')
    // Flip bits in the stored checksum, so it no longer matches the entries.
    const p = built.entryOf('game.srm')
    built.bytes[p + 2] = ((built.bytes[p + 2] ?? 0) ^ 0x5a) & 0xff
    const file = findByName(await scanBytes(built.bytes), 'game.srm')
    expect(file.rating).toBe('unknown')
    expect(file.savable).toBe(false)
  })

  it('a bitmap whose chain loops makes every deleted file unknown, with a note', async () => {
    const built = buildVolume({ files: [{ path: 'game.srm', bytes: 5000 }] })
    deleteExfat(built, 'game.srm', { keepBitmap: true })
    // The builder writes the allocation bitmap first, so it is cluster 2. Point its FAT entry at itself.
    expect(built.offsetOfCluster(2)).toBe(built.bitmapOffset)
    new DataView(built.bytes.buffer).setUint32(built.fatOffset + 2 * 4, 2, true)
    const scan = await scanBytes(built.bytes)
    const file = findByName(scan, 'game.srm')
    expect(file.rating).toBe('unknown')
    expect(scan.notes.join(' ')).toMatch(/list of used space could not be read/)
  })

  it('a chain that loops ends in a plain result, not a hang', async () => {
    const built = buildVolume({ files: [{ path: 'game.srm', bytes: 3 * CLUSTER }] })
    const clusters = built.clustersOf('game.srm')
    deleteExfat(built, 'game.srm', { keepBitmap: true })
    const last = clusters[clusters.length - 1] as number
    new DataView(built.bytes.buffer).setUint32(built.fatOffset + last * 4, clusters[0] as number, true)
    const file = findByName(await scanBytes(built.bytes), 'game.srm')
    expect(file.rating).not.toBe('likely-complete')
    expect(file.savable).toBe(false)
  })

  it('a size bigger than the card is unknown and is not offered for copying', async () => {
    const built = buildVolume({ files: [{ path: 'game.srm', bytes: 5000 }] })
    deleteExfat(built, 'game.srm')
    const p = built.entryOf('game.srm')
    const dv = new DataView(built.bytes.buffer)
    dv.setUint32(p + 32 + 24, 0x7fffffff, true)
    dv.setUint32(p + 32 + 28, 0, true)
    refreshChecksum(built, p)
    const file = findByName(await scanBytes(built.bytes), 'game.srm')
    expect(file.savable).toBe(false)
  })

  it('a folder that holds a deleted file shows its folder name', async () => {
    const built = buildVolume({ folders: ['saves/psp'], files: [{ path: 'saves/psp/ULUS.sav', bytes: 300 }, { path: 'saves/live.sav', bytes: 300 }] })
    deleteExfat(built, 'saves/psp/ULUS.sav')
    const scan = await scanBytes(built.bytes)
    const file = findByName(scan, 'ULUS.sav')
    expect(file.folder).toBe('saves/psp')
    expect(scan.found.length).toBe(1)
  })

  it('nothing deleted gives a plain message and no files', async () => {
    const built = buildVolume({ files: [{ path: 'game.srm', bytes: 300 }] })
    const scan = await scanBytes(built.bytes)
    expect(scan.found).toEqual([])
    expect(scan.message).toMatch(/No deleted files were found/)
  })

  it('a deleted entry of no size is counted, not listed', async () => {
    const built = buildVolume({ files: [{ path: 'empty.srm', bytes: 0 }, { path: 'game.srm', bytes: 300 }] })
    deleteExfat(built, 'empty.srm')
    const scan = await scanBytes(built.bytes)
    expect(scan.found).toEqual([])
    expect(scan.emptyDeleted).toBe(1)
  })

  it('a copy is identical before and after scanning and copying', async () => {
    const built = buildVolume({ files: [{ path: 'game.srm', bytes: 9000 }] })
    deleteExfat(built, 'game.srm')
    const before = sha(built.bytes)
    const scan = await scanBytes(built.bytes)
    await copyTo(built.bytes, findByName(scan, 'game.srm'), 'same.srm')
    expect(sha(built.bytes)).toBe(before)
  })

  it('a copy never replaces a file that already exists', async () => {
    const built = buildVolume({ files: [{ path: 'game.srm', bytes: 300 }] })
    deleteExfat(built, 'game.srm')
    const file = findByName(await scanBytes(built.bytes), 'game.srm')
    const destination = join(dir, 'taken.srm')
    writeFileSync(destination, 'mine')
    const result = await copyDeleted(bytesSource(built.bytes), file, destination)
    expect(result.ok).toBe(false)
    expect(readFileSync(destination, 'utf8')).toBe('mine')
  })

  it.skipIf(!hasTool('mkfs.exfat'))('a real exFAT volume from mkfs.exfat has nothing deleted', async () => {
    const image = join(dir, 'real.exfat')
    writeFileSync(image, '')
    truncateSync(image, 64 * 1024 * 1024)
    expect(spawnSync('mkfs.exfat', ['-n', 'TESTCARD', image]).status).toBe(0)
    const bytes = new Uint8Array(readFileSync(image))
    const scan = await scanBytes(bytes)
    expect(scan.status).toBe('scanned')
    expect(scan.found).toEqual([])
  })
  it('a card with 10,000 deleted files lists all of them, in one scan', async () => {
    const count = 10_000
    const files = Array.from({ length: count }, (_, i) => ({ path: `saves/f${String(i).padStart(5, '0')}.srm`, bytes: 1 }))
    const built = buildVolume({ files })
    for (const f of files) deleteExfat(built, f.path)
    const started = Date.now()
    const scan = await scanBytes(built.bytes)
    expect(scan.status).toBe('scanned')
    expect(scan.found.length).toBe(count)
    expect(Date.now() - started).toBeLessThan(60_000)
  }, 120_000)
})

/** Recomputes a deleted entry set's checksum after a test changed one of its fields, with the in-use types restored. */
function refreshChecksum(built: Built, primary: number): void {
  const count = (built.bytes[primary + 1] ?? 0) + 1
  const set = new Uint8Array(built.bytes.subarray(primary, primary + count * 32))
  set[0] = 0x85
  set[32] = 0xc0
  for (let k = 2; k < count; k++) set[k * 32] = 0xc1
  new DataView(built.bytes.buffer, built.bytes.byteOffset, built.bytes.byteLength).setUint16(primary + 2, entrySetChecksum(set), true)
}

describe('FAT32: deleted files', () => {
  it('a deleted long-name file whose chain is kept is likely complete, and copies back byte for byte', async () => {
    const img = makeFat32()
    const data = pattern(1300, 1)
    const file = img.addFile(2, 'Mario Kart Save.srm', data)
    img.markDeleted(file, false)
    const scan = await scanBytes(img.bytes)
    const found = findByName(scan, 'Mario Kart Save.srm')
    expect(found.nameWhole).toBe(true)
    expect(found.rating).toBe('likely-complete')
    expect(found.size).toBe(1300)
    expect(found.modifiedMs).toBe(new Date(2026, 11, 20, 18, 33, 0).getTime())
    const { result, destination } = await copyTo(img.bytes, found, 'mario.srm')
    expect(result.ok).toBe(true)
    expect(sha(new Uint8Array(readFileSync(destination)))).toBe(sha(data))
  })

  it('a deleted file whose chain was cleared and whose space is free is perhaps complete, and can be copied', async () => {
    const img = makeFat32()
    const data = pattern(700, 2)
    const file = img.addFile(2, 'Save One.sav', data)
    img.markDeleted(file, true)
    const found = findByName(await scanBytes(img.bytes), 'Save One.sav')
    expect(found.rating).toBe('perhaps-complete')
    expect(found.savable).toBe(true)
    expect(found.nameWhole).toBe(true)
    const { result, destination } = await copyTo(img.bytes, found, 'one.sav')
    expect(result.ok).toBe(true)
    expect(sha(new Uint8Array(readFileSync(destination)))).toBe(sha(data))
  })

  it('a deleted file of one cluster whose chain was cleared and whose cluster is free is likely complete', async () => {
    const img = makeFat32()
    const file = img.addFile(2, 'Small.sav', pattern(300, 2))
    img.markDeleted(file, true)
    expect(findByName(await scanBytes(img.bytes), 'Small.sav').rating).toBe('likely-complete')
  })

  it('a file stored in two pieces, whose chain was cleared, is never likely complete', async () => {
    const img = makeFat32()
    // Three clusters of data, stored as 5-6 and then 9. Cluster 7 is free, so the run 5-6-7 looks free.
    const file = img.addFile(2, 'Pieces.sav', pattern(3 * 512, 11), { clusters: [5, 6, 9] })
    img.markDeleted(file, true)
    const found = findByName(await scanBytes(img.bytes), 'Pieces.sav')
    expect(found.rating).toBe('perhaps-complete')
    expect(found.rating).not.toBe('likely-complete')
  })

  it('a cleared chain whose run has one cluster in use is damaged', async () => {
    const img = makeFat32()
    const file = img.addFile(2, 'Hit.sav', pattern(3 * 512, 12))
    img.markDeleted(file, true)
    img.addFile(2, 'new.bin', pattern(512, 9), { clusters: [file.clusters[1] as number] })
    const found = findByName(await scanBytes(img.bytes), 'Hit.sav')
    expect(found.rating).toBe('damaged')
  })

  it('a deleted short name with no long name shows a question mark for the lost first letter', async () => {
    const img = makeFat32()
    const file = img.addFile(2, 'SAVE0001.SAV', pattern(700, 8), { shortOnly: true })
    img.markDeleted(file, false)
    const found = (await scanBytes(img.bytes)).found[0] as DeletedFile
    expect(found.name).toBe('?AVE0001.SAV')
    expect(found.nameWhole).toBe(false)
    expect(found.rating).toBe('likely-complete')
  })

  it('a live file written over the second cluster of a deleted file rates it damaged', async () => {
    const img = makeFat32()
    const data = pattern(3 * 512, 3)
    const file = img.addFile(2, 'game.srm', data)
    img.markDeleted(file, false)
    img.addFile(2, 'new.bin', pattern(512, 9), { clusters: [file.clusters[1] as number] })
    const found = findByName(await scanBytes(img.bytes), 'game.srm')
    expect(found.rating).toBe('damaged')
    expect(found.reason).toMatch(/in use again/)
  })

  it('a deleted file in a sub folder shows the folder', async () => {
    const img = makeFat32()
    const saves = img.addDir(2, 'SAVES')
    const file = img.addFile(saves.first, 'Quiet Game.sav', pattern(400, 4))
    img.markDeleted(file, false)
    const found = findByName(await scanBytes(img.bytes), 'Quiet Game.sav')
    expect(found.folder).toBe('SAVES')
  })

  it('a folder whose chain is broken is reported, and what is in it is not listed', async () => {
    const img = makeFat32()
    const saves: Fat32File = img.addDir(2, 'SAVES')
    const inside = img.addFile(saves.first, 'Hidden.sav', pattern(400, 5))
    img.markDeleted(inside, false)
    img.setFat(saves.first, 0) // the folder's own cluster is now free
    const scan = await scanBytes(img.bytes)
    expect(scan.found.find((f) => f.name === 'Hidden.sav')).toBeUndefined()
    expect(scan.notes.join(' ')).toMatch(/could not be read in full/)
  })

  it('a folder that points at itself ends with a note, not a hang', async () => {
    const img = makeFat32()
    const saves = img.addDir(2, 'SAVES')
    img.setFat(saves.first, saves.first)
    const scan = await scanBytes(img.bytes)
    expect(scan.status).toBe('scanned')
    expect(scan.notes.join(' ')).toMatch(/could not be read in full/)
  })

  it('empty deleted entries are counted, not listed; folders deleted are counted', async () => {
    const img = makeFat32()
    const empty = img.addFile(2, 'EMPTY.SAV', new Uint8Array(0))
    img.markDeleted(empty, false)
    const folder = img.addDir(2, 'OLDDIR')
    img.markDeleted(folder, false)
    const scan = await scanBytes(img.bytes)
    expect(scan.found).toEqual([])
    expect(scan.emptyDeleted).toBe(1)
    expect(scan.deletedFolders).toBe(1)
  })

  it('a copy is identical before and after scanning', async () => {
    const img = makeFat32()
    const file = img.addFile(2, 'Keep.srm', pattern(2000, 6))
    img.markDeleted(file, false)
    const before = sha(img.bytes)
    await scanBytes(img.bytes)
    expect(sha(img.bytes)).toBe(before)
  })

  it('a card with no deleted files gives a plain message', async () => {
    const img = makeFat32()
    img.addFile(2, 'Live.srm', pattern(100, 7))
    const scan = await scanBytes(img.bytes)
    expect(scan.found).toEqual([])
    expect(scan.message).toMatch(/No deleted files were found/)
  })

  it.skipIf(!hasTool('mkfs.vfat'))('a real FAT32 volume from mkfs.vfat has nothing deleted', async () => {
    const image = join(dir, 'real.fat32')
    writeFileSync(image, '')
    truncateSync(image, 40 * 1024 * 1024)
    const made = spawnSync('mkfs.vfat', ['-F', '32', '-s', '1', image])
    expect(made.status).toBe(0)
    expect(existsSync(image)).toBe(true)
    const scan = await scanBytes(new Uint8Array(readFileSync(image)))
    expect(scan.format).toBe('fat32')
    expect(scan.found).toEqual([])
  })
})

describe('destination folders', () => {
  it('a folder on a mounted removable drive is refused; the disk folder is allowed', () => {
    const copy = join(dir, 'disk', 'copy.img')
    const card = join(dir, 'card-mount')
    expect(destinationProblem(join(card, 'Saves'), copy, [card])).toMatch(/removable drive/)
    expect(destinationProblem(card, copy, [card])).toMatch(/removable drive/)
    expect(destinationProblem(join(dir, 'elsewhere'), copy, [card])).toBeNull()
  })
})

describe('not a supported file system', () => {
  it('zeros are reported as not FAT32 or exFAT', async () => {
    const scan = await scanBytes(new Uint8Array(4096))
    expect(scan.status).toBe('not-fat')
    expect(scan.message).toMatch(/not FAT32 or exFAT/)
    // The window names the file system from this field: a part that is not FAT must not say FAT32.
    expect(scan.format).toBeNull()
  })
  it('a made-up text file is not named as FAT32 either', async () => {
    const scan = await scanBytes(new TextEncoder().encode('This is not a card image.\n'.repeat(64)))
    expect(scan.status).toBe('not-fat')
    expect(scan.format).toBeNull()
  })
})
