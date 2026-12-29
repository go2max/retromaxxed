import { createHash } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readdir, readFile, readlink, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ToolContext } from '../src/core/tool-types'
import { tool } from '../src/main/tools/mac-leftovers'
import { applyPlan, listChanges, planFiles, undoChange } from '../src/core/changes'
import { DS_STORE_MARK, findMacLeftovers, MAX_APPLE_DOUBLE_BYTES, stillLeftover, type LeftoverScan } from '../src/core/mac-leftovers'
import type { Drive } from '../src/core/types'

/** The Mac marker, then some extra details. */
const APPLE = Buffer.from([0x00, 0x05, 0x16, 0x07, 0x00, 0x02, 0x00, 0x00, 0x41, 0x42, 0x43])
/** Finder's marker, then some settings. */
const DS = Buffer.concat([DS_STORE_MARK, Buffer.from('finder settings')])


// When set, every write a move makes fails as a write-protected card does. Runs the same on every computer.
const hooks = vi.hoisted(() => ({ readOnly: null as null | string }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  const refuse = (op: string) => async () => {
    if (hooks.readOnly) throw Object.assign(new Error(`${op}: write refused`), { code: hooks.readOnly })
  }
  return {
    ...real,
    mkdir: async (...args: Parameters<typeof real.mkdir>) => {
      if (hooks.readOnly) await refuse('mkdir')()
      return real.mkdir(...args)
    },
    rename: async (from: string, to: string) => {
      if (hooks.readOnly) await refuse('rename')()
      return real.rename(from, to)
    },
    unlink: async (path: string) => {
      if (hooks.readOnly) await refuse('unlink')()
      return real.unlink(path)
    },
    writeFile: async (...args: Parameters<typeof real.writeFile>) => {
      if (hooks.readOnly) await refuse('writeFile')()
      return real.writeFile(...args)
    }
  }
})

let root: string
let games: string
let drive: Drive
let before: Map<string, string>

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-mac-'))
  games = join(root, 'EASYROMS')
  await mkdir(games, { recursive: true })
  drive = cardWith([{ label: 'EASYROMS', mountPath: games }])
  await buildFixture()
  before = await treeOf()
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

function cardWith(parts: { label: string; mountPath: string }[]): Drive {
  return {
    id: 'test-card',
    name: 'Test card',
    size: 32_000_000_000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: parts.map((p) => ({ label: p.label, filesystem: 'exFAT', size: 32_000_000_000, mountPath: p.mountPath }))
  }
}

async function put(rel: string, content: string | Buffer = `data:${rel}`, base = games): Promise<void> {
  const abs = join(base, ...rel.split('/'))
  await mkdir(join(abs, '..'), { recursive: true })
  await writeFile(abs, content)
}

/** A small card: real games and saves next to the leftovers macOS made, plus the folders macOS makes for itself. */
async function buildFixture(): Promise<void> {
  // Real files that must never change.
  await put('gba/Alpha (USA).gba', 'alpha rom')
  await put('gba/Alpha (USA).sav', 'alpha save')
  await put('gba/gamelist.xml', '<gameList></gameList>')
  await put('gba/images/Alpha (USA)-image.png', Buffer.from([0x89, 0x50, 0x4e, 0x47]))
  await put('gba/Beta/Beta.zip', 'beta in a folder')
  await put('gba/.hidden-real.txt', 'hidden but real')

  // Leftovers macOS made: marked "._" files, and .DS_Store.
  await put('gba/._Alpha (USA).gba', APPLE)
  await put('gba/._Alpha (USA)-image.png', APPLE)
  await put('gba/images/._Alpha (USA)-image.png', APPLE)
  await put('gba/.DS_Store', DS)
  await put('gba/Beta/._Beta.zip', APPLE)

  // "._" files that are real files: no marker, empty, or too short to hold one.
  await put('gba/Beta/._Notes.zip', 'a real file whose name starts with dots')
  await put('gba/._Empty.gba', '')
  await put('gba/._Short.gba', Buffer.from([0x00, 0x05, 0x16]))

  // Saves, BIOS and themes never move, even with a marker.
  await put('gba/._Game.srm', APPLE)
  await put('bios/._scph1001.bin', APPLE)
  await put('themes/retro/._Theme.png', APPLE)

  // macOS's own folders: reported, left alone.
  await put('.Spotlight-V100/store.db', 'index')
  await put('.Spotlight-V100/._inside', APPLE)
  await put('.Trashes/501/._old', APPLE)
  await put('.fseventsd/0000000000000001', 'events')

  // The Mac archive folder: the leftover files inside are set aside, the rest is left.
  await put('__MACOSX/gba/._Alpha (USA).gba', APPLE)
  await put('__MACOSX/gba/.DS_Store', DS)
  await put('__MACOSX/readme.txt', 'a plain file in the archive')
}

async function treeOf(base = games): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  const walk = async (dir: string, rel: string) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name
      const abs = join(dir, entry.name)
      if (entry.isSymbolicLink()) out.set(childRel, `link:${await readlink(abs)}`)
      else if (entry.isDirectory()) {
        out.set(childRel, 'dir')
        await walk(abs, childRel)
      } else {
        out.set(childRel, createHash('sha256').update(await readFile(abs)).digest('hex'))
      }
    }
  }
  await walk(base, '')
  return out
}

function sha(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex')
}

const LEFTOVER_PATHS = [
  'gba/._Alpha (USA).gba',
  'gba/._Alpha (USA)-image.png',
  'gba/images/._Alpha (USA)-image.png',
  'gba/.DS_Store',
  'gba/Beta/._Beta.zip',
  '__MACOSX/gba/._Alpha (USA).gba',
  '__MACOSX/gba/.DS_Store'
].sort()

describe('finding Mac leftover files', () => {
  it('lists the marked "._" files and .DS_Store, at any depth, and nothing else', async () => {
    const found = await findMacLeftovers(drive)
    expect(found.files.map((f) => f.path)).toEqual(LEFTOVER_PATHS)
    expect(found.files.find((f) => f.path === 'gba/._Alpha (USA).gba')).toMatchObject({
      folder: 'gba',
      name: '._Alpha (USA).gba',
      bytes: APPLE.length,
      kind: 'apple-double'
    })
    expect(found.files.find((f) => f.path === 'gba/.DS_Store')?.kind).toBe('ds-store')
    expect(found.notes).toEqual([])
  })

  it('leaves a "._" file without the Mac marker alone, and says so', async () => {
    const found = await findMacLeftovers(drive)
    expect(found.kept.map((k) => k.text)).toEqual(
      expect.arrayContaining([
        "._Notes.zip doesn't start with the Mac marker, so it is left alone.",
        "._Empty.gba doesn't start with the Mac marker, so it is left alone.",
        "._Short.gba doesn't start with the Mac marker, so it is left alone."
      ])
    )
    expect(found.files.some((f) => f.name === '._Notes.zip')).toBe(false)
  })

  it('leaves save files, BIOS files and theme files where they are, and says why', async () => {
    const found = await findMacLeftovers(drive)
    const texts = found.kept.map((k) => k.text)
    expect(found.files.map((f) => f.path).some((p) => p.includes('bios') || p.includes('themes') || p.endsWith('._Game.srm'))).toBe(false)
    expect(texts).toContain('._Game.srm is save data or a game list, so it stays where it is.')
    expect(texts).toContain('._scph1001.bin is in a folder this app never moves, so it stays where it is.')
    expect(texts).toContain('._Theme.png is in a folder this app never moves, so it stays where it is.')
  })

  it('reports macOS folders with their size, and leaves the system folders alone', async () => {
    const found = await findMacLeftovers(drive)
    const byName = new Map(found.folders.map((f) => [f.name, f]))
    expect(byName.get('.Spotlight-V100')).toMatchObject({ folder: '', files: 2, kind: 'system', partial: false })
    expect(byName.get('.Trashes')).toMatchObject({ kind: 'system', files: 1 })
    expect(byName.get('.fseventsd')).toMatchObject({ kind: 'system', files: 1 })
    expect(byName.get('__MACOSX')).toMatchObject({ kind: 'mac-resource', files: 3 })
    expect(byName.get('__MACOSX')!.bytes).toBeGreaterThan(0)
    expect(found.files.some((f) => f.path.startsWith('.Spotlight-V100') || f.path.startsWith('.Trashes') || f.path.startsWith('.fseventsd'))).toBe(false)
  })

  it('looks at the card and changes nothing on it', async () => {
    await findMacLeftovers(drive)
    expect(await treeOf()).toEqual(before)
  })

  it('treats a card with no games partition as nothing to check', async () => {
    const none: Drive = { ...drive, partitions: [{ label: 'ROMS', filesystem: 'exFAT', size: 1, mountPath: games }] }
    const found = await findMacLeftovers(none)
    expect(found.files).toEqual([])
    expect(found.notes).toEqual(["The games partition couldn't be found."])
  })

  it('refuses a drive that is not a card, and never looks at it', async () => {
    const found = await findMacLeftovers({ ...drive, system: true })
    expect(found.files).toEqual([])
    expect(found.notes).toEqual(['This drive runs your computer.'])
  })

  it('leaves a link named like a leftover file alone, and says so', async () => {
    // No try/catch: if this computer can't make links, the test fails rather than passing without checking.
    await symlink(join(games, 'gba/Alpha (USA).gba'), join(games, 'gba/._Link.gba'))
    const found = await findMacLeftovers(drive)
    expect(found.files.some((f) => f.name === '._Link.gba')).toBe(false)
    expect(found.kept.map((k) => k.text)).toContain('._Link.gba is a link, so it is left alone.')
  })

  it('stays quick with 10,000 games, and still finds the leftovers among them', async () => {
    const many = join(games, 'snes')
    await mkdir(many, { recursive: true })
    for (let start = 0; start < 10_000; start += 500) {
      await Promise.all(
        Array.from({ length: 500 }, (_, i) => writeFile(join(many, `Game ${start + i} (USA).sfc`), `rom ${start + i}`))
      )
    }
    await put('snes/._Game 42 (USA).sfc', APPLE)
    const found = await findMacLeftovers(drive)
    expect(found.files.map((f) => f.path)).toEqual(expect.arrayContaining(['snes/._Game 42 (USA).sfc']))
    expect(found.files.filter((f) => f.folder === 'snes')).toHaveLength(1)
  }, 120_000)
})

describe('setting Mac leftover files aside', () => {
  it('moves only the leftovers; every real file keeps its exact bytes', async () => {
    const found = await findMacLeftovers(drive)
    const plan = await planFiles(drive, found.files.map((f) => f.path), 'Set aside Mac leftover files')
    expect(plan.steps.map((s) => s.from).sort()).toEqual(LEFTOVER_PATHS)
    expect(plan.skipped).toEqual([])

    const outcome = await applyPlan(drive, plan)
    expect(outcome).toEqual({ status: 'done', changeId: plan.id, files: LEFTOVER_PATHS.length })

    const after = await treeOf()
    for (const path of LEFTOVER_PATHS) {
      expect(after.has(path)).toBe(false)
      expect(after.has(`.rk3326-studio/archive/${plan.id}/${path}`)).toBe(true)
    }
    for (const [path, hash] of before) {
      if (LEFTOVER_PATHS.includes(path) || path.startsWith('.rk3326-studio')) continue
      expect(after.get(path), `${path} should not change`).toBe(hash)
    }
    expect(after.get('gba/Alpha (USA).gba')).toBe(sha('alpha rom'))
    expect(after.get('gba/Alpha (USA).sav')).toBe(sha('alpha save'))
    expect(after.get('gba/Beta/._Notes.zip')).toBe(sha('a real file whose name starts with dots'))
    expect(after.get('gba/._Game.srm')).toBe(sha(APPLE))
    expect(after.get('__MACOSX/readme.txt')).toBe(sha('a plain file in the archive'))
    expect(after.get('.Spotlight-V100/._inside')).toBe(sha(APPLE))
    expect((await listChanges(drive))[0]).toMatchObject({ title: 'Set aside Mac leftover files', files: LEFTOVER_PATHS.length, state: 'done' })
  })

  it('undo gives back identical files', async () => {
    const found = await findMacLeftovers(drive)
    const plan = await planFiles(drive, found.files.map((f) => f.path), 'Set aside Mac leftover files')
    expect(await applyPlan(drive, plan)).toMatchObject({ status: 'done' })

    expect(await undoChange(drive, plan.id)).toEqual({ status: 'done', files: LEFTOVER_PATHS.length })
    const back = await treeOf()
    for (const [path, hash] of before) {
      if (path.startsWith('.rk3326-studio')) continue
      expect(back.get(path), path).toBe(hash)
    }
    expect([...back.keys()].filter((k) => !k.startsWith('.rk3326-studio'))).toHaveLength(before.size)
  })

  it('leaves out a file that changed since the look, and never sets it aside', async () => {
    const found = await findMacLeftovers(drive)
    await writeFile(join(games, 'gba/._Alpha (USA).gba'), 'no longer a marked file')
    const check = await stillLeftover(drive, found.files)
    expect(check.dropped).toBe(1)
    expect(check.paths).not.toContain('gba/._Alpha (USA).gba')
    expect(check.paths.length).toBe(LEFTOVER_PATHS.length - 1)
  })

  it('can read a damaged file without failing, and leaves it alone', async () => {
    await put('gba/._Damaged.gba', Buffer.alloc(0))
    const found: LeftoverScan = await findMacLeftovers(drive)
    expect(found.kept.map((k) => k.path)).toContain('gba/._Damaged.gba')
    expect(found.files.some((f) => f.name === '._Damaged.gba')).toBe(false)
  })

  it('leaves a real game named "._Game.gba" with no marker alone, and never lists it', async () => {
    await put('gba/._Game.gba', 'a real game with a dotted name')
    const found = await findMacLeftovers(drive)
    expect(found.files.some((f) => f.name === '._Game.gba')).toBe(false)
    expect(found.kept.map((k) => k.text)).toContain("._Game.gba doesn't start with the Mac marker, so it is left alone.")
  })

  it('leaves a ".DS_Store" with the wrong marker alone, and says why', async () => {
    await put('gba/.DS_Store', 'not finder')
    const found = await findMacLeftovers(drive)
    expect(found.files.some((f) => f.path === 'gba/.DS_Store')).toBe(false)
    expect(found.kept.map((k) => k.text)).toContain(".DS_Store doesn't have Finder's marker, so it is left alone.")
  })

  it('leaves a marked "._" file of 1 MB or more alone, and counts one just under 1 MB', async () => {
    const under = Buffer.concat([APPLE, Buffer.alloc(MAX_APPLE_DOUBLE_BYTES - APPLE.length - 1)])
    const over = Buffer.concat([APPLE, Buffer.alloc(MAX_APPLE_DOUBLE_BYTES - APPLE.length)])
    await put('gba/._Big Under.gba', under)
    await put('gba/._Big Over.gba', over)
    const found = await findMacLeftovers(drive)
    expect(found.files.map((f) => f.name)).toContain('._Big Under.gba')
    expect(found.files.some((f) => f.name === '._Big Over.gba')).toBe(false)
    expect(found.kept.map((k) => k.text)).toContain('._Big Over.gba is 1 MB or bigger, so it is left alone.')
  })

  it('leaves a folder named like a leftover alone, and says so', async () => {
    await put('gba/._Folder/inside.txt', 'x')
    const found = await findMacLeftovers(drive)
    expect(found.kept.map((k) => k.text)).toContain('._Folder is a folder, so it is left alone.')
  })

  it('never looks inside the studio folder', async () => {
    await put('.rk3326-studio/._Hidden.gba', APPLE)
    const found = await findMacLeftovers(drive)
    expect(found.files.some((f) => f.path.includes('.rk3326-studio'))).toBe(false)
    expect(found.kept.some((k) => k.path.includes('.rk3326-studio'))).toBe(false)
  })

  it('says so, and lists nothing, when the card has two games partitions', async () => {
    const other = join(root, 'OTHER')
    await mkdir(other, { recursive: true })
    const two: Drive = cardWith([
      { label: 'EASYROMS', mountPath: games },
      { label: 'EEROMS', mountPath: other }
    ])
    const found = await findMacLeftovers(two)
    expect(found.files).toEqual([])
    expect(found.notes).toEqual(['This card has more than one games partition, so nothing was checked.'])
  })

  it('leaves no history entry when every file is already gone', async () => {
    await mkdir(join(games, 'gba'), { recursive: true })
    await writeFile(join(games, 'gba', '._Gone.gba'), APPLE)
    const plan = await planFiles(drive, ['gba/._Gone.gba'], 'Set aside Mac leftovers')
    expect(plan.steps).toHaveLength(1)
    const known = (await listChanges(drive)).length
    await rm(join(games, 'gba', '._Gone.gba'))
    expect(await applyPlan(drive, plan)).toEqual({ status: 'failed', reason: 'changed-since-preview' })
    expect(await listChanges(drive)).toHaveLength(known)
  })

  it('a file gone before its turn is left out of the change, not an error, and undo still restores the rest', async () => {
    const found = await findMacLeftovers(drive)
    const plan = await planFiles(drive, found.files.map((f) => f.path), 'Set aside Mac leftover files')
    await rm(join(games, 'gba/._Alpha (USA)-image.png'))
    const outcome = await applyPlan(drive, plan)
    expect(outcome).toEqual({ status: 'done', changeId: plan.id, files: LEFTOVER_PATHS.length - 1 })
    const record = JSON.parse(await readFile(join(games, '.rk3326-studio/history', `${plan.id}.json`), 'utf8')) as { steps: unknown[] }
    expect(record.steps).toHaveLength(LEFTOVER_PATHS.length - 1)
    expect(await undoChange(drive, plan.id)).toMatchObject({ status: 'done' })
    const back = await treeOf()
    for (const [path, hash] of before) {
      if (path.startsWith('.rk3326-studio') || path === 'gba/._Alpha (USA)-image.png') continue
      expect(back.get(path), path).toBe(hash)
    }
  })

  it.each(['EROFS', 'EACCES', 'EPERM'])('a card that refuses writes (%s) reports nothing removed, and changes nothing', async (code) => {
    const found = await findMacLeftovers(drive)
    const plan = await planFiles(drive, found.files.map((f) => f.path), 'Set aside Mac leftover files')
    hooks.readOnly = code
    try {
      expect(await applyPlan(drive, plan)).toEqual({ status: 'failed', reason: 'read-only' })
    } finally {
      hooks.readOnly = null
    }
    expect(await treeOf()).toEqual(before)
  })

  it('the move on a write-protected card says read-only to the window, and the leftovers stay', async () => {
    const context = {
      drive,
      vault: root,
      signal: new AbortController().signal,
      progress() {},
      async change<T>(task: () => Promise<T>) {
        return task()
      },
      async record() {},
      async askSave() {
        return null
      },
      async askOpen() {
        return []
      }
    } as ToolContext
    await tool.actions.look!(context, undefined)
    const previewed = (await tool.actions.preview!(context, undefined)) as { planId: string | null }
    expect(previewed.planId).not.toBeNull()
    hooks.readOnly = 'EROFS'
    try {
      expect(await tool.actions.move!(context, { planId: previewed.planId })).toEqual({ status: 'failed', reason: 'read-only' })
    } finally {
      hooks.readOnly = null
    }
    expect(await treeOf()).toEqual(before)
  })

  // Can't be set up when run as root, or on Windows: both ignore a folder's permission bits. It runs on GitHub's Linux.
  it.skipIf(process.getuid?.() === 0 || process.platform === 'win32')('a card that is read-only reports nothing removed', async () => {
    const found = await findMacLeftovers(drive)
    const plan = await planFiles(drive, found.files.map((f) => f.path), 'Set aside Mac leftover files')
    await chmod(join(games, 'gba'), 0o555)
    try {
      expect(await applyPlan(drive, plan)).toEqual({ status: 'failed', reason: 'read-only' })
    } finally {
      await chmod(join(games, 'gba'), 0o755)
    }
    expect(await treeOf()).toEqual(before)
  })
})
