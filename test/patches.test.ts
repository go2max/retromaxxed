import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, readdir, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crc32 } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PatchError } from '../src/core/patch'
import { preparePatch, savePatched, suggestedName } from '../src/core/patches'
import type { Drive } from '../src/core/types'

// Every rename and link in this file goes through these hooks when they are set, so tests can make a write fail.
const hooks = vi.hoisted(() => ({
  link: null as null | ((from: string, to: string, real: (a: string, b: string) => Promise<void>) => Promise<void>),
  rename: null as null | ((from: string, to: string, real: (a: string, b: string) => Promise<void>) => Promise<void>),
  unlink: null as null | ((path: string, real: (p: string) => Promise<void>) => Promise<void>)
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...real,
    link: (from: string, to: string) => (hooks.link ? hooks.link(from, to, real.link) : real.link(from, to)),
    rename: (from: string, to: string) => (hooks.rename ? hooks.rename(from, to, real.rename) : real.rename(from, to)),
    unlink: (path: string) => (hooks.unlink ? hooks.unlink(path, real.unlink) : real.unlink(path))
  }
})

// Hand-made files: a small "game" and a BPS patch that turns it into a slightly longer one.
const GAME = Buffer.from('Hello, world!', 'latin1')
const TARGET = Buffer.from('Hello, brave world!!', 'latin1')

function varint(value: number): number[] {
  const out: number[] = []
  let x = value
  for (;;) {
    const low = x % 128
    x = Math.floor(x / 128)
    if (x === 0) return [...out, 0x80 | low]
    out.push(low)
    x -= 1
  }
}

function bpsPatch(source: Buffer, target: Buffer): Buffer {
  const u32 = (v: number) => {
    const b = Buffer.alloc(4)
    b.writeUInt32LE(v >>> 0)
    return [...b]
  }
  // Action numbers: 0 SourceRead, 1 TargetRead, 2 SourceCopy, 3 TargetCopy. Each is (length - 1) * 4 + action.
  const actions = [
    ...varint((7 - 1) * 4 + 0),
    ...varint((6 - 1) * 4 + 1), ...Buffer.from('brave ', 'latin1'),
    ...varint((5 - 1) * 4 + 2), ...varint(14),
    ...varint((1 - 1) * 4 + 1), ...Buffer.from('!', 'latin1'),
    ...varint((1 - 1) * 4 + 3), ...varint(36)
  ]
  const head = [
    ...Buffer.from('BPS1', 'latin1'),
    ...varint(source.length),
    ...varint(target.length),
    ...varint(0),
    ...actions,
    ...u32(crc32(source) >>> 0),
    ...u32(crc32(target) >>> 0)
  ]
  const headBuf = Buffer.from(head)
  const out = Buffer.alloc(headBuf.length + 4)
  headBuf.copy(out)
  out.writeUInt32LE(crc32(headBuf) >>> 0, headBuf.length)
  return out
}

function sha(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

async function listAll(folder: string): Promise<string[]> {
  const names: string[] = []
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name)
    if (entry.isDirectory()) names.push(...(await listAll(path)).map((n) => `${entry.name}/${n}`))
    else names.push(entry.name)
  }
  return names.sort()
}

/** The problem code of the PatchError a call throws (or rejects with), or null when it does not fail. */
async function problemOf(run: () => Promise<unknown>): Promise<{ problem: string; message: string } | null> {
  try {
    await run()
    return null
  } catch (error) {
    if (error instanceof PatchError) return { problem: error.problem, message: error.message }
    throw error
  }
}

let root: string
let games: string
let card: string
let drive: Drive
let gamePath: string
let patchPath: string

beforeEach(async () => {
  hooks.link = null
  hooks.rename = null
  hooks.unlink = null
  root = await mkdtemp(join(tmpdir(), 'studio-patches-'))
  games = join(root, 'Downloads')
  card = join(root, 'card', 'EASYROMS')
  await Promise.all([
    import('node:fs/promises').then((fs) => fs.mkdir(games, { recursive: true })),
    import('node:fs/promises').then((fs) => fs.mkdir(card, { recursive: true }))
  ])
  gamePath = join(games, 'Hello Game.gba')
  patchPath = join(games, 'hello-brave.bps')
  await writeFile(gamePath, GAME)
  await writeFile(patchPath, bpsPatch(GAME, TARGET))
  drive = {
    id: '/dev/fake-card',
    name: 'Fake card',
    size: 16_000_000_000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'vfat', size: 15_000_000_000, mountPath: card }]
  }
})

afterEach(async () => {
  hooks.link = null
  hooks.rename = null
  hooks.unlink = null
  await rm(root, { recursive: true, force: true })
})

describe('checking a game and a patch', () => {
  it('describes the copy without writing anything, and leaves the card and inputs alone', async () => {
    const before = await listAll(root)
    const prepared = await preparePatch(gamePath, patchPath)
    expect(prepared.preview).toMatchObject({
      game: 'Hello Game.gba',
      gameSize: GAME.length,
      patch: 'hello-brave.bps',
      format: 'BPS',
      outputSize: TARGET.length,
      saveName: 'Hello Game (patched).gba'
    })
    expect(await listAll(root)).toEqual(before)
    expect(sha(await readFile(gamePath))).toBe(sha(GAME))
  })

  it('never puts a file or a path in the preview other than names and sizes', async () => {
    const prepared = await preparePatch(gamePath, patchPath)
    const text = JSON.stringify(prepared.preview)
    expect(text).not.toContain(root)
  })

  it('says the match cannot be checked for IPS, before anything is saved', async () => {
    const ipsPath = join(games, 'hello.ips')
    await writeFile(ipsPath, Buffer.from([...Buffer.from('PATCH'), 0, 0, 0, 0, 1, 0x58, ...Buffer.from('EOF')]))
    const prepared = await preparePatch(gamePath, ipsPath)
    expect(prepared.preview.format).toBe('IPS')
    expect(prepared.preview.checkNote).toContain('cannot be checked')
  })

  it('refuses a patch for the wrong version with a clear message', async () => {
    const wrong = join(games, 'other-version.game.gba')
    await writeFile(wrong, Buffer.from('Hello, World!', 'latin1'))
    const problem = await problemOf(() => preparePatch(wrong, patchPath))
    expect(problem).toEqual({ problem: 'mismatch', message: 'This patch is for a different version of this game, so no copy was made.' })
  })

  it('refuses a game inside a zip file by name, with a plain sentence', async () => {
    const zipped = join(games, 'Hello Game.zip')
    await writeFile(zipped, Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0]))
    const problem = await problemOf(() => preparePatch(zipped, patchPath))
    expect(problem?.problem).toBe('unsupported')
    expect(problem?.message).toContain('inside a zip file')
  })

  it('refuses a game that is a zip file under any name', async () => {
    const disguised = join(games, 'Hello Game.gba')
    await writeFile(disguised, Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]))
    const problem = await problemOf(() => preparePatch(disguised, patchPath))
    expect(problem?.message).toContain('inside a zip file')
  })

  it('refuses a patch that is itself inside an archive', async () => {
    const zipped = join(games, 'hello-brave.zip')
    await writeFile(zipped, bpsPatch(GAME, TARGET))
    const problem = await problemOf(() => preparePatch(gamePath, zipped))
    expect(problem?.message).toContain('This patch is inside a zip file')
  })

  it('refuses a patch that is not one this version reads', async () => {
    const other = join(games, 'notes.txt')
    await writeFile(other, 'These are not patch bytes.')
    const problem = await problemOf(() => preparePatch(gamePath, other))
    expect(problem?.problem).toBe('unknown')
  })

  it('refuses xdelta with a plain sentence', async () => {
    const xd = join(games, 'hello.xdelta')
    await writeFile(xd, Buffer.from([0xd6, 0xc3, 0xc4, 0x00, 0x00, 0, 0, 0]))
    const problem = await problemOf(() => preparePatch(gamePath, xd))
    expect(problem?.message).toBe('This is an xdelta patch. Xdelta patches are not supported yet.')
  })

  it('refuses a file bigger than the limit before reading it in full', async () => {
    const problem = await problemOf(() => preparePatch(gamePath, patchPath, 8))
    expect(problem?.problem).toBe('too-big')
  })

  it('refuses a link as an input, when this computer lets a test make one', async () => {
    const link = join(games, 'linked.gba')
    try {
      await symlink(gamePath, link)
    } catch {
      return // Creating links needs rights some computers do not give.
    }
    const problem = await problemOf(() => preparePatch(link, patchPath))
    expect(problem?.message).toContain('is a link')
  })

  it('refuses the same file as both the game and the patch', async () => {
    const problem = await problemOf(() => preparePatch(gamePath, gamePath))
    expect(problem?.message).toBe('The game and the patch are the same file.')
  })

  it('suggests a clear name for the copy', () => {
    expect(suggestedName('Hello Game.gba')).toBe('Hello Game (patched).gba')
    expect(suggestedName('No extension')).toBe('No extension (patched)')
  })
})

describe('saving the copy', () => {
  it('writes the new copy under the chosen name and leaves the game and the patch unchanged', async () => {
    const prepared = await preparePatch(gamePath, patchPath)
    const gameBefore = sha(await readFile(gamePath))
    const patchBefore = sha(await readFile(patchPath))
    const target = join(games, 'Hello Game (patched).gba')

    const result = await savePatched(prepared, target, drive)

    expect(result).toEqual({ name: 'Hello Game (patched).gba' })
    expect(sha(await readFile(target))).toBe(sha(TARGET))
    expect(sha(await readFile(gamePath))).toBe(gameBefore)
    expect(sha(await readFile(patchPath))).toBe(patchBefore)
    expect((await listAll(games)).some((n) => n.endsWith('.partial'))).toBe(false)
  })

  it('never writes to the card, even when the chosen folder is on it', async () => {
    const prepared = await preparePatch(gamePath, patchPath)
    const before = await listAll(root)
    const problem = await problemOf(() => savePatched(prepared, join(card, 'Hello Game (patched).gba'), drive))
    expect(problem?.message).toBe('Copies are saved on this computer, not on the card. Choose a folder on this computer.')
    expect(await listAll(root)).toEqual(before)
  })

  it('never replaces a file that already has the chosen name', async () => {
    const prepared = await preparePatch(gamePath, patchPath)
    const existing = join(games, 'Keep me.gba')
    await writeFile(existing, 'keep')
    const problem = await problemOf(() => savePatched(prepared, existing, drive))
    expect(problem?.message).toContain('already exists')
    expect(await readFile(existing, 'utf8')).toBe('keep')
  })

  it('refuses the game itself as the place to save', async () => {
    const prepared = await preparePatch(gamePath, patchPath)
    const problem = await problemOf(() => savePatched(prepared, gamePath, drive))
    expect(problem?.message).toContain('already exists')
    expect(sha(await readFile(gamePath))).toBe(sha(GAME))
  })

  it('treats a name differing only in letter case as taken on systems that ignore case', async () => {
    const prepared = await preparePatch(gamePath, patchPath)
    const upper = join(games, 'HELLO GAME.GBA')
    if (existsSync(upper)) {
      // This computer ignores letter case, so the game itself is the name in question.
      const problem = await problemOf(() => savePatched(prepared, upper, drive))
      expect(problem?.message).toContain('already exists')
    } else {
      await savePatched(prepared, upper, drive)
      expect(sha(await readFile(upper))).toBe(sha(TARGET))
    }
    expect(sha(await readFile(gamePath))).toBe(sha(GAME))
  })

  it('refuses a relative path, since the save dialog always gives a full one', async () => {
    const prepared = await preparePatch(gamePath, patchPath)
    const problem = await problemOf(() => savePatched(prepared, 'Hello Game (patched).gba', drive))
    expect(problem?.message).toBe('Choose a place to save the copy.')
  })

  it('refuses a folder that does not exist', async () => {
    const prepared = await preparePatch(gamePath, patchPath)
    const problem = await problemOf(() => savePatched(prepared, join(root, 'no-such-folder', 'copy.gba'), drive))
    expect(problem?.message).toBe("That folder can't be found.")
  })

  it('refuses when the game changed after it was checked', async () => {
    const prepared = await preparePatch(gamePath, patchPath)
    await writeFile(gamePath, Buffer.from('Hello, changed!', 'latin1'))
    await utimes(gamePath, new Date(), new Date())
    const target = join(games, 'Hello Game (patched).gba')
    const problem = await problemOf(() => savePatched(prepared, target, drive))
    expect(problem?.message).toBe('The game or the patch changed after it was checked. Choose them again.')
    expect(existsSync(target)).toBe(false)
  })

  it('leaves nothing behind and says so when the copy cannot be given its name', async () => {
    const prepared = await preparePatch(gamePath, patchPath)
    const target = join(games, 'Hello Game (patched).gba')
    const before = await listAll(games)
    hooks.link = async () => {
      throw Object.assign(new Error('no links here'), { code: 'EPERM' })
    }
    hooks.rename = async () => {
      throw Object.assign(new Error('disk said no'), { code: 'EIO' })
    }
    const problem = await problemOf(() => savePatched(prepared, target, drive))
    expect(problem?.message).toBe("The copy couldn't be saved. Nothing was changed.")
    expect(existsSync(target)).toBe(false)
    expect(await listAll(games)).toEqual(before)
  })

  it('gives the name by renaming when hard links are not allowed', async () => {
    const prepared = await preparePatch(gamePath, patchPath)
    const target = join(games, 'Hello Game (patched).gba')
    hooks.link = async () => {
      throw Object.assign(new Error('links not allowed'), { code: 'EPERM' })
    }
    await savePatched(prepared, target, drive)
    expect(sha(await readFile(target))).toBe(sha(TARGET))
    expect((await listAll(games)).some((n) => n.endsWith('.partial'))).toBe(false)
  })

  it('does not report a failure when the copy is in place but its temporary name cannot be removed', async () => {
    const prepared = await preparePatch(gamePath, patchPath)
    const target = join(games, 'Hello Game (patched).gba')
    // The copy is given its name. Only removing the temporary name fails, and that must not be reported as a failed save.
    hooks.unlink = async (path, realUnlink) => {
      if (path.endsWith('.partial')) throw Object.assign(new Error('busy'), { code: 'EBUSY' })
      return realUnlink(path)
    }
    const result = await savePatched(prepared, target, drive)
    expect(result).toEqual({ name: 'Hello Game (patched).gba' })
    expect(sha(await readFile(target))).toBe(sha(TARGET))
  })
})
