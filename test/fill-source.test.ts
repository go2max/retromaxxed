import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { ExfatReader, openExfatPartition } from '../src/core/exfat-read'
import { cardCopySource, folderSource, identifyCardCopy, openCardCopyFile, type SourceItem } from '../src/core/fill-source'
import { buildVolume, bytesSource, CLUSTER } from './exfat-image'

const dir = mkdtempSync(join(tmpdir(), 'fill-source-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

/** The same tree, written to a folder and to an exFAT image. Content is the image builder's pattern. */
const tree = [
  { path: 'EASYROMS/gba/Pokémon 🎮.gba', bytes: 3 * CLUSTER + 777 },
  { path: 'EASYROMS/nes/Zelda.nes', bytes: 12 },
  { path: 'EASYROMS/nes/empty.nes', bytes: 0 },
  { path: 'BIOS/gba_bios.bin', bytes: 2 * CLUSTER }
]

function patternFor(path: string, size: number): Uint8Array {
  const name = path.slice(path.lastIndexOf('/') + 1)
  const out = new Uint8Array(size)
  for (let p = 0; p < size; p++) out[p] = (Math.floor(p / CLUSTER) * 7 + (p % CLUSTER) * 13 + name.length) & 0xff
  return out
}

function makeFolder(): string {
  const root = join(dir, 'folder')
  for (const f of tree) {
    const abs = join(root, ...f.path.split('/'))
    mkdirSync(dirname(abs), { recursive: true })
    writeFileSync(abs, patternFor(f.path, f.bytes))
  }
  return root
}

async function collect(source: { open(rel: string): AsyncIterable<Uint8Array> }, rel: string): Promise<Uint8Array> {
  const parts: Uint8Array[] = []
  for await (const p of source.open(rel)) parts.push(p)
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

describe('folder and card copy give the same listing and bytes', () => {
  const built = buildVolume({ files: tree })

  it('the same tree gives the same files, sizes and bytes from both sources', async () => {
    const folder = await folderSource(makeFolder())
    const reader = (await openExfatPartition(bytesSource(built.bytes))) as { ok: true; reader: ExfatReader }
    const copy = await cardCopySource(reader.reader)
    const fromFolder = (await folder.list()).filter((i) => i.kind === 'file')
    const fromCopy = (await copy.list()).filter((i) => i.kind === 'file')
    expect(fromCopy.map((i) => [i.rel, i.size])).toEqual(fromFolder.map((i) => [i.rel, i.size]))
    for (const f of tree) {
      expect(await collect(copy, f.path)).toEqual(patternFor(f.path, f.bytes))
      expect(await collect(folder, f.path)).toEqual(new Uint8Array(readFileSync(join(dir, 'folder', ...f.path.split('/')))))
    }
    await folder.close()
    await copy.close()
  })

  it('a damaged file in the copy is listed as damaged with its path, and the rest is listed', async () => {
    const bad = buildVolume({ files: tree })
    const entry = bad.entryOf('EASYROMS/nes/Zelda.nes')
    new DataView(bad.bytes.buffer).setUint16(entry + 2, 0x1234, true)
    const reader = (await openExfatPartition(bytesSource(bad.bytes))) as { ok: true; reader: ExfatReader }
    const copy = await cardCopySource(reader.reader)
    const items: SourceItem[] = await copy.list()
    expect(items).toContainEqual(expect.objectContaining({ kind: 'damaged', rel: 'EASYROMS/nes/Zelda.nes' }))
    expect(items.filter((i) => i.kind === 'file').length).toBe(tree.length - 1)
    await expect(async () => {
      for await (const _ of copy.open('EASYROMS/nes/Zelda.nes')) void _
    }).rejects.toThrow()
  })

  it('reading a file that is not in the copy is an error, not an empty file', async () => {
    const reader = (await openExfatPartition(bytesSource(built.bytes))) as { ok: true; reader: ExfatReader }
    const copy = await cardCopySource(reader.reader)
    await copy.list()
    await expect(collect(copy, 'nope.bin')).rejects.toThrow()
  })
})

describe('what a file is, by its content', () => {
  it('a bare exFAT partition is identified by its first sector, whatever its name', async () => {
    const built = buildVolume({ files: [{ path: 'a.bin', bytes: 10 }] })
    const file = join(dir, 'not-called-img.dat')
    writeFileSync(file, built.bytes)
    expect(await identifyCardCopy(file)).toEqual({ kind: 'exfat-partition' })
    const opened = await openCardCopyFile(file, null)
    expect('refusal' in opened).toBe(false)
  })

  it('a text file with an .img name is refused', async () => {
    const file = join(dir, 'fake.img')
    writeFileSync(file, 'hello '.repeat(200))
    expect((await identifyCardCopy(file)).kind).toBe('not-a-card-copy')
  })

  it('a FAT32 partition is refused with the plain reason', async () => {
    const file = join(dir, 'fat32.img')
    const bytes = new Uint8Array(64 * 1024)
    bytes.set(new TextEncoder().encode('FAT32   '), 82)
    writeFileSync(file, bytes)
    const opened = await openCardCopyFile(file, null)
    expect('refusal' in opened && opened.refusal).toMatch(/FAT16 or FAT32/)
  })
})
