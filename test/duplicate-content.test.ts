import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { findSameContent, sha256OfFile, type ContentCandidate } from '../src/core/duplicate-content'

// Real files go in a fresh folder under the system temp folder and are removed afterwards.
// File names avoid characters Windows forbids.
let dir: string
beforeAll(async () => {
  dir = await mkdtemp(join(process.env.TMPDIR ?? tmpdir(), 'dup-content-'))
})
afterAll(async () => {
  await rm(dir, { recursive: true, force: true })
})

/** A fake reader: the content of each path is taken from the map. */
function reader(contents: Record<string, string>) {
  return async (path: string) => {
    if (!(path in contents)) throw new Error('missing')
    return `hash-of-${contents[path]}`
  }
}

const cand = (id: string, bytes: number, path: string | null): ContentCandidate => ({ id, bytes, path })

describe('findSameContent (fake reader)', () => {
  it('groups copies of equal size with equal content', async () => {
    const candidates = [cand('a', 10, 'a'), cand('b', 10, 'b'), cand('c', 10, 'c')]
    const result = await findSameContent(candidates, { hash: reader({ a: 'x', b: 'x', c: 'y' }) })
    expect(result.groups).toEqual([['a', 'b']])
    expect(result.unreadable).toEqual([])
    expect(result.stopped).toBe(false)
  })

  it('never compares files of different sizes, even with equal content', async () => {
    const seen: string[] = []
    const hash = async (path: string) => {
      seen.push(path)
      return 'same'
    }
    const result = await findSameContent([cand('a', 10, 'a'), cand('b', 11, 'b')], { hash })
    expect(result.groups).toEqual([])
    expect(seen).toEqual([])
    expect(result.checked).toBe(0)
  })

  it('reads a size only when two or more copies share it', async () => {
    const seen: string[] = []
    const hash = async (path: string) => {
      seen.push(path)
      return 'h'
    }
    await findSameContent([cand('a', 5, 'a'), cand('b', 5, 'b'), cand('c', 9, 'c')], { hash })
    expect(seen.sort()).toEqual(['a', 'b'])
  })

  it('reports a file that cannot be read as unreadable, never as the same or different', async () => {
    const candidates = [cand('a', 7, 'a'), cand('b', 7, 'b'), cand('c', 7, 'c')]
    const result = await findSameContent(candidates, { hash: reader({ a: 'x', c: 'x' }) })
    expect(result.groups).toEqual([['a', 'c']])
    expect(result.unreadable).toEqual(['b'])
  })

  it('reports candidates with no single file as unreadable', async () => {
    const result = await findSameContent([cand('a', -1, null), cand('b', -1, null)], { hash: reader({}) })
    expect(result.groups).toEqual([])
    expect(result.unreadable).toEqual(['a', 'b'])
  })

  it('reports progress per file, out of the files it will read', async () => {
    const progress: [number, number][] = []
    await findSameContent([cand('a', 3, 'a'), cand('b', 3, 'b'), cand('c', 4, 'c')], {
      hash: reader({ a: 'x', b: 'x' }),
      onProgress: (p) => progress.push([p.done, p.total])
    })
    expect(progress).toEqual([
      [1, 2],
      [2, 2]
    ])
  })

  it('stops when asked, keeps what it has, and says so', async () => {
    const controller = new AbortController()
    const candidates = [cand('a', 3, 'a'), cand('b', 3, 'b'), cand('c', 3, 'c'), cand('d', 3, 'd')]
    const hash = async (path: string) => {
      if (path === 'b') controller.abort()
      return 'same'
    }
    const result = await findSameContent(candidates, { hash, signal: controller.signal })
    expect(result.stopped).toBe(true)
    expect(result.checked).toBe(2)
    expect(result.groups).toEqual([])
  })

  it('stops inside a read that reports an abort', async () => {
    const hash = async () => {
      throw Object.assign(new Error('stopped'), { name: 'AbortError' })
    }
    const result = await findSameContent([cand('a', 3, 'a'), cand('b', 3, 'b')], { hash })
    expect(result.stopped).toBe(true)
    expect(result.unreadable).toEqual([])
  })

  it('does nothing and reports nothing for an empty list', async () => {
    expect(await findSameContent([], { hash: reader({}) })).toEqual({ groups: [], unreadable: [], stopped: false, checked: 0 })
  })
})

describe('findSameContent (real files)', () => {
  it('matches byte-identical files and separates different ones of the same size', async () => {
    const a = join(dir, 'same-a.bin')
    const b = join(dir, 'same-b.bin')
    const c = join(dir, 'other.bin')
    await writeFile(a, Buffer.alloc(4096, 1))
    await writeFile(b, Buffer.alloc(4096, 1))
    await writeFile(c, Buffer.alloc(4096, 2))
    const result = await findSameContent([cand('a', 4096, a), cand('b', 4096, b), cand('c', 4096, c)])
    expect(result.groups).toEqual([['a', 'b']])
    expect(await sha256OfFile(a)).toBe(await sha256OfFile(b))
    expect(await sha256OfFile(a)).not.toBe(await sha256OfFile(c))
  })

  it('refuses a folder and a link instead of reading them', async () => {
    const folder = join(dir, 'a-folder')
    await mkdir(folder)
    await expect(sha256OfFile(folder)).rejects.toThrow()
    const target = join(dir, 'link-target.bin')
    await writeFile(target, 'x')
    const link = join(dir, 'link.bin')
    try {
      await symlink(target, link)
    } catch {
      return // Links may need extra rights on Windows. The folder check above still ran.
    }
    await expect(sha256OfFile(link)).rejects.toThrow()
  })

  it('treats a missing file as unreadable', async () => {
    const result = await findSameContent([cand('a', 1, join(dir, 'gone-1')), cand('b', 1, join(dir, 'gone-2'))])
    expect(result.groups).toEqual([])
    expect(result.unreadable.sort()).toEqual(['a', 'b'])
  })
})
