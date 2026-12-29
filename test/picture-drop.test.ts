import { createHash } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { checkSource } from '../src/core/picture-change'
import { MAX_DROP_PATH, parseDrop, pictureFileProblem, type PathKind } from '../src/core/picture-drop'

// A PNG header with no pixel data: enough for the size checks, which never decode a picture.
function pngBytes(width: number, height: number): Buffer {
  const head = Buffer.alloc(24)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head, 0)
  head.writeUInt32BE(13, 8)
  head.write('IHDR', 12, 'latin1')
  head.writeUInt32BE(width, 16)
  head.writeUInt32BE(height, 20)
  return Buffer.concat([head, Buffer.from('data')])
}

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex')

describe('parseDrop', () => {
  it('accepts exactly one absolute path', () => {
    expect(parseDrop({ path: '/home/someone/Pictures/box.png', count: 1 })).toEqual({ ok: true, path: '/home/someone/Pictures/box.png' })
  })

  it('refuses several files with one sentence and reads nothing', () => {
    expect(parseDrop({ path: '', count: 3 })).toEqual({ ok: false, reason: 'Drop one picture at a time.' })
    expect(parseDrop({ path: '', count: 2 })).toEqual({ ok: false, reason: 'Drop one picture at a time.' })
  })

  it('refuses a drop with no file in it', () => {
    expect(parseDrop({ path: '', count: 0 }).ok).toBe(false)
  })

  it('refuses a path that is empty, has a NUL byte, or is longer than any real path', () => {
    expect(parseDrop({ path: '', count: 1 }).ok).toBe(false)
    expect(parseDrop({ path: 'a\0b.png', count: 1 }).ok).toBe(false)
    expect(parseDrop({ path: 'x'.repeat(MAX_DROP_PATH + 1), count: 1 }).ok).toBe(false)
  })

  it('refuses anything that is not an object with the two fields', () => {
    for (const raw of [null, undefined, 'a.png', 7, { count: 1 }, { path: 5, count: 1 }]) {
      expect(parseDrop(raw).ok).toBe(false)
    }
  })
})

describe('pictureFileProblem', () => {
  const kind = (over: Partial<PathKind>): PathKind => ({ isFile: false, isDirectory: false, isSymbolicLink: false, ...over })

  it('says nothing when the path is a regular file', () => {
    expect(pictureFileProblem(kind({ isFile: true }))).toBeNull()
  })

  it('refuses a path that could not be looked at, with one sentence', () => {
    expect(pictureFileProblem(null)).toBe("That file couldn't be opened, so nothing was changed.")
  })

  it('refuses a link, even one that points at a picture', () => {
    expect(pictureFileProblem(kind({ isSymbolicLink: true, isFile: true }))).toMatch(/link/)
  })

  it('refuses a folder', () => {
    expect(pictureFileProblem(kind({ isDirectory: true }))).toBe('Use one picture file, not a folder.')
  })

  it('refuses anything else that is not a regular file', () => {
    expect(pictureFileProblem(kind({}))).toBe("That isn't a regular file, so it wasn't used.")
  })
})

describe('a dropped file on the computer', () => {
  let dir: string

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'studio-drop-'))
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('is a regular file that passes the kind check, and the picture check, and its bytes are not changed by looking', async () => {
    const path = join(dir, 'box-art.png')
    const bytes = pngBytes(640, 480)
    await writeFile(path, bytes)
    const before = sha(await readFile(path))
    const info = await lstat(path)
    expect(pictureFileProblem({ isFile: info.isFile(), isDirectory: info.isDirectory(), isSymbolicLink: info.isSymbolicLink() })).toBeNull()
    expect(checkSource(new Uint8Array(await readFile(path))).ok).toBe(true)
    expect(sha(await readFile(path))).toBe(before)
  })

  it('refuses a folder that has a picture name, by kind, without reading it', async () => {
    const folder = join(dir, 'box-art.png')
    await mkdir(folder)
    const info = await lstat(folder)
    expect(pictureFileProblem({ isFile: info.isFile(), isDirectory: info.isDirectory(), isSymbolicLink: info.isSymbolicLink() })).toBe(
      'Use one picture file, not a folder.'
    )
  })

  it('refuses a text file named like a picture, by content', async () => {
    const path = join(dir, 'notes.png')
    await writeFile(path, 'this is a text file, not a picture')
    expect(checkSource(new Uint8Array(await readFile(path))).ok).toBe(false)
  })

  it('refuses a damaged picture whose header is cut short', async () => {
    const path = join(dir, 'cut.png')
    await writeFile(path, pngBytes(640, 480).subarray(0, 12))
    expect(checkSource(new Uint8Array(await readFile(path))).ok).toBe(false)
  })

  it.skipIf(process.platform === 'win32')('refuses a link to a picture, and the link itself is what is looked at', async () => {
    const target = join(dir, 'real.png')
    const link = join(dir, 'link.png')
    await writeFile(target, pngBytes(64, 64))
    await symlink(target, link)
    const info = await lstat(link)
    expect(info.isSymbolicLink()).toBe(true)
    expect(pictureFileProblem({ isFile: info.isFile(), isDirectory: info.isDirectory(), isSymbolicLink: info.isSymbolicLink() })).toMatch(/link/)
  })
})
