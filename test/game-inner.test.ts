import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { innerKey, openGameFile, readInnerHeaders, type InnerGame, type OpenedSource } from '../src/core/game-inner'
import type { InnerResult } from '../src/core/rom-header'

/*
 * The walk over game files: a cache hit is used without a read, a cancel stops it, links are refused, and
 * 5,000 files are read in steps. Headers here are the smallest valid Game Boy header, built in the test.
 */

const GB_LOGO = Buffer.from(
  'CEED6666CC0D000B03730083000C000D0008111F8889000EDCCC6EE6DDDDD999BBBB67636E0EECCCDDDC999FBBB9333E',
  'hex'
)
function gbBytes(): Buffer {
  const b = Buffer.alloc(0x150)
  GB_LOGO.copy(b, 0x104)
  b.write('WALK', 0x134, 'latin1')
  let x = 0
  for (let i = 0x134; i <= 0x14c; i++) x = (x - b[i]! - 1) & 0xff
  b[0x14d] = x
  return b
}
const GB = gbBytes()

function fake(counter: { opened: number }, bytes = GB): (path: string) => Promise<OpenedSource | null> {
  return async () => {
    counter.opened++
    return {
      src: {
        size: bytes.length,
        async read(offset, length) {
          return bytes.subarray(offset, offset + length)
        }
      },
      close: async () => {}
    }
  }
}

function many(n: number, folder = 'gb'): InnerGame[] {
  const out: InnerGame[] = []
  for (let i = 0; i < n; i++) out.push({ id: `${folder}/G${i}.gb`, consoleFolder: folder, bytes: GB.length, modified: 1, path: `/card/${folder}/G${i}.gb` })
  return out
}

describe('reading headers from a list of games', () => {
  it('counts read, no-title, unreadable and not-looked games', async () => {
    const games = [
      ...many(2),
      { id: 'nes/A.nes', consoleFolder: 'nes', bytes: 9, modified: 1, path: '/card/nes/A.nes' },
      { id: 'pico/P.p8', consoleFolder: 'pico', bytes: 9, modified: 1, path: '/card/pico/P.p8' }
    ]
    const counter = { opened: 0 }
    const run = await readInnerHeaders(games, { signal: new AbortController().signal, open: async (path) => (path.includes('nes') ? { src: { size: 3, read: async () => Buffer.from('NES') }, close: async () => {} } : fake(counter)(path)) })
    expect(run!.counts).toMatchObject({ read: 2, noTitle: 1, unreadable: 0, notLooked: 1, reasons: { folder: 1 } })
    expect(counter.opened).toBe(2)
  })

  it('a zip that is not a zip is "couldn\'t read", and is not opened as a plain file', async () => {
    const games: InnerGame[] = [{ id: 'gb/Z.zip', consoleFolder: 'gb', bytes: 9, modified: 1, path: '/card/gb/Z.zip' }]
    const counter = { opened: 0 }
    const run = await readInnerHeaders(games, { signal: new AbortController().signal, open: fake(counter) })
    expect(run!.counts).toMatchObject({ read: 0, unreadable: 1 })
    expect(counter.opened).toBe(0)
  })

  it('a file that cannot be opened is unreadable, not missing', async () => {
    const run = await readInnerHeaders(many(1), { signal: new AbortController().signal, open: async () => null })
    expect(run!.counts.unreadable).toBe(1)
    expect(run!.results.get('gb/G0.gb')).toEqual({ state: 'bad' })
  })

  it('a cache hit is used without opening the file again', async () => {
    const games = many(3)
    const cache = new Map<string, InnerResult>()
    const first = { opened: 0 }
    await readInnerHeaders(games, { signal: new AbortController().signal, open: fake(first), cache })
    const second = { opened: 0 }
    const run = await readInnerHeaders(games, { signal: new AbortController().signal, open: fake(second), cache })
    expect(first.opened).toBe(3)
    expect(second.opened).toBe(0)
    expect(run!.counts.read).toBe(3)
  })

  it('a changed file (new size or time) is read again', async () => {
    const games = many(1)
    const cache = new Map<string, InnerResult>()
    await readInnerHeaders(games, { signal: new AbortController().signal, open: fake({ opened: 0 }), cache })
    expect(cache.has(innerKey({ ...games[0]!, modified: 2 }))).toBe(false)
    const counter = { opened: 0 }
    await readInnerHeaders([{ ...games[0]!, modified: 2 }], { signal: new AbortController().signal, open: fake(counter), cache })
    expect(counter.opened).toBe(1)
  })

  it('5,000 files are read, and a cancel part way stops the walk and gives nothing', async () => {
    const games = many(5000)
    const controller = new AbortController()
    const counter = { opened: 0 }
    const open = async (path: string) => {
      counter.opened++
      if (counter.opened === 300) controller.abort()
      return fake({ opened: 0 })(path)
    }
    const run = await readInnerHeaders(games, { signal: controller.signal, open })
    expect(run).toBeNull()
    expect(counter.opened).toBeLessThan(5000)
  })

  it('5,000 files read in full when nothing stops it', async () => {
    const run = await readInnerHeaders(many(5000), { signal: new AbortController().signal, open: fake({ opened: 0 }) })
    expect(run!.counts.read).toBe(5000)
  })
})

describe('opening a game file', () => {
  let root: string
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'studio-inner-'))
  })
  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('reads only the bytes asked for, and gives the file size', async () => {
    await mkdir(join(root, 'gb'))
    await writeFile(join(root, 'gb', 'A.gb'), GB)
    const opened = await openGameFile(join(root, 'gb', 'A.gb'))
    expect(opened!.src.size).toBe(GB.length)
    expect((await opened!.src.read(0x134, 4)).toString('latin1')).toBe('WALK')
    await opened!.close()
  })

  it('a folder is refused, and so is a link to a file', async () => {
    await mkdir(join(root, 'gb'))
    expect(await openGameFile(join(root, 'gb'))).toBeNull()
    await writeFile(join(root, 'real.gb'), GB)
    try {
      await symlink(join(root, 'real.gb'), join(root, 'link.gb'))
    } catch {
      return // Links need rights some Windows accounts don't have; the rule is still checked where they can be made.
    }
    expect(await openGameFile(join(root, 'link.gb'))).toBeNull()
  })
})
