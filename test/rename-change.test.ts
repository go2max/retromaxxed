import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createHash } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'rolldown'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { applyRename, listChanges, undoChange, type RenameMoveIn, type RenameTextIn } from '../src/core/changes'
import type { Drive } from '../src/core/types'

// Every rename (moves, copies, record writes and text-file writes) goes through this hook when one is set.
const hooks = vi.hoisted(() => ({
  rename: null as null | ((from: string, to: string, real: (a: string, b: string) => Promise<void>) => Promise<void>),
  /** When set, the free space the card reports, in bytes. */
  freeBytes: null as null | number
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...real,
    rename: (from: string, to: string) => (hooks.rename ? hooks.rename(from, to, real.rename) : real.rename(from, to)),
    statfs: async (path: string) => {
      const info = await real.statfs(path)
      return hooks.freeBytes === null ? info : { ...info, bavail: BigInt(hooks.freeBytes), bsize: 1 }
    }
  }
})

const STUDIO = '.rk3326-studio'
const LABEL = 'EASYROMS'
const GAMELIST = '<gameList>\n  <game>\n    <path>./Game.sfc</path>\n    <name>Game</name>\n    <image>./downloaded_images/Game.png</image>\n  </game>\n</gameList>\n'
const FILES: Record<string, string> = {
  'Game.sfc': 'game rom bytes',
  'Game.srm': 'save one',
  'Game.state1': 'savestate bytes',
  'Game.state.png': 'thumb',
  'downloaded_images/Game.png': 'picture bytes',
  'Other.sfc': 'another game',
  'gamelist.xml': GAMELIST
}
const MOVE_FROM = ['Game.sfc', 'Game.srm', 'Game.state1', 'Game.state.png', 'downloaded_images/Game.png']

let root: string
let games: string
let drive: Drive

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-rename-'))
  games = join(root, LABEL)
  drive = {
    id: 'test-card',
    name: 'Test card',
    size: 32_000_000_000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [{ label: LABEL, filesystem: 'exFAT', size: 32_000_000_000, mountPath: games }]
  } as unknown as Drive
  await resetCard()
})

afterEach(async () => {
  hooks.rename = null
  hooks.freeBytes = null
  await rm(root, { recursive: true, force: true })
})

/** Puts the card back to the start: every game file as written, and no studio folder. */
async function resetCard(): Promise<void> {
  await rm(games, { recursive: true, force: true })
  for (const [rel, text] of Object.entries(FILES)) {
    const abs = join(games, ...rel.split('/'))
    await mkdir(join(abs, '..'), { recursive: true })
    await writeFile(abs, text)
    const t = 1_700_000_000
    await utimes(abs, t, t)
  }
}

/** Every file under the games folder except the studio folder: its path and its exact bytes. */
async function snapshot(): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  const walk = async (dir: string, rel: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const abs = join(dir, entry.name)
      const r = rel ? `${rel}/${entry.name}` : entry.name
      if (r === STUDIO) continue
      if (entry.isDirectory()) await walk(abs, r)
      else out.set(r, (await readFile(abs)).toString('base64') + (await lstat(abs)).size)
    }
  }
  await walk(games, '')
  return out
}

async function movesFor(names: string[] = MOVE_FROM): Promise<RenameMoveIn[]> {
  const out: RenameMoveIn[] = []
  for (const from of names) {
    const info = await stat(join(games, ...from.split('/')))
    out.push({ from, to: from.replace('Game', 'Game B'), expectSize: info.size, expectMtimeMs: info.mtimeMs })
  }
  return out
}

function gamelistEdit(): RenameTextIn {
  const current = FILES['gamelist.xml']!
  return {
    path: 'gamelist.xml',
    next: Buffer.from(current.split('Game.sfc').join('Game B.sfc'), 'utf8'),
    expectSha: createHash('sha256').update(Buffer.from(current, 'utf8')).digest('hex')
  }
}

async function applyFull(overrides: { moves?: RenameMoveIn[]; edits?: RenameTextIn[]; label?: string | null } = {}) {
  return applyRename(drive, {
    label: overrides.label === undefined ? LABEL : overrides.label,
    title: 'Rename Game',
    moves: overrides.moves ?? (await movesFor()),
    edits: overrides.edits ?? [gamelistEdit()]
  })
}

/** Undo every change on the card until none is left running, then compare with the start. */
async function undoAll(): Promise<void> {
  for (const change of await listChanges(drive)) {
    if (change.state !== 'undone') await undoChange(drive, change.id)
  }
}

describe('applyRename: the happy path', () => {
  it('renames the game, its saves, art and gamelist entry as one change, and undo puts every byte back', async () => {
    const start = await snapshot()
    const outcome = await applyFull()
    expect(outcome).toMatchObject({ status: 'done', files: 6 })
    expect(await readFile(join(games, 'Game B.sfc'), 'utf8')).toBe('game rom bytes')
    expect(await readFile(join(games, 'downloaded_images', 'Game B.png'), 'utf8')).toBe('picture bytes')
    expect(await readFile(join(games, 'gamelist.xml'), 'utf8')).toContain('./Game B.sfc')
    const changes = await listChanges(drive)
    expect(changes[0]).toMatchObject({ state: 'done', files: 6 })

    const id = (outcome as { changeId: string }).changeId
    expect(await undoChange(drive, id)).toEqual({ status: 'done', files: 6 })
    expect(await snapshot()).toEqual(start)
    expect(await undoChange(drive, id)).toEqual({ status: 'done', files: 0 })
    expect(await snapshot()).toEqual(start)
  })
})

describe('applyRename: stops at every step, then comes back', () => {
  it('fails at every rename and write, before and after it, and every byte is back', async () => {
    const start = await snapshot()
    // Count the renames of a clean run first.
    let calls = 0
    hooks.rename = async (from, to, real) => {
      calls++
      await real(from, to)
    }
    expect((await applyFull()).status).toBe('done')
    await resetCard()
    const total = calls
    expect(total).toBeGreaterThan(8)

    for (let k = 1; k <= total; k++) {
      for (const after of [false, true]) {
        await resetCard()
        let n = 0
        hooks.rename = async (from, to, real) => {
          n++
          if (n === k) {
            if (after) await real(from, to)
            throw Object.assign(new Error('injected'), { code: 'EIO' })
          }
          await real(from, to)
        }
        const outcome = await applyFull()
        hooks.rename = null
        const where = `failure at rename ${k} (${after ? 'after' : 'before'})`
        if (outcome.status === 'failed') {
          expect(await snapshot(), where).toEqual(start)
        } else {
          expect(outcome.status, where).toBe('interrupted')
          await undoAll()
          expect(await snapshot(), where).toEqual(start)
        }
        // Undo again: harmless.
        await undoAll()
        expect(await snapshot(), `${where}, second undo`).toEqual(start)
      }
    }
  }, 120_000)

  it('when the put-back also fails, leaves the record running and Undo finishes the job', async () => {
    const start = await snapshot()
    let n = 0
    hooks.rename = async (from, to, real) => {
      n++
      // Fail the 3rd rename and every rename after it, which includes the put-backs.
      if (n >= 3) throw Object.assign(new Error('injected'), { code: 'EIO' })
      await real(from, to)
    }
    const outcome = await applyFull()
    hooks.rename = null
    expect(outcome.status).toBe('interrupted')
    const changes = await listChanges(drive)
    expect(changes[0]).toMatchObject({ state: 'interrupted' })
    const id = (outcome as { changeId: string }).changeId
    expect((await undoChange(drive, id)).status).toBe('done')
    expect(await snapshot()).toEqual(start)
  })

  it('stops cleanly when a file appears under the new name in between', async () => {
    const start = await snapshot()
    let n = 0
    hooks.rename = async (from, to, real) => {
      n++
      if (n === 2) await writeFile(join(games, 'Game B.srm'), 'someone else')
      await real(from, to)
    }
    const outcome = await applyFull()
    hooks.rename = null
    expect(outcome).toEqual({ status: 'failed', reason: 'changed-since-preview' })
    await writeFile(join(games, 'Game B.srm'), 'x')
    // The other file is not ours to remove: undo must not touch it, and it must not be overwritten.
    await rm(join(games, 'Game B.srm'))
    expect(await snapshot()).toEqual(start)
  })

  it('refuses when a file changed after the preview, and changes nothing', async () => {
    const moves = await movesFor()
    await writeFile(join(games, 'Game.sfc'), 'changed after preview!')
    const before = await snapshot()
    const outcome = await applyFull({ moves })
    expect(outcome).toEqual({ status: 'failed', reason: 'changed-since-preview' })
    expect(await snapshot()).toEqual(before)
  })

  it('reports a card that was removed, and does not throw', async () => {
    let n = 0
    hooks.rename = async (from, to, real) => {
      n++
      if (n === 1) await rm(games, { recursive: true, force: true })
      await real(from, to)
    }
    const outcome = await applyFull()
    hooks.rename = null
    expect(['failed', 'interrupted']).toContain(outcome.status)
  })
})

describe('applyRename: refusals before anything moves', () => {
  it('reports no room for the copies as its own reason, and changes nothing', async () => {
    const before = await snapshot()
    hooks.freeBytes = 1
    const outcome = await applyFull()
    hooks.freeBytes = null
    expect(outcome).toEqual({ status: 'failed', reason: 'no-room' })
    expect(await snapshot()).toEqual(before)
  })

  it('refuses a target that is taken, also when only capitals differ, and among the targets themselves', async () => {
    await writeFile(join(games, 'game b.sfc'), 'a different game')
    const outcome = await applyFull()
    expect(outcome.status).toBe('failed')
    expect(await readFile(join(games, 'Game.sfc'), 'utf8')).toBe('game rom bytes')
    await rm(join(games, 'game b.sfc'))

    const moves = await movesFor(['Game.sfc', 'Game.srm'])
    moves[1]!.to = moves[0]!.to
    expect(await applyFull({ moves, edits: [] })).toEqual({ status: 'failed', reason: 'other' })
  })

  it('refuses a rename that only changes capitals', async () => {
    const moves = [{ from: 'Game.sfc', to: 'GAME.sfc', expectSize: 14, expectMtimeMs: 1_700_000_000_000 }]
    expect((await applyFull({ moves, edits: [] })).status).toBe('failed')
  })

  it('refuses paths that are not safe, studio folders and links', async () => {
    const bad = [
      { from: '../Game.sfc', to: 'x/Game B.sfc' },
      { from: 'Game.sfc', to: `${STUDIO}/Game B.sfc` },
      { from: '/abs.sfc', to: 'Game B.sfc' },
      { from: 'bios/Game.sfc', to: 'bios/Game B.sfc' }
    ]
    for (const b of bad) {
      const outcome = await applyFull({ moves: [{ ...b, expectSize: 1, expectMtimeMs: 0 }], edits: [] })
      expect(outcome.status, JSON.stringify(b)).toBe('failed')
    }
    await symlink(join(games, 'Other.sfc'), join(games, 'link.sfc'))
    const linked = await applyFull({ moves: [{ from: 'link.sfc', to: 'Game B.sfc', expectSize: 1, expectMtimeMs: 0 }], edits: [] })
    expect(linked.status).toBe('failed')
    expect((await lstat(join(games, 'link.sfc'))).isSymbolicLink()).toBe(true)
  })

  it('refuses a text edit to a game file, and a gamelist that no longer matches what was previewed', async () => {
    expect((await applyFull({ edits: [{ path: 'Game.sfc', next: Buffer.from('x'), expectSha: null }] })).status).toBe('failed')
    const stale = { ...gamelistEdit(), expectSha: 'a'.repeat(64) }
    expect(await applyFull({ edits: [stale] })).toEqual({ status: 'failed', reason: 'changed-since-preview' })
    expect(await readFile(join(games, 'Game.sfc'), 'utf8')).toBe('game rom bytes')
  })
})

describe('applyRename: a harmful or unknown record', () => {
  it('undo refuses a record whose paths leave the card, and touches nothing', async () => {
    await mkdir(join(games, STUDIO, 'history'), { recursive: true })
    const id = '20260101-000000-abcdef'
    const body = {
      format: 1, id, title: 'bad', created: new Date().toISOString(), state: 'running', steps: [], kind: 'rename',
      renames: [{ from: '../outside.sfc', to: 'Game B.sfc', bytes: 1, modifiedMs: 0 }], edits: []
    }
    await writeFile(join(games, STUDIO, 'history', `${id}.json`), JSON.stringify(body))
    const before = await snapshot()
    expect(await undoChange(drive, id)).toEqual({ status: 'failed', reason: 'other' })
    expect(await snapshot()).toEqual(before)
  })

  it('a record kind this app does not know is not listed, so an older app refuses it cleanly', async () => {
    await mkdir(join(games, STUDIO, 'history'), { recursive: true })
    const id = '20260101-000001-abcdef'
    const body = { format: 2, id, title: 'future', created: new Date().toISOString(), state: 'done', kind: 'rename-v2', steps: [] }
    await writeFile(join(games, STUDIO, 'history', `${id}.json`), JSON.stringify(body))
    expect((await listChanges(drive)).map((c) => c.id)).not.toContain(id)
    expect(await undoChange(drive, id)).toEqual({ status: 'failed', reason: 'other' })
  })
})

describe('applyRename: a killed process', () => {
  it('after any kill, undo brings the card back byte for byte', async () => {
    const harness = join(root, 'harness.mjs')
    const bundle = await build({ input: join(process.cwd(), 'test', 'rename-kill-harness.ts'), platform: 'node', write: false, logLevel: 'silent' })
    const output = bundle.output.find((o) => o.type === 'chunk')
    if (!output || output.type !== 'chunk') throw new Error('bundle failed')
    await writeFile(harness, output.code)
    const config = JSON.stringify({ drive, games, files: MOVE_FROM })
    const start = await snapshot()
    let roundsWithAChange = 0
    for (let round = 0; round < 12; round++) {
      await resetCard()
      const child = spawn(process.execPath, [harness, config], { stdio: 'ignore' })
      const exited = once(child, 'exit')
      await new Promise((resolve) => setTimeout(resolve, 40 + Math.floor(Math.random() * 300)))
      child.kill('SIGKILL')
      await exited
      if ((await listChanges(drive)).length > 0) roundsWithAChange++
      await undoAll()
      expect(await snapshot(), `round ${round}`).toEqual(start)
    }
    expect(roundsWithAChange, 'some kills landed while a change was running').toBeGreaterThan(0)
    await rm(harness, { force: true })
    expect((await stat(join(games, 'Game.sfc'))).isFile()).toBe(true)
  }, 300_000)
})
