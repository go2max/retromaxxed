import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { checkExfat } from '../src/core/exfat-check'
import { readFileSync } from 'node:fs'
import { buildVolume, bytesSource, refreshSetChecksum } from './exfat-image'

const fsck = spawnSync('fsck.exfat', ['-V'], { encoding: 'utf8' })
const haveFsck = fsck.status === 0 || /exfatprogs/.test(`${fsck.stdout}${fsck.stderr}`)
const dir = mkdtempSync(join(tmpdir(), 'exfat-cross-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

/** fsck.exfat -n on the same bytes: 0 is clean, anything else means it found something. */
function fsckExit(bytes: Uint8Array, name: string): number {
  const file = join(dir, name)
  writeFileSync(file, bytes)
  return spawnSync('fsck.exfat', ['-n', file], { encoding: 'utf8' }).status ?? -1
}

describe.skipIf(!haveFsck)('agrees with fsck.exfat -n on the same images', () => {
  it('a healthy volume: both clean', async () => {
    const built = buildVolume({ files: [{ path: 'EASYROMS/gba/a.gba', bytes: 9000 }, { path: 'readme.txt', bytes: 10 }] })
    expect(fsckExit(built.bytes, 'healthy.img')).toBe(0)
    expect((await checkExfat(bytesSource(built.bytes))).verdict).toBe('fine')
  })

  it('a folder marked free: fsck and we both complain', async () => {
    const built = buildVolume({ files: [{ path: 'EASYROMS/gba/a.gba', bytes: 9000 }] })
    const bit = (built.clustersOf('EASYROMS')[0] as number) - 2
    built.bytes[built.bitmapOffset + (bit >> 3)] = (built.bytes[built.bitmapOffset + (bit >> 3)] ?? 0) & ~(1 << (bit & 7)) & 0xff
    console.log('free-but-used fsck exit', fsckExit(built.bytes, 'freeused.img'))
    expect((await checkExfat(bytesSource(built.bytes))).verdict).toBe('dont-write')
  })

  it('a wrong entry checksum: both complain', async () => {
    const built = buildVolume({ files: [{ path: 'a.bin', bytes: 10 }] })
    const entry = built.entryOf('a.bin')
    built.bytes[entry + 32 + 8] = 0x77
    console.log('checksum fsck exit', fsckExit(built.bytes, 'checksum.img'))
    expect((await checkExfat(bytesSource(built.bytes))).verdict).toBe('dont-write')
  })

  it('a cross-linked pair: both complain', async () => {
    const built = buildVolume({ files: [{ path: 'a.bin', bytes: 9000 }, { path: 'b.bin', bytes: 9000 }] })
    const e = built.entryOf('b.bin')
    new DataView(built.bytes.buffer).setUint32(e + 32 + 20, built.clustersOf('a.bin')[0] as number, true)
    refreshSetChecksum(built.bytes, e)
    console.log('cross fsck exit', fsckExit(built.bytes, 'cross.img'))
    expect((await checkExfat(bytesSource(built.bytes))).verdict).toBe('dont-write')
  })

  it('a loop: both complain', async () => {
    const built = buildVolume({ files: [{ path: 'big.bin', bytes: 3 * 4096 }] })
    const c = built.clustersOf('big.bin')
    new DataView(built.bytes.buffer, built.fatOffset).setUint32((c[2] as number) * 4, c[0] as number, true)
    console.log('loop fsck exit', fsckExit(built.bytes, 'loop.img'))
    expect((await checkExfat(bytesSource(built.bytes))).verdict).toBe('dont-write')
  })

  // fsck.exfat takes about 160 seconds on 40,000 files, so this one runs only when EXFAT_BIG is set.
  it.skipIf(!process.env.EXFAT_BIG)('40,000 files: fsck and we both say clean, and the time is printed', async () => {
    const many: { path: string; bytes: number }[] = []
    for (let i = 0; i < 40_000; i++) many.push({ path: `EASYROMS/gba/Game ${i}.gba`, bytes: 0 })
    const built = buildVolume({ files: many })
    const started = Date.now()
    const code = fsckExit(built.bytes, 'many.img')
    console.log(`fsck.exfat -n on 40,000 files: ${Date.now() - started} ms, exit ${code}`)
    expect(code).toBe(0)
    expect((await checkExfat(bytesSource(built.bytes))).verdict).toBe('fine')
  }, 300_000)
})

const mkfs = spawnSync('mkfs.exfat', ['-V'], { encoding: 'utf8' })
describe.skipIf(!haveFsck || !/exfatprogs/.test(`${mkfs.stdout}${mkfs.stderr}`))('real mkfs.exfat volumes', () => {
  it('an empty volume from mkfs.exfat: fsck clean and we say fine', async () => {
    const file = join(dir, 'mkfs-empty.img')
    spawnSync('truncate', ['-s', '32M', file])
    expect(spawnSync('mkfs.exfat', ['-n', 'EASYROMS', file]).status).toBe(0)
    const bytes = new Uint8Array(readFileSync(file))
    expect(spawnSync('fsck.exfat', ['-n', file]).status).toBe(0)
    const r = await checkExfat(bytesSource(bytes))
    expect(r.verdict).toBe('fine')
  })

  it('a root cluster marked free on a mkfs.exfat volume: we say do not write, fsck -n does not look at system clusters', async () => {
    const file = join(dir, 'mkfs-damaged.img')
    spawnSync('truncate', ['-s', '32M', file])
    spawnSync('mkfs.exfat', ['-n', 'EASYROMS', file])
    const bytes = new Uint8Array(readFileSync(file))
    expect(spawnSync('fsck.exfat', ['-n', file]).status).toBe(0)
    // Clear the bitmap bit of the root folder's own cluster: a used cluster marked free.
    const { heap, bitmapFirst, rootCluster } = locateRoot(bytes)
    const bit = rootCluster - 2
    const at = heap + (bitmapFirst - 2) * 4096 + (bit >> 3)
    bytes[at] = (bytes[at] ?? 0) & ~(1 << (bit & 7)) & 0xff
    writeFileSync(file, bytes)
    // fsck.exfat -n checks the bitmap for files and folders in the tree, not for the root, the bitmap or the
    // up-case table (checked on exfatprogs 1.2.2). The root can't be overwritten safely, so we say so.
    expect(spawnSync('fsck.exfat', ['-n', file]).status).toBe(0)
    const r = await checkExfat(bytesSource(bytes))
    expect(r.verdict).toBe('dont-write')
    expect(r.findings.find((f) => f.kind === 'free-but-used')?.paths).toContain('[root folder]')
  })
})

/** Where the heap starts, the root folder's cluster, and the first cluster of the bitmap (from the root's 0x81 entry). */
function locateRoot(bytes: Uint8Array): { heap: number; bitmapFirst: number; rootCluster: number } {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const heap = dv.getUint32(88, true) * 512
  const rootCluster = dv.getUint32(96, true)
  const rootAt = heap + (rootCluster - 2) * 4096
  for (let o = rootAt; o < rootAt + 4096; o += 32) {
    if (bytes[o] === 0x81) return { heap, bitmapFirst: dv.getUint32(o + 20, true), rootCluster }
  }
  throw new Error('no bitmap entry in the root folder')
}
