import { createHash } from 'node:crypto'
import { rmSync } from 'node:fs'
import { lstat, mkdir, mkdtemp, readdir, readFile, readlink, rename as realRename, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { applyNewFiles, applyPlan, listChanges, planArchive, planFiles, undoChange } from '../src/core/changes'
import { planBackup } from '../src/core/backup'
import { listGamesIn } from '../src/core/listing'
import { readLibrary } from '../src/core/library'
import type { ChangePlan, Drive, MoveStep } from '../src/core/types'

// Every rename in this file goes through this hook when one is set, so tests can make moves fail.
const hooks = vi.hoisted(() => ({
  rename: null as null | ((from: string, to: string, real: (a: string, b: string) => Promise<void>) => Promise<void>)
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...real,
    rename: (from: string, to: string) => (hooks.rename ? hooks.rename(from, to, real.rename) : real.rename(from, to))
  }
})

// The studio folder sits at the root of the games partition (EASYROMS), not at the card's root.
const STUDIO = '.rk3326-studio'
const ARCHIVE = join(STUDIO, 'archive')
const HISTORY = join(STUDIO, 'history')
const fail = (code: string) => Object.assign(new Error(`injected ${code}`), { code })
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

let root: string
let games: string
let drive: Drive
let clock = 1_700_000_000

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-changes-'))
  games = join(root, 'EASYROMS')
  await mkdir(games, { recursive: true })
  drive = cardWith([{ label: 'EASYROMS', mountPath: games }])
  clock = 1_700_000_000
  await buildFixture()
})

afterEach(async () => {
  hooks.rename = null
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

async function put(rel: string, content = `data:${rel}`, base = games): Promise<void> {
  const abs = join(base, ...rel.split('/'))
  await mkdir(join(abs, '..'), { recursive: true })
  await writeFile(abs, content)
  clock += 60
  await utimes(abs, clock, clock)
}

/** A small card: two GBA games with a save, a multi-track PSX game, and playlists that share one cue. */
async function buildFixture(): Promise<void> {
  await put('gba/Alpha (USA).zip', 'alpha rom')
  await put('gba/Alpha (USA).srm', 'alpha save')
  await put('gba/Beta (USA).zip', 'beta rom')
  await put('gba/Gamma (Europe).gba', 'gamma rom')
  await put('psx/Glass (Disc 1).cue', 'FILE "Glass (Disc 1) (Track 1).bin" BINARY\nFILE "Glass (Disc 1) (Track 2).bin" BINARY\n')
  await put('psx/Glass (Disc 1) (Track 1).bin', 'track one')
  await put('psx/Glass (Disc 1) (Track 2).bin', 'track two')
  await put('psx/Shared A.m3u', 'Shared.cue\n')
  await put('psx/Shared B.m3u', 'Shared.cue\n')
  await put('psx/Shared.cue', 'FILE "Shared.bin" BINARY\n')
  await put('psx/Shared.bin', 'shared track')
  await put('psx/Odd.m3u', 'Odd.srm\n')
  await put('psx/Odd.srm', 'odd save')
}

/** Every file and folder under the games partition. Folders only record that they exist. */
type Node =
  | { kind: 'dir' }
  | { kind: 'file'; size: number; sha: string; mtimeMs: number }
  | { kind: 'link'; target: string }

async function treeOf(base = games): Promise<Map<string, Node>> {
  const out = new Map<string, Node>()
  const walk = async (dir: string, rel: string) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name
      const abs = join(dir, entry.name)
      if (entry.isSymbolicLink()) {
        out.set(childRel, { kind: 'link', target: await readlink(abs) })
      } else if (entry.isDirectory()) {
        out.set(childRel, { kind: 'dir' })
        await walk(abs, childRel)
      } else {
        const info = await lstat(abs)
        const sha = createHash('sha256').update(await readFile(abs)).digest('hex')
        out.set(childRel, { kind: 'file', size: info.size, sha, mtimeMs: info.mtimeMs })
      }
    }
  }
  await walk(base, '')
  return out
}

/** A tree without the studio folder: the only place a change is allowed to write. */
function outside(tree: Map<string, Node>): Map<string, Node> {
  return new Map([...tree].filter(([key]) => key !== STUDIO && !key.startsWith(`${STUDIO}/`)))
}

/**
 * After apply: everything outside the studio folder is as before, except that each `from` is gone.
 * Each `to` holds exactly the file that was at `from`, with the same bytes and time.
 */
function expectMoved(before: Map<string, Node>, after: Map<string, Node>, steps: MoveStep[]): void {
  const expected = new Map(before)
  for (const s of steps) expected.delete(s.from)
  expect(outside(after)).toEqual(expected)
  for (const s of steps) expect(after.get(s.to)).toEqual(before.get(s.from))
}

/** Writes a record by hand, the way a crash or an edit would leave it. */
async function writeRawRecord(id: string, body: unknown): Promise<void> {
  await mkdir(join(games, HISTORY), { recursive: true })
  await writeFile(join(games, HISTORY, `${id}.json`), typeof body === 'string' ? body : JSON.stringify(body, null, 2))
}

function recordBody(id: string, steps: MoveStep[], state = 'running') {
  return {
    format: 1,
    id,
    title: 'Set aside test',
    created: '2026-01-01T10:00:00.000Z',
    state,
    steps: steps.map((s) => ({ from: s.from, to: s.to, bytes: s.bytes, modifiedMs: s.modifiedMs }))
  }
}

/**
 * Breaks renames. Moves into the archive fail at forward call `atForward` (0-based).
 * `breakRollback` also breaks every move back out of the archive. `breakHistory` breaks writes to the record.
 */
function breakRenames(opts: { atForward?: number; code?: string; breakRollback?: boolean; breakHistory?: boolean }) {
  let forward = 0
  hooks.rename = async (from, to, real) => {
    if (to.includes(HISTORY)) {
      if (opts.breakHistory) throw fail(opts.code ?? 'EROFS')
      return real(from, to)
    }
    if (to.includes(ARCHIVE)) {
      if (opts.atForward !== undefined && forward++ === opts.atForward) throw fail(opts.code ?? 'EIO')
      return real(from, to)
    }
    if (opts.breakRollback) throw fail(opts.code ?? 'EIO')
    return real(from, to)
  }
}

describe('planning', () => {
  it('changes nothing on the card', async () => {
    const before = await treeOf()
    const plan = await planArchive(drive, ['gba/Alpha (USA).zip', 'psx/Glass (Disc 1).cue'])
    expect(await treeOf()).toEqual(before)
    expect(plan.steps.length).toBe(4)
    expect(plan.title).toBe('Set aside 2 games')
  })

  it('moves a multi-track game with all of its tracks', async () => {
    const plan = await planArchive(drive, ['psx/Glass (Disc 1).cue'])
    expect(plan.steps.map((s) => s.from).sort()).toEqual([
      'psx/Glass (Disc 1) (Track 1).bin',
      'psx/Glass (Disc 1) (Track 2).bin',
      'psx/Glass (Disc 1).cue'
    ])
    expect(plan.title).toBe('Set aside 1 game')
    expect(plan.bytes).toBe(plan.steps.reduce((sum, s) => sum + s.bytes, 0))
  })

  it('leaves a file in place when a game that stays also uses it, and says so', async () => {
    const plan = await planArchive(drive, ['psx/Shared A.m3u'])
    expect(plan.steps.map((s) => s.from)).toEqual(['psx/Shared A.m3u'])
    expect(plan.skipped.some((m) => m.includes('Shared.cue') && m.includes('stays where it is'))).toBe(true)
    expect(plan.skipped.some((m) => m.includes('Shared.bin') && m.includes('stays where it is'))).toBe(true)
  })

  it('moves a shared file once when every game that uses it is set aside', async () => {
    const plan = await planArchive(drive, ['psx/Shared A.m3u', 'psx/Shared B.m3u'])
    expect(plan.steps.map((s) => s.from).sort()).toEqual([
      'psx/Shared A.m3u',
      'psx/Shared B.m3u',
      'psx/Shared.bin',
      'psx/Shared.cue'
    ])
  })

  it('never plans a save file, and says why', async () => {
    const plan = await planArchive(drive, ['gba/Alpha (USA).zip', 'psx/Odd.m3u'])
    expect(plan.steps.some((s) => s.from.toLowerCase().endsWith('.srm'))).toBe(false)
    expect(plan.skipped.some((m) => m.includes('Odd.srm') && m.includes('save data'))).toBe(true)
  })

  it('reports ids that are no longer on the card', async () => {
    const plan = await planArchive(drive, ['gba/Missing (USA).zip'])
    expect(plan.steps).toEqual([])
    expect(plan.title).toBe('Set aside 0 games')
    expect(plan.skipped).toEqual(['Missing (USA).zip is no longer on the card.'])
  })

  it('plans only the first partition when ids span two games partitions', async () => {
    const second = join(root, 'EEROMS')
    await put('gba/Other (USA).zip', 'other', second)
    drive = cardWith([
      { label: 'EASYROMS', mountPath: games },
      { label: 'EEROMS', mountPath: second }
    ])
    const plan = await planArchive(drive, ['EASYROMS/gba/Alpha (USA).zip', 'EEROMS/gba/Other (USA).zip'])
    expect(plan.steps.map((s) => s.from)).toEqual(['gba/Alpha (USA).zip'])
    expect(plan.skipped.some((m) => m.includes('Other (USA).zip') && m.includes('another games partition'))).toBe(true)
  })

  it('refuses an unsafe drive with a plain reason, and apply, undo and history all refuse', async () => {
    const unsafe = { ...drive, removable: false }
    const plan = await planArchive(unsafe, ['gba/Alpha (USA).zip'])
    expect(plan.steps).toEqual([])
    expect(plan.skipped).toEqual(['Your computer does not report this as a removable drive.'])
    expect(await applyPlan(unsafe, plan)).toEqual({ status: 'failed', reason: 'other' })
    expect(await undoChange(unsafe, '20260101-100000-aaaaaa')).toEqual({ status: 'failed', reason: 'other' })
    expect(await listChanges(unsafe)).toEqual([])
  })
})

describe('apply and undo', () => {
  it('moves exactly the planned files, and nothing else on the card changes', async () => {
    const before = await treeOf()
    const plan = await planArchive(drive, ['gba/Alpha (USA).zip', 'psx/Glass (Disc 1).cue'])
    const outcome = await applyPlan(drive, plan)
    expect(outcome).toEqual({ status: 'done', changeId: plan.id, files: 4 })
    expectMoved(before, await treeOf(), plan.steps)
    const record = JSON.parse(await readFile(join(games, HISTORY, `${plan.id}.json`), 'utf8'))
    expect(record.state).toBe('done')
    expect(record.steps).toHaveLength(4)
  })

  it('applies and undoes 100 files with an identical tree, contents and times', async () => {
    for (let i = 1; i <= 100; i++) await put(`gba/Sample ${i} (USA).zip`, `sample ${i}`)
    const before = await treeOf()
    const ids = Array.from({ length: 100 }, (_, i) => `gba/Sample ${i + 1} (USA).zip`)
    const plan = await planArchive(drive, ids)
    expect(plan.steps.length).toBe(100)
    const progress: number[] = []
    const outcome = await applyPlan(drive, plan, (p) => progress.push(p.done))
    expect(outcome).toEqual({ status: 'done', changeId: plan.id, files: 100 })
    expect(progress).toEqual(Array.from({ length: 100 }, (_, i) => i + 1))
    expectMoved(before, await treeOf(), plan.steps)

    expect(await undoChange(drive, plan.id)).toEqual({ status: 'done', files: 100 })
    expect(outside(await treeOf())).toEqual(outside(before))
    await expect(readdir(join(games, ARCHIVE))).rejects.toThrow()
  })

  it('undo restores the same tree as before apply, and removes the empty archive folders', async () => {
    const before = await treeOf()
    const plan = await planArchive(drive, ['psx/Glass (Disc 1).cue'])
    await applyPlan(drive, plan)
    expect(await undoChange(drive, plan.id)).toEqual({ status: 'done', files: 3 })
    expect(outside(await treeOf())).toEqual(outside(before))
    expect((await listChanges(drive))[0]!.state).toBe('undone')
  })

  it('undo twice: the second time finds nothing to do', async () => {
    const plan = await planArchive(drive, ['gba/Beta (USA).zip'])
    await applyPlan(drive, plan)
    expect(await undoChange(drive, plan.id)).toEqual({ status: 'done', files: 1 })
    expect(await undoChange(drive, plan.id)).toEqual({ status: 'done', files: 0 })
  })

  it('refuses a file that was edited after the preview, with nothing changed', async () => {
    const plan = await planArchive(drive, ['gba/Beta (USA).zip'])
    await writeFile(join(games, 'gba', 'Beta (USA).zip'), 'a longer, edited rom')
    const before = await treeOf()
    expect(await applyPlan(drive, plan)).toEqual({ status: 'failed', reason: 'changed-since-preview' })
    expect(await treeOf()).toEqual(before)
  })

  it('refuses a file that was replaced, or removed, after the preview', async () => {
    const replaced = await planArchive(drive, ['gba/Beta (USA).zip'])
    await writeFile(join(games, 'gba', 'Beta (USA).zip'), 'x')
    expect(await applyPlan(drive, replaced)).toEqual({ status: 'failed', reason: 'changed-since-preview' })

    const removed = await planArchive(drive, ['gba/Gamma (Europe).gba'])
    await rm(join(games, 'gba', 'Gamma (Europe).gba'))
    const before = await treeOf()
    expect(await applyPlan(drive, removed)).toEqual({ status: 'failed', reason: 'changed-since-preview' })
    expect(await treeOf()).toEqual(before)
  })

  it('refuses when the destination already exists', async () => {
    const plan = await planArchive(drive, ['gba/Beta (USA).zip'])
    await put(`${ARCHIVE}/${plan.id}/gba/Beta (USA).zip`, 'already here')
    const before = await treeOf()
    expect(await applyPlan(drive, plan)).toEqual({ status: 'failed', reason: 'changed-since-preview' })
    expect(await treeOf()).toEqual(before)
  })

  it('rolls back to an identical tree when a move fails at every step index', async () => {
    const plan = await planArchive(drive, ['psx/Glass (Disc 1).cue', 'gba/Alpha (USA).zip'])
    expect(plan.steps).toHaveLength(4)
    for (let k = 0; k < plan.steps.length; k++) {
      const before = await treeOf()
      breakRenames({ atForward: k })
      const outcome = await applyPlan(drive, plan)
      hooks.rename = null
      expect(outcome).toEqual({ status: 'failed', reason: 'other' })
      // Nothing left behind: not the files, the record, or the folders we made.
      expect(await treeOf()).toEqual(before)
      expect(await listChanges(drive)).toEqual([])
    }
  })

  it('reports interrupted when a move and its rollback both fail, and undo then restores everything', async () => {
    const plan = await planArchive(drive, ['psx/Glass (Disc 1).cue', 'gba/Alpha (USA).zip'])
    const before = await treeOf()
    // Index 0 has nothing to roll back, so the interesting failures are 1 to n-1.
    for (let k = 1; k < plan.steps.length; k++) {
      const next = await planArchive(drive, ['psx/Glass (Disc 1).cue', 'gba/Alpha (USA).zip'])
      breakRenames({ atForward: k, breakRollback: true })
      const outcome = await applyPlan(drive, next)
      hooks.rename = null
      expect(outcome).toEqual({ status: 'interrupted', changeId: next.id, reason: 'other', moved: k, planned: next.steps.length })
      expect((await listChanges(drive)).find((c) => c.id === next.id)!.state).toBe('interrupted')

      expect(await undoChange(drive, next.id)).toEqual({ status: 'done', files: next.steps.length })
      expect(outside(await treeOf())).toEqual(outside(before))
      expect((await listChanges(drive)).find((c) => c.id === next.id)!.state).toBe('undone')
    }
  })

  it('counts only the files still set aside when some of them could be put back', async () => {
    const plan = await planArchive(drive, ['psx/Glass (Disc 1).cue', 'gba/Alpha (USA).zip'])
    let forward = 0
    let back = 0
    hooks.rename = async (from, to, real) => {
      if (to.includes(ARCHIVE) && forward++ === 3) throw fail('EIO')
      if (from.includes(ARCHIVE) && back++ === 0) throw fail('EIO')
      return real(from, to)
    }
    const outcome = await applyPlan(drive, plan)
    hooks.rename = null
    // Three moved, two of them came back.
    expect(outcome).toEqual({ status: 'interrupted', changeId: plan.id, reason: 'other', moved: 1, planned: 4 })
    const aside = [...(await treeOf()).keys()].map((path) => path.replaceAll('\\', '/')).filter((path) => path.includes('.rk3326-studio/archive') && /\.(zip|bin|cue)$/.test(path))
    expect(aside).toHaveLength(1)
  })

  it('refuses to write the record when the card is read-only, and moves nothing', async () => {
    const plan = await planArchive(drive, ['gba/Beta (USA).zip'])
    const before = await treeOf()
    breakRenames({ breakHistory: true, code: 'EROFS' })
    expect(await applyPlan(drive, plan)).toEqual({ status: 'failed', reason: 'read-only' })
    hooks.rename = null
    expect(await treeOf()).toEqual(before)
  })

  it('reports read-only when a move is refused part-way and cannot be put back', async () => {
    const plan = await planArchive(drive, ['psx/Glass (Disc 1).cue'])
    breakRenames({ atForward: 1, breakRollback: true, code: 'EROFS' })
    const outcome = await applyPlan(drive, plan)
    hooks.rename = null
    expect(outcome).toMatchObject({ status: 'interrupted', changeId: plan.id, reason: 'read-only' })
  })

  it('reports card-removed when the card disappears part-way; undo then says so until the card is back', async () => {
    const plan = await planArchive(drive, ['gba/Alpha (USA).zip', 'gba/Beta (USA).zip'])
    let removed = false
    const outcome = await applyPlan(drive, plan, () => {
      if (removed) return
      removed = true
      // Pull the card after the first file has moved: the whole games folder goes away.
      rmSync(games, { recursive: true, force: true })
    })
    expect(outcome.status).not.toBe('done')
    expect(outcome).toMatchObject({ status: 'interrupted', changeId: plan.id, reason: 'card-removed' })
  })

  it('if only the final "done" record write fails, the files stay moved and undo still works', async () => {
    const plan = await planArchive(drive, ['gba/Beta (USA).zip', 'gba/Gamma (Europe).gba'])
    let historyWrites = 0
    hooks.rename = async (from, to, real) => {
      if (to.includes(HISTORY) && historyWrites++ === 1) throw fail('EIO')
      return real(from, to)
    }
    const outcome = await applyPlan(drive, plan)
    hooks.rename = null
    expect(outcome).toMatchObject({ status: 'interrupted', changeId: plan.id, reason: 'other' })
    expect(await readFile(join(games, ARCHIVE, plan.id, 'gba', 'Beta (USA).zip'), 'utf8')).toBe('beta rom')
    expect((await listChanges(drive)).find((c) => c.id === plan.id)!.state).toBe('interrupted')
    expect(await undoChange(drive, plan.id)).toEqual({ status: 'done', files: 2 })
  })

  it('card removed part-way through undo is reported, and a later undo finishes the job', async () => {
    const before = outside(await treeOf())
    const plan = await planArchive(drive, ['gba/Beta (USA).zip', 'gba/Gamma (Europe).gba'])
    await applyPlan(drive, plan)
    let undoMoves = 0
    hooks.rename = async (from, to, real) => {
      if (from.includes(ARCHIVE) && !to.includes(HISTORY) && undoMoves++ === 1) {
        // The card is pulled after the first file is back: the games folder is gone for a while.
        await real(games, `${games}-away`)
        throw fail('ENXIO')
      }
      return real(from, to)
    }
    expect(await undoChange(drive, plan.id)).toEqual({ status: 'failed', reason: 'card-removed' })
    hooks.rename = null
    await realRename(`${games}-away`, games)
    expect((await listChanges(drive)).find((c) => c.id === plan.id)!.state).toBe('done')
    expect(await undoChange(drive, plan.id)).toEqual({ status: 'done', files: 2 })
    expect(outside(await treeOf())).toEqual(before)
  })

  it('card removed before apply is refused', async () => {
    const plan = await planArchive(drive, ['gba/Beta (USA).zip'])
    await rm(games, { recursive: true, force: true })
    expect(await applyPlan(drive, plan)).toEqual({ status: 'failed', reason: 'card-removed' })
  })

  it('refuses a second apply or undo while one is running', async () => {
    const plan = await planArchive(drive, ['gba/Beta (USA).zip', 'gba/Gamma (Europe).gba'])
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    let held = false
    hooks.rename = async (from, to, real) => {
      if (to.includes(ARCHIVE) && !held) {
        held = true
        await gate
      }
      return real(from, to)
    }
    const first = applyPlan(drive, plan)
    await sleep(20)
    expect(await undoChange(drive, plan.id)).toEqual({ status: 'failed', reason: 'other' })
    expect(await applyPlan(drive, plan)).toEqual({ status: 'failed', reason: 'other' })
    release()
    hooks.rename = null
    expect((await first).status).toBe('done')
    expect(await undoChange(drive, plan.id)).toEqual({ status: 'done', files: 2 })
  })

  it('undoes a change left running after a crash, wherever the crash happened', async () => {
    const before = await treeOf()
    for (let k = 0; k <= 4; k++) {
      const plan = await planArchive(drive, ['psx/Glass (Disc 1).cue', 'gba/Alpha (USA).zip'])
      await writeRawRecord(plan.id, recordBody(plan.id, plan.steps, 'running'))
      for (const s of plan.steps.slice(0, k)) {
        await mkdir(join(games, ...s.to.split('/').slice(0, -1)), { recursive: true })
        await realRename(join(games, ...s.from.split('/')), join(games, ...s.to.split('/')))
      }
      const listed = await listChanges(drive)
      expect(listed.find((c) => c.id === plan.id)!.state).toBe('interrupted')
      expect(await undoChange(drive, plan.id)).toEqual({ status: 'done', files: 4 })
      expect(outside(await treeOf())).toEqual(outside(before))
    }
  })

  it('a new file in the old place: both are left untouched and reported, and undo can run again later', async () => {
    const plan = await planArchive(drive, ['gba/Beta (USA).zip', 'gba/Gamma (Europe).gba'])
    await applyPlan(drive, plan)
    await put('gba/Beta (USA).zip', 'a new rom with the same name')
    const newCopy = await treeOf()
    const outcome = await undoChange(drive, plan.id)
    expect(outcome).toEqual({
      status: 'partial',
      files: 1,
      left: [{ path: 'gba/Beta (USA).zip', reason: 'Another file with this name is there now.' }]
    })
    const after = await treeOf()
    expect(after.get('gba/Beta (USA).zip')).toEqual(newCopy.get('gba/Beta (USA).zip'))
    expect(after.get(join(ARCHIVE, plan.id, 'gba', 'Beta (USA).zip').replace(/\\/g, '/'))).toBeDefined()
    expect((await listChanges(drive))[0]!.state).toBe('done')

    await rm(join(games, 'gba', 'Beta (USA).zip'))
    expect(await undoChange(drive, plan.id)).toEqual({ status: 'done', files: 2 })
  })

  it('reports a file removed from the archive as missing, and restores the rest', async () => {
    const plan = await planArchive(drive, ['gba/Beta (USA).zip', 'gba/Gamma (Europe).gba'])
    await applyPlan(drive, plan)
    await rm(join(games, ARCHIVE, plan.id, 'gba', 'Beta (USA).zip'))
    expect(await undoChange(drive, plan.id)).toEqual({
      status: 'partial',
      files: 1,
      left: [{ path: 'gba/Beta (USA).zip', reason: 'This file is missing from the card.' }]
    })
  })

  it('a file that changed size in the archive is left alone', async () => {
    const plan = await planArchive(drive, ['gba/Beta (USA).zip'])
    await applyPlan(drive, plan)
    const archived = join(games, ARCHIVE, plan.id, 'gba', 'Beta (USA).zip')
    await writeFile(archived, 'changed')
    expect(await undoChange(drive, plan.id)).toEqual({
      status: 'partial',
      files: 0,
      left: [{ path: 'gba/Beta (USA).zip', reason: 'This file has changed since it was set aside.' }]
    })
    expect(await readFile(archived, 'utf8')).toBe('changed')
  })

  it('an unknown or badly formed id fails without touching anything', async () => {
    const before = await treeOf()
    expect(await undoChange(drive, 'nope')).toEqual({ status: 'failed', reason: 'other' })
    expect(await undoChange(drive, '../../EASYROMS/gba/x')).toEqual({ status: 'failed', reason: 'other' })
    expect(await undoChange(drive, '20260101-100000-aaaaaa')).toEqual({ status: 'failed', reason: 'other' })
    expect(await treeOf()).toEqual(before)
  })

  it('lists changes newest first, and ignores broken or unexpected history files', async () => {
    const first = await planArchive(drive, ['gba/Beta (USA).zip'])
    await applyPlan(drive, first)
    await sleep(5)
    const second = await planArchive(drive, ['gba/Gamma (Europe).gba'])
    await applyPlan(drive, second)
    await writeRawRecord('20260101-100000-aaaaaa', '{ not json')
    await writeRawRecord('20260101-100000-bbbbbb', { ...recordBody('20260101-100000-bbbbbb', []), steps: 'nope' })
    await writeRawRecord('not-an-id', recordBody('not-an-id', []))
    const list = await listChanges(drive)
    expect(list.map((c) => c.id)).toEqual([second.id, first.id])
    expect(list[0]).toMatchObject({ files: 1, state: 'done', title: 'Set aside 1 game' })
  })

  it('never throws when the history folder is a file', async () => {
    await writeFile(join(games, STUDIO), 'not a folder')
    expect(await listChanges(drive)).toEqual([])
  })
})

describe('untrusted plans', () => {
  async function basePlan(): Promise<ChangePlan> {
    return planArchive(drive, ['gba/Beta (USA).zip'])
  }

  const cases: [string, (p: ChangePlan) => ChangePlan][] = [
    ['a parent folder', (p) => ({ ...p, steps: [{ ...p.steps[0]!, from: '../escape.zip', to: `${STUDIO}/archive/${p.id}/../escape.zip` }] })],
    ['an absolute path', (p) => ({ ...p, steps: [{ ...p.steps[0]!, from: '/etc/hosts', to: `${STUDIO}/archive/${p.id}//etc/hosts` }] })],
    ['a backslash', (p) => ({ ...p, steps: [{ ...p.steps[0]!, from: 'gba\\Beta (USA).zip', to: `${STUDIO}/archive/${p.id}/gba\\Beta (USA).zip` }] })],
    ['a drive letter', (p) => ({ ...p, steps: [{ ...p.steps[0]!, from: 'C:/Beta.zip', to: `${STUDIO}/archive/${p.id}/C:/Beta.zip` }] })],
    ['a NUL byte', (p) => ({ ...p, steps: [{ ...p.steps[0]!, from: 'gba/Beta\u0000.zip', to: `${STUDIO}/archive/${p.id}/gba/Beta\u0000.zip` }] })],
    ['an empty part', (p) => ({ ...p, steps: [{ ...p.steps[0]!, from: 'gba//Beta (USA).zip', to: `${STUDIO}/archive/${p.id}/gba//Beta (USA).zip` }] })],
    ['a dot part', (p) => ({ ...p, steps: [{ ...p.steps[0]!, from: 'gba/./Beta (USA).zip', to: `${STUDIO}/archive/${p.id}/gba/./Beta (USA).zip` }] })],
    ['a source inside the studio folder', (p) => ({ ...p, steps: [{ ...p.steps[0]!, from: `${STUDIO}/history/x.json`, to: `${STUDIO}/archive/${p.id}/${STUDIO}/history/x.json` }] })],
    ['a wrong destination', (p) => ({ ...p, steps: [{ ...p.steps[0]!, to: `${STUDIO}/archive/${p.id}/gba/Other.zip` }] })],
    ['a destination outside the archive', (p) => ({ ...p, steps: [{ ...p.steps[0]!, to: 'gba/Beta (USA).zip.moved' }] })],
    ['a save file', (p) => ({ ...p, steps: [{ from: 'gba/Alpha (USA).srm', to: `${STUDIO}/archive/${p.id}/gba/Alpha (USA).srm`, bytes: 10, modifiedMs: 0 }] })],
    ['a case-only duplicate', (p) => ({ ...p, steps: [p.steps[0]!, { ...p.steps[0]!, from: 'GBA/beta (usa).zip', to: `${STUDIO}/archive/${p.id}/GBA/beta (usa).zip` }] })],
    ['no steps', (p) => ({ ...p, steps: [] })],
    ['a bad id', (p) => ({ ...p, id: '../../x' })],
    ['an id with a folder in it', (p) => ({ ...p, id: '20260101-100000-aaaaaa/..' })],
    ['steps that are not a list', (p) => ({ ...p, steps: 'nope' as unknown as MoveStep[] })],
    ['a game list', (p) => ({ ...p, steps: [{ from: 'gba/gamelist.xml', to: `${STUDIO}/archive/${p.id}/gba/gamelist.xml`, bytes: 3, modifiedMs: 0 }] })],
    ['a negative size', (p) => ({ ...p, steps: [{ ...p.steps[0]!, bytes: -1 }] })]
  ]

  for (const [name, mutate] of cases) {
    it(`refuses a plan with ${name}, and changes nothing`, async () => {
      const plan = await basePlan()
      const before = await treeOf()
      expect(await applyPlan(drive, mutate(plan))).toEqual({ status: 'failed', reason: 'other' })
      expect(await treeOf()).toEqual(before)
      expect(await listChanges(drive)).toEqual([])
    })
  }

  it.skipIf(process.platform === 'win32')('refuses a plan whose parent folder is a symbolic link, and changes nothing', async () => {
    await symlink(join(games, 'gba'), join(games, 'linked'))
    const plan = await basePlan()
    const bad: ChangePlan = {
      ...plan,
      steps: [{ ...plan.steps[0]!, from: 'linked/Beta (USA).zip', to: `${STUDIO}/archive/${plan.id}/linked/Beta (USA).zip` }]
    }
    const before = await treeOf()
    expect(await applyPlan(drive, bad)).toEqual({ status: 'failed', reason: 'other' })
    expect(await treeOf()).toEqual(before)
  })
})

describe('untrusted records', () => {
  const id = '20260101-100000-aaaaaa'

  it('a record with an unsafe step is refused by undo, and nothing moves', async () => {
    const bad: MoveStep[] = [
      { from: 'gba/Beta (USA).zip', to: `${STUDIO}/archive/${id}/../../gba/Beta (USA).zip`, bytes: 8, modifiedMs: 0 }
    ]
    await writeRawRecord(id, recordBody(id, bad, 'done'))
    const before = await treeOf()
    expect(await undoChange(drive, id)).toEqual({ status: 'failed', reason: 'other' })
    expect(await treeOf()).toEqual(before)
  })

  it('a record that writes its files over the games folder is refused', async () => {
    const bad: MoveStep[] = [
      { from: 'gba/Beta (USA).zip', to: `${STUDIO}/archive/${id}/gba/Beta (USA).zip`, bytes: 8, modifiedMs: 0 },
      { from: 'gba/beta (usa).zip', to: `${STUDIO}/archive/${id}/gba/BETA (USA).zip`, bytes: 8, modifiedMs: 0 }
    ]
    await writeRawRecord(id, recordBody(id, bad, 'done'))
    const before = await treeOf()
    expect(await undoChange(drive, id)).toEqual({ status: 'failed', reason: 'other' })
    expect(await treeOf()).toEqual(before)
  })

  it('a record whose id does not match its file name is refused', async () => {
    await writeRawRecord(id, recordBody('20260101-100000-bbbbbb', [], 'done'))
    expect(await undoChange(drive, id)).toEqual({ status: 'failed', reason: 'other' })
  })

  it('a record that would move a file onto an existing one leaves both files alone', async () => {
    await put(`${ARCHIVE}/${id}/gba/Beta (USA).zip`, 'stored copy')
    const steps: MoveStep[] = [
      { from: 'gba/Beta (USA).zip', to: `${STUDIO}/archive/${id}/gba/Beta (USA).zip`, bytes: 'stored copy'.length, modifiedMs: 0 }
    ]
    await writeRawRecord(id, recordBody(id, steps, 'done'))
    const before = await treeOf()
    expect(await undoChange(drive, id)).toEqual({
      status: 'partial',
      files: 0,
      left: [{ path: 'gba/Beta (USA).zip', reason: 'Another file with this name is there now.' }]
    })
    expect(await treeOf()).toEqual(before)
  })

  it.skipIf(process.platform === 'win32')('an archive folder that is a link is never followed by undo', async () => {
    const outside = join(root, 'outside')
    await mkdir(outside, { recursive: true })
    await writeFile(join(outside, 'Beta (USA).zip'), 'outside copy')
    await mkdir(join(games, STUDIO), { recursive: true })
    await symlink(outside, join(games, ARCHIVE))
    const steps: MoveStep[] = [
      { from: 'gba/Beta (USA).zip', to: `${STUDIO}/archive/${id}/gba/Beta (USA).zip`, bytes: 12, modifiedMs: 0 }
    ]
    await writeRawRecord(id, recordBody(id, steps, 'done'))
    const before = await treeOf()
    expect(await undoChange(drive, id)).toEqual({
      status: 'partial',
      files: 0,
      left: [{ path: 'gba/Beta (USA).zip', reason: "This file couldn't be moved." }]
    })
    expect(await treeOf()).toEqual(before)
    expect(await readFile(join(outside, 'Beta (USA).zip'), 'utf8')).toBe('outside copy')
  })
})

describe('the studio folder is never treated as games or saves', () => {
  it('listing, library and backup ignore the archive', async () => {
    const plan = await planArchive(drive, ['gba/Beta (USA).zip'])
    await applyPlan(drive, plan)
    await put(`${ARCHIVE}/${plan.id}/gba/Hidden.srm`, 'hidden save')
    await put(`${ARCHIVE}/${plan.id}/gba/Hidden.zip`, 'hidden game')
    const listing = await listGamesIn(games, { titles: false })
    expect(listing.games.some((g) => g.id.includes(STUDIO) || g.fileName === 'Hidden.zip')).toBe(false)
    const library = await readLibrary(drive)
    expect(library.games.some((g) => g.id.includes(STUDIO) || g.fileName === 'Hidden.zip')).toBe(false)
    // Two saves on the fixture card: Alpha's and Odd's. The one in the archive is not counted.
    expect((await planBackup(drive)).saves.files).toBe(2)
  })
})

describe('plain files set aside by path', () => {
  it('sets chosen plain files aside, lists them with their reason, and puts them back exactly', async () => {
    await put('gba/images/Old Game-image.png', 'old picture')
    await put('gba/videos/Old Game-video.mp4', 'old video')
    const before = await treeOf()
    const plan = await planFiles(drive, ['gba/images/Old Game-image.png', 'gba/videos/Old Game-video.mp4'], 'Set aside 2 unused pictures and videos')
    expect(plan.title).toBe('Set aside 2 unused pictures and videos')
    expect(plan.skipped).toEqual([])
    expect(plan.steps.map((s) => s.from)).toEqual(['gba/images/Old Game-image.png', 'gba/videos/Old Game-video.mp4'])

    const outcome = await applyPlan(drive, plan)
    expect(outcome).toEqual({ status: 'done', changeId: plan.id, files: 2 })
    expectMoved(before, await treeOf(), plan.steps)
    const [record] = await listChanges(drive)
    expect(record).toEqual({
      id: plan.id,
      title: 'Set aside 2 unused pictures and videos',
      created: expect.any(String),
      files: 2,
      bytes: 'old picture'.length + 'old video'.length,
      state: 'done',
      freeable: true
    })
    expect(record).not.toHaveProperty('removes')

    expect(await undoChange(drive, plan.id)).toEqual({ status: 'done', files: 2 })
    expect(outside(await treeOf())).toEqual(outside(before))
    expect((await listChanges(drive))[0]!.state).toBe('undone')
  })

  it('leaves saves, game lists, BIOS files, themes, studio folders, save folders, links and folders where they are, and says why', async () => {
    await put('gba/gamelist.xml', '<gameList/>')
    await put('psx/scph5501.bin', 'bios')
    await put('bios/anything.bin', 'bios folder')
    await put('themes/retro/theme.xml', 'theme')
    await put('.rk3326-studio/notes.txt', 'mine')
    await put('rk3326-studio/repairs.txt', 'ledger')
    await put('gba/savedata/slot.dat', 'save')
    await put('gba/images/Keep-image.png', 'picture')
    const before = await treeOf()
    const plan = await planFiles(
      drive,
      [
        'gba/Alpha (USA).srm',
        'gba/gamelist.xml',
        'psx/scph5501.bin',
        'bios/anything.bin',
        'themes/retro/theme.xml',
        '.rk3326-studio/notes.txt',
        'rk3326-studio/repairs.txt',
        'gba/savedata/slot.dat',
        'gba',
        'gba/missing.png',
        'gba/images/Keep-image.png'
      ],
      'Set aside one picture'
    )
    expect(plan.steps.map((s) => s.from)).toEqual(['gba/images/Keep-image.png'])
    expect(plan.skipped).toEqual([
      'Alpha (USA).srm is save data or a game list, so it stays where it is.',
      'gamelist.xml is save data or a game list, so it stays where it is.',
      'scph5501.bin is a BIOS file, so it stays where it is.',
      'anything.bin is in a folder this app never moves, so it stays where it is.',
      'theme.xml is in a folder this app never moves, so it stays where it is.',
      'notes.txt is in a folder this app never moves, so it stays where it is.',
      'repairs.txt is in a folder this app never moves, so it stays where it is.',
      'slot.dat is in a folder this app never moves, so it stays where it is.',
      'gba is not a plain file, so it stays where it is.',
      'missing.png is no longer on the card.'
    ])
    expect(await applyPlan(drive, plan)).toEqual({ status: 'done', changeId: plan.id, files: 1 })
    expectMoved(outside(before), await treeOf(), plan.steps)
  })

  it('asks for a file that is not on the card, and a plan with nothing usable, and changes nothing', async () => {
    const before = await treeOf()
    const plan = await planFiles(drive, ['gba/none.png', '../outside.png', 7 as unknown as string], 'Nothing here')
    expect(plan.steps).toEqual([])
    expect(plan.skipped).toEqual([
      "outside.png has a name this app can't move safely, so it stays where it is.",
      'A file was not recognised, so it was left out.',
      'none.png is no longer on the card.'
    ])
    expect(await applyPlan(drive, plan)).toEqual({ status: 'failed', reason: 'other' })
    expect(await planFiles(drive, [], 'Nothing')).toMatchObject({ steps: [], skipped: ['No files were chosen.'] })
    expect(await treeOf()).toEqual(before)
  })

  it('never sets aside a link, to a file or to a folder', async () => {
    await put('gba/images/Real-image.png', 'real')
    await put('gba/real-folder/inside.png', 'inside')
    try {
      await symlink(join(games, 'gba/images/Real-image.png'), join(games, 'gba/images/Link-image.png'))
      await symlink(join(games, 'gba/real-folder'), join(games, 'gba/linked-folder'))
    } catch {
      return // this system gives no rights to make links
    }
    const plan = await planFiles(drive, ['gba/images/Link-image.png', 'gba/linked-folder/inside.png'], 'Links')
    expect(plan.steps).toEqual([])
    expect(plan.skipped).toEqual([
      'Link-image.png is not a plain file, so it stays where it is.',
      "inside.png couldn't be checked, so it stays where it is."
    ])
    expect((await lstat(join(games, 'gba/images/Link-image.png'))).isSymbolicLink()).toBe(true)
  })

  it('refuses the whole plan when a file changed after the preview, and changes nothing', async () => {
    await put('gba/images/Changed-image.png', 'before')
    const plan = await planFiles(drive, ['gba/images/Changed-image.png'], 'Changed')
    const before = await treeOf()
    await writeFile(join(games, 'gba/images/Changed-image.png'), 'a much longer picture now')
    const changed = await treeOf()
    expect(await applyPlan(drive, plan)).toEqual({ status: 'failed', reason: 'changed-since-preview' })
    expect(await treeOf()).toEqual(changed)
    expect(before.get('gba/images/Changed-image.png')).not.toEqual(changed.get('gba/images/Changed-image.png'))
  })

  it('works with two games partitions, using the label first as game ids do', async () => {
    const second = join(root, 'EEROMS')
    await mkdir(join(second, 'gba/images'), { recursive: true })
    await writeFile(join(second, 'gba/images/Other-image.png'), 'other picture')
    drive = cardWith([
      { label: 'EASYROMS', mountPath: games },
      { label: 'EEROMS', mountPath: second }
    ])
    const plan = await planFiles(drive, ['EEROMS/gba/images/Other-image.png', 'EASYROMS/gba/Beta (USA).zip'], 'Second card')
    expect(plan.steps.map((s) => s.from)).toEqual(['gba/images/Other-image.png'])
    expect(plan.skipped).toEqual(['Beta (USA).zip is on another games partition, so it is not in this change.'])
    expect(await applyPlan(drive, plan)).toEqual({ status: 'done', changeId: plan.id, files: 1 })
    expect(await readFile(join(second, plan.steps[0]!.to), 'utf8')).toBe('other picture')
    expect(await readFile(join(games, 'gba/Beta (USA).zip'), 'utf8')).toBe('beta rom')
  })
})

describe('small text files added', () => {
  const exists = (path: string) => lstat(path).then(() => true, () => false)

  it('writes new text files and the folders they need, and undo removes them and those folders again', async () => {
    const before = await treeOf()
    const outcome = await applyNewFiles(
      drive,
      [
        { path: 'gba/notes/readme.txt', text: 'Hello\n' },
        { path: 'gba/notes/deeper/list.md', text: '# List\n' }
      ],
      'Add two notes'
    )
    expect(outcome).toEqual({ status: 'done', changeId: expect.any(String), files: 2 })
    const id = (outcome as { changeId: string }).changeId
    expect(await readFile(join(games, 'gba/notes/readme.txt'), 'utf8')).toBe('Hello\n')
    expect(await readFile(join(games, 'gba/notes/deeper/list.md'), 'utf8')).toBe('# List\n')
    expect(await listChanges(drive)).toEqual([
      {
        id,
        title: 'Add two notes',
        created: expect.any(String),
        files: 2,
        bytes: Buffer.byteLength('Hello\n') + Buffer.byteLength('# List\n'),
        state: 'done',
        removes: true,
        freeable: false
      }
    ])

    expect(await undoChange(drive, id)).toEqual({ status: 'done', files: 2 })
    expect(outside(await treeOf())).toEqual(outside(before))
    expect(await exists(join(games, 'gba/notes'))).toBe(false)
    expect((await listChanges(drive))[0]!.state).toBe('undone')
    expect(await undoChange(drive, id)).toEqual({ status: 'done', files: 0 })
  })

  it('refuses any path that is not a small text file, or is in a place this app never writes, and writes nothing', async () => {
    const before = await treeOf()
    const paths = [
      '../escape.txt',
      'gba/Alpha (USA).zip',
      'gba/Alpha (USA).srm',
      'gba/notes.xml',
      'bios/new.txt',
      'themes/new.txt',
      '.rk3326-studio/new.txt',
      'rk3326-studio/new.txt',
      'gba/savedata/new.txt',
      'gba/gamelist.xml'
    ]
    for (const path of paths) {
      expect(await applyNewFiles(drive, [{ path, text: 'x' }], 'Refused')).toEqual({ status: 'failed', reason: 'other' })
    }
    expect(await treeOf()).toEqual(before)
  })

  it('refuses a file that already exists, and refuses bad lists, duplicates and oversize text', async () => {
    await put('gba/readme.txt', 'already here')
    const before = await treeOf()
    expect(await applyNewFiles(drive, [{ path: 'gba/readme.txt', text: 'new' }], 'Over it')).toEqual({
      status: 'failed',
      reason: 'changed-since-preview'
    })
    expect(await applyNewFiles(drive, [], 'Nothing')).toEqual({ status: 'failed', reason: 'other' })
    expect(
      await applyNewFiles(drive, [{ path: 'a.txt', text: '1' }, { path: 'A.txt', text: '2' }], 'Twice')
    ).toEqual({ status: 'failed', reason: 'other' })
    expect(await applyNewFiles(drive, [{ path: 'big.txt', text: 'x'.repeat(64 * 1024 + 1) }], 'Big')).toEqual({
      status: 'failed',
      reason: 'other'
    })
    expect(await readFile(join(games, 'gba/readme.txt'), 'utf8')).toBe('already here')
    expect(await treeOf()).toEqual(before)
  })

  it('refuses to add anything when the card has two games partitions', async () => {
    await mkdir(join(root, 'EEROMS'), { recursive: true })
    drive = cardWith([
      { label: 'EASYROMS', mountPath: games },
      { label: 'EEROMS', mountPath: join(root, 'EEROMS') }
    ])
    const before = await treeOf()
    expect(await applyNewFiles(drive, [{ path: 'note.txt', text: 'x' }], 'Two cards')).toEqual({ status: 'failed', reason: 'other' })
    expect(await treeOf()).toEqual(before)
  })

  it('when a write fails part way, takes back what it wrote and leaves no folder or record behind', async () => {
    const before = await treeOf()
    hooks.rename = (from, to, real) => (to.endsWith('second.txt') ? Promise.reject(fail('EIO')) : real(from, to))
    const outcome = await applyNewFiles(
      drive,
      [
        { path: 'gba/notes/first.txt', text: '1' },
        { path: 'gba/notes/second.txt', text: '2' }
      ],
      'Two notes'
    )
    hooks.rename = null
    expect(outcome).toEqual({ status: 'failed', reason: 'other' })
    expect(await treeOf()).toEqual(before)
    expect(await listChanges(drive)).toEqual([])
  })

  it('undo leaves an edited file alone, removes the rest, and says which file it left', async () => {
    const outcome = await applyNewFiles(
      drive,
      [
        { path: 'gba/notes/a.txt', text: 'A' },
        { path: 'gba/notes/b.txt', text: 'B' }
      ],
      'Two'
    )
    const id = (outcome as { changeId: string }).changeId
    await writeFile(join(games, 'gba/notes/a.txt'), 'edited by someone')
    expect(await undoChange(drive, id)).toEqual({
      status: 'partial',
      files: 1,
      left: [{ path: 'gba/notes/a.txt', reason: 'This file has changed since it was added, so it was left alone.' }]
    })
    expect(await readFile(join(games, 'gba/notes/a.txt'), 'utf8')).toBe('edited by someone')
    expect(await exists(join(games, 'gba/notes/b.txt'))).toBe(false)
    expect((await listChanges(drive))[0]!.state).toBe('done')
  })
})

describe('apply refuses another card', () => {
  const withVolume = (d: Drive, volumeId: string): Drive => ({
    ...d,
    partitions: d.partitions.map((p) => ({ ...p, volumeId }))
  })

  it('refuses a preview applied to another card in the same slot, with its own reason, and changes nothing', async () => {
    const seen = withVolume(drive, 'vol-seen')
    const plan = await planArchive(seen, ['gba/Alpha (USA).zip'])
    const before = await treeOf()
    const outcome = await applyPlan(withVolume(drive, 'vol-other'), plan)
    expect(outcome).toEqual({ status: 'failed', reason: 'other-card' })
    expect(await treeOf()).toEqual(before)
  })

  it('applies the preview to the card it was made on', async () => {
    const seen = withVolume(drive, 'vol-seen')
    const plan = await planArchive(seen, ['gba/Alpha (USA).zip'])
    const outcome = await applyPlan(withVolume(drive, 'vol-seen'), plan)
    expect(outcome.status).toBe('done')
  })
})
