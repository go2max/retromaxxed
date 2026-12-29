/**
 * Cross-checks against exFAT written by a real mount, and against exfatprogs.
 *
 * test/fixtures/exfat-mounted.img.gz was made on Linux with mkfs.exfat, then mounted through exfat-fuse (the kernel
 * side of a real driver), written to, unmounted, and checked with fsck.exfat -n (clean). Its manifest (path, size,
 * SHA-256) was taken from the mounted files before unmounting. Nothing here mounts anything.
 */
import { spawnSync } from 'node:child_process'
import { gunzipSync } from 'node:zlib'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { afterAll, describe, expect, it } from 'vitest'
import { openExfatPartition, type ExfatReader, type ReadFile } from '../src/core/exfat-read'
import { buildVolume, bytesSource, CLUSTER } from './exfat-image'

const fsck = spawnSync('fsck.exfat', ['-V'], { encoding: 'utf8' })
const haveFsck = fsck.status === 0 || /exfatprogs/.test(`${fsck.stdout}${fsck.stderr}`)
const dir = mkdtempSync(join(tmpdir(), 'exfat-mounted-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const fixture = (): Uint8Array => new Uint8Array(gunzipSync(readFileSync(join(__dirname, 'fixtures', 'exfat-mounted.img.gz'))))
const manifest = (): { path: string; size: number; sha: string }[] =>
  readFileSync(join(__dirname, 'fixtures', 'exfat-mounted.manifest.tsv'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [path, size, sha] = line.split('\t') as [string, string, string]
      return { path: path.replace(/^\.\//, ''), size: Number(size), sha }
    })

const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex')

function fsckExit(bytes: Uint8Array, name: string): number {
  const file = join(dir, name)
  writeFileSync(file, bytes)
  return spawnSync('fsck.exfat', ['-n', file], { encoding: 'utf8' }).status ?? -1
}

async function readerOf(bytes: Uint8Array): Promise<ExfatReader> {
  const opened = await openExfatPartition(bytesSource(bytes))
  if (!opened.ok) throw new Error(`open failed: ${opened.failure}`)
  return opened.reader
}

describe('a volume written through a real mount', () => {
  it('fsck.exfat -n says it is clean', () => {
    if (!haveFsck) return
    expect(fsckExit(fixture(), 'fixture.img')).toBe(0)
  })

  it('our walk finds exactly the files of the manifest, with the same sizes', async () => {
    const reader = await readerOf(fixture())
    const found: { path: string; size: number }[] = []
    for await (const e of reader.walk()) {
      if (e.kind === 'damaged') throw new Error(`damaged: ${e.path} ${e.reason}`)
      if (e.kind === 'file') found.push({ path: e.path, size: e.size })
    }
    expect(found.map((f) => [f.path, f.size]).sort()).toEqual(manifest().map((m) => [m.path, m.size]).sort())
  })

  it('every file reads back with the SHA-256 the mount gave it', async () => {
    const reader = await readerOf(fixture())
    for (const m of manifest()) {
      const parts = m.path.split('/')
      const name = parts.pop() as string
      const folder = await reader.list(parts.join('/'))
      const file = folder.find((e) => e.kind === 'file' && e.name === name) as ReadFile | undefined
      expect(file, m.path).toBeDefined()
      expect(sha(await reader.readAll(file!)), m.path).toBe(m.sha)
    }
  })
})

describe('volumes from the test builder', () => {
  const files = [
    { path: 'gba/Pokémon 🎮.gba', bytes: 2 * CLUSTER + 9 },
    { path: 'gba/Zelda ÄÖ Ü.gba', bytes: 1 },
    { path: 'nes/a/b/c/deep.nes', bytes: 0 },
    { path: 'readme.txt', bytes: 700 }
  ]

  it('fsck.exfat -n is clean on an image with files, and our listing matches what was built', async () => {
    const built = buildVolume({ files })
    if (haveFsck) expect(fsckExit(built.bytes, 'built.img')).toBe(0)
    const reader = await readerOf(built.bytes)
    const seen: string[] = []
    for await (const e of reader.walk()) if (e.kind === 'file') seen.push(e.path)
    expect(seen.sort()).toEqual(files.map((f) => f.path).sort())
  })
})
