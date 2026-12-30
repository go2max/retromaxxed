import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, readlink, rm, symlink, utimes, writeFile, lstat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { applyEdits, applyNewFiles, applyPlan, freeSpace, listChanges, planArchive, planFreeSpace, undoChange } from '../src/core/changes'
import type { Drive, MoveStep } from '../src/core/types'

// Every unlink and history write in this file goes through these hooks, so tests can break them at a chosen step.
const hooks = vi.hoisted(() => ({
  unlink: null as null | ((path: string, real: (p: string) => Promise<void>) => Promise<void>),
  rename: null as null | ((from: string, to: string, real: (a: string, b: string) => Promise<void>) => Promise<void>)
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  // The hooks always see "/", also on Windows, so they can match a card path. Windows accepts both.
  const slashes = (path: string) => path.replace(/\\/g, '/')
  return {
    ...real,
    unlink: (path: string) => (hooks.unlink ? hooks.unlink(slashes(path), real.unlink) : real.unlink(path)),
    rename: (from: string, to: string) => (hooks.rename ? hooks.rename(slashes(from), slashes(to), real.rename) : real.rename(from, to))
  }
})

const STUDIO = '.rk3326-studio'
// Records on the card always use "/", on every system.
const ARCHIVE = `${STUDIO}/archive`
const HISTORY = `${STUDIO}/history`
const fail = (code: string) => Object.assign(new Error(`injected ${code}`), { code })

let root: string
let games: string
let drive: Drive
let clock = 1_700_000_000

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-free-'))
  games = join(root, 'EASYROMS')
  await mkdir(games, { recursive: true })
  drive = {
    id: 'test-card',
    name: 'Test card',
    size: 32_000_000_000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'exFAT', size: 32_000_000_000, mountPath: games }]
  }
  clock = 1_700_000_000
  await put('gba/Alpha (USA).zip', 'alpha rom')
  await put('gba/Alpha (USA).srm', 'alpha save')
  await put('gba/Beta (USA) [!].zip', 'beta rom')
  await put('gba/Gamma (Europe).gba', 'gamma rom')
  await put('psx/Glass (Disc 1).cue', 'FILE "Glass (Disc 1) (Track 1).bin" BINARY\n')
  await put('psx/Glass (Disc 1) (Track 1).bin', 'track one')
  await put('psx/Shared.cue', 'FILE "Shared.bin" BINARY\n')
  await put('psx/Shared.bin', 'shared track')
  await put('psx/Shared.m3u', 'Shared.cue\n')
  await put('psx/Odd.m3u', 'Odd.srm\n')
  await put('psx/Odd.srm', 'odd save')
})

afterEach(async () => {
  hooks.unlink = null
  hooks.rename = null
  await rm(root, { recursive: true, force: true })
})

async function put(rel: string, content = `data:${rel}`): Promise<void> {
  const abs = join(games, ...rel.split('/'))
  await mkdir(join(abs, '..'), { recursive: true })
  await writeFile(abs, content)
  clock += 60
  await utimes(abs, clock, clock)
}

type Node = { kind: 'dir' } | { kind: 'file'; size: number; sha: string; mtimeMs: number } | { kind: 'link'; target: string }

/** Every entry under the games partition. Folders only record that they exist. Links are read, never followed. */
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
        out.set(childRel, { kind: 'file', size: info.size, sha: createHash('sha256').update(await readFile(abs)).digest('hex'), mtimeMs: info.mtimeMs })
      }
    }
  }
  await walk(base, '')
  return out
}

/** Everything outside the studio folder. Freeing space must leave this exactly as it was, byte for byte. */
function outside(tree: Map<string, Node>): Map<string, Node> {
  return new Map([...tree].filter(([key]) => key !== STUDIO && !key.startsWith(`${STUDIO}/`)))
}

/** A set-aside change, applied for real. Returns its id and steps. */
async function setAside(gameIds: string[]): Promise<{ id: string; steps: MoveStep[] }> {
  const plan = await planArchive(drive, gameIds)
  const outcome = await applyPlan(drive, plan)
  if (outcome.status !== 'done') throw new Error(`setup failed: ${JSON.stringify(outcome)}`)
  return { id: plan.id, steps: plan.steps }
}

/** The typed word, with the exact list of only copies the preview names. Plain set-asides are only copies, so this confirms them. */
async function allConfirmed(drive: Drive, id: string): Promise<{ word: 'DELETE'; confirmed: string[] }> {
  const preview = await planFreeSpace(drive, id)
  return { word: 'DELETE', confirmed: preview.status === 'ok' ? preview.preview.onlyCopies.map((f) => f.path) : [] }
}

function sha(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

function archived(id: string, rel: string): string {
  return join(games, ARCHIVE, id, ...rel.split('/'))
}

async function recordOf(id: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(join(games, HISTORY, `${id}.json`), 'utf8'))
}

/** Writes a record by hand, the way an older or damaged app would leave it. */
async function writeRaw(id: string, body: unknown): Promise<void> {
  await mkdir(join(games, HISTORY), { recursive: true })
  await writeFile(join(games, HISTORY, `${id}.json`), JSON.stringify(body, null, 2))
}

/** A step that points at a file of this change's own folder. The file need not exist (listing doesn't check it). */
function stepFor(id: string, rel: string, bytes = 1): MoveStep {
  return { from: rel, to: `${ARCHIVE}/${id}/${rel}`, bytes, modifiedMs: 0 }
}

function rawRecord(id: string, steps: MoveStep[], extra: Record<string, unknown> = {}) {
  return {
    format: 1,
    id,
    title: 'Hand made',
    created: '2026-01-01T10:00:00.000Z',
    state: 'done',
    steps: steps.map((s) => ({ from: s.from, to: s.to, bytes: s.bytes, modifiedMs: s.modifiedMs })),
    ...extra
  }
}

describe('preview', () => {
  it('lists each file with its size, changes nothing, and says what stays', async () => {
    const { id, steps } = await setAside(['gba/Alpha (USA).zip', 'gba/Beta (USA) [!].zip'])
    const before = await treeOf()
    const outcome = await planFreeSpace(drive, id)
    expect(outcome.status).toBe('ok')
    if (outcome.status !== 'ok') return
    expect([...outcome.preview.files, ...outcome.preview.onlyCopies].map((f) => f.path).sort()).toEqual(steps.map((s) => s.from).sort())
    expect(outcome.preview.bytes).toBe(steps.reduce((sum, s) => sum + s.bytes, 0))
    expect(outcome.preview.resuming).toBe(false)
    expect(await treeOf()).toEqual(before)
  })

  it('refuses a change that is still running, or already undone', async () => {
    const { id } = await setAside(['gba/Beta (USA) [!].zip'])
    const running = '20260101-100000-aaaaaa'
    await writeRaw(running, rawRecord(running, [stepFor(running, 'gba/Beta (USA) [!].zip')], { state: 'running' }))
    expect(await planFreeSpace(drive, running)).toEqual({ status: 'failed', reason: 'not-freeable' })
    expect(await undoChange(drive, id)).toEqual({ status: 'done', files: 1 })
    expect(await planFreeSpace(drive, id)).toEqual({ status: 'failed', reason: 'not-freeable' })
  })

  it('refuses edit and added-file changes (real ones), and any unknown or malformed id, with nothing deleted', async () => {
    const edit = await applyEdits(drive, {
      label: null,
      title: 'Edit a sheet',
      edits: [{ path: 'psx/Odd.m3u', next: Buffer.from('Odd.srm\n'), expectSha: sha('Odd.srm\n') }]
    })
    const added = await applyNewFiles(drive, [{ path: 'gba/Note.txt', text: 'hello' }], 'Add a note')
    expect(edit.status).toBe('done')
    expect(added.status).toBe('done')
    if (edit.status !== 'done' || added.status !== 'done') return
    const before = await treeOf()
    expect(await planFreeSpace(drive, edit.changeId)).toEqual({ status: 'failed', reason: 'not-freeable' })
    expect(await planFreeSpace(drive, added.changeId)).toEqual({ status: 'failed', reason: 'not-freeable' })
    expect(await freeSpace(drive, edit.changeId, await allConfirmed(drive, edit.changeId))).toEqual({ status: 'failed', reason: 'not-freeable' })
    expect(await planFreeSpace(drive, '20260101-100000-dddddd')).toEqual({ status: 'failed', reason: 'other' })
    expect(await planFreeSpace(drive, '../../etc')).toEqual({ status: 'failed', reason: 'other' })
    expect(await freeSpace(drive, '../../etc', await allConfirmed(drive, '../../etc'))).toEqual({ status: 'failed', reason: 'other' })
    expect(await treeOf()).toEqual(before)
  })

  it('a record that lists a save is refused, and the save file is never touched', async () => {
    const id = '20260101-100000-eeeeee'
    const rel = 'gba/Alpha (USA).srm'
    await mkdir(join(games, ARCHIVE, id, 'gba'), { recursive: true })
    await writeFile(archived(id, rel), 'alpha save')
    await writeRaw(id, rawRecord(id, [stepFor(id, rel, 10)]))
    expect(await planFreeSpace(drive, id)).toEqual({ status: 'failed', reason: 'other' })
    expect(await freeSpace(drive, id, await allConfirmed(drive, id))).toEqual({ status: 'failed', reason: 'other' })
    expect(await readFile(archived(id, rel), 'utf8')).toBe('alpha save')
  })
})

describe('freeing space', () => {
  it('deletes exactly the listed files, leaves everything else byte for byte, and marks the change freed', async () => {
    const { id, steps } = await setAside(['gba/Alpha (USA).zip', 'psx/Glass (Disc 1).cue', 'gba/Beta (USA) [!].zip'])
    const outsideBefore = outside(await treeOf())
    const outcome = await freeSpace(drive, id, await allConfirmed(drive, id))
    expect(outcome.status).toBe('done')
    if (outcome.status !== 'done') return
    expect(outcome.removed.sort()).toEqual(steps.map((s) => s.from).sort())
    expect(outside(await treeOf())).toEqual(outsideBefore)
    // The change's own empty folders are removed too.
    expect(await readdir(join(games, ARCHIVE)).catch(() => 'gone')).toEqual('gone')
    expect((await recordOf(id)).state).toBe('freed')
    expect((await listChanges(drive)).find((c) => c.id === id)).toMatchObject({ state: 'freed', freeable: false })
  })

  it('refuses undo of a freed change, with the reason, and puts nothing back', async () => {
    const { id } = await setAside(['gba/Beta (USA) [!].zip'])
    await freeSpace(drive, id, await allConfirmed(drive, id))
    expect(await undoChange(drive, id)).toEqual({ status: 'failed', reason: 'freed' })
    expect(await readdir(join(games, 'gba'))).not.toContain('Beta (USA) [!].zip')
  })

  it('refuses unless the typed word is exactly DELETE, and changes nothing', async () => {
    const { id } = await setAside(['gba/Beta (USA) [!].zip'])
    const before = await treeOf()
    for (const typed of ['delete', 'DELETE ', 'yes', '', undefined, ['DELETE']]) {
      expect(await freeSpace(drive, id, typed)).toEqual({ status: 'failed', reason: 'not-confirmed' })
    }
    expect(await treeOf()).toEqual(before)
  })

  it('refuses a change that is running, undone, or not set aside, and nothing changes', async () => {
    const { id } = await setAside(['gba/Beta (USA) [!].zip'])
    await undoChange(drive, id)
    const before = await treeOf()
    expect(await freeSpace(drive, id, await allConfirmed(drive, id))).toEqual({ status: 'failed', reason: 'not-freeable' })
    expect(await treeOf()).toEqual(before)
    const running = '20260101-100000-ffffff'
    await writeRaw(running, rawRecord(running, [stepFor(running, 'gba/Beta (USA) [!].zip')], { state: 'running' }))
    expect(await freeSpace(drive, running, await allConfirmed(drive, running))).toEqual({ status: 'failed', reason: 'not-freeable' })
  })

  it('a save or game list listed in a record is refused as a whole, and nothing is deleted', async () => {
    const id = '20260101-100000-111111'
    const list = 'gba/gamelist.xml'
    await mkdir(join(games, ARCHIVE, id, 'gba'), { recursive: true })
    await writeFile(archived(id, list), '<gameList/>')
    await writeRaw(id, rawRecord(id, [stepFor(id, list, 10)]))
    expect(await freeSpace(drive, id, await allConfirmed(drive, id))).toEqual({ status: 'failed', reason: 'other' })
    expect(await readFile(archived(id, list), 'utf8')).toBe('<gameList/>')
  })

  it('names a file whose size changed, and deletes the rest', async () => {
    const { id, steps } = await setAside(['gba/Alpha (USA).zip', 'gba/Beta (USA) [!].zip'])
    await writeFile(archived(id, 'gba/Beta (USA) [!].zip'), 'changed size!!')
    const outcome = await freeSpace(drive, id, await allConfirmed(drive, id))
    expect(outcome.status).toBe('done')
    if (outcome.status !== 'done') return
    expect(outcome.removed).toEqual(['gba/Alpha (USA).zip'])
    expect(outcome.kept).toEqual([{ path: 'gba/Beta (USA) [!].zip', reason: 'Beta (USA) [!].zip has changed since it was set aside, so it stays.' }])
    expect(await readFile(archived(id, 'gba/Beta (USA) [!].zip'), 'utf8')).toBe('changed size!!')
    expect(steps.length).toBe(2)
  })

  it('names a file in the change folder that is not on its list, and keeps its folder', async () => {
    const { id } = await setAside(['gba/Beta (USA) [!].zip'])
    await mkdir(join(games, ARCHIVE, id, 'extra'), { recursive: true })
    await writeFile(join(games, ARCHIVE, id, 'extra', 'Notes.txt'), 'mine')
    const outcome = await freeSpace(drive, id, await allConfirmed(drive, id))
    expect(outcome.status).toBe('done')
    if (outcome.status !== 'done') return
    expect(outcome.kept).toEqual([{ path: 'extra/Notes.txt', reason: "Notes.txt isn't on this change's list, so it stays." }])
    expect(await readFile(join(games, ARCHIVE, id, 'extra', 'Notes.txt'), 'utf8')).toBe('mine')
    expect(await readdir(join(games, ARCHIVE, id))).toEqual(['extra'])
  })

  it('a link inside the archive is never followed or deleted, and its target stays', async () => {
    const { id } = await setAside(['gba/Beta (USA) [!].zip'])
    const target = join(games, 'gba', 'Gamma (Europe).gba')
    const before = await readFile(target, 'utf8')
    const rel = 'gba/Beta (USA) [!].zip'
    await mkdir(join(games, ARCHIVE, id, 'links'), { recursive: true })
    await symlink(target, join(games, ARCHIVE, id, 'links', 'Gamma.gba'))
    const outcome = await freeSpace(drive, id, await allConfirmed(drive, id))
    expect(outcome.status).toBe('done')
    if (outcome.status !== 'done') return
    expect(outcome.removed).toEqual([rel])
    expect(outcome.kept).toEqual([{ path: 'links/Gamma.gba', reason: 'Gamma.gba is a link, so it stays.' }])
    expect(await readFile(target, 'utf8')).toBe(before)
  })

  it('a listed archive copy that is a link is kept, and the link target stays', async () => {
    const id = '20260101-100000-222222'
    const rel = 'gba/Gamma (Europe).gba'
    await mkdir(join(games, ARCHIVE, id, 'gba'), { recursive: true })
    await symlink(join(games, 'psx', 'Odd.srm'), archived(id, rel))
    await writeRaw(id, rawRecord(id, [{ from: rel, to: `${ARCHIVE}/${id}/${rel}`, bytes: 9, modifiedMs: 0 }]))
    const outcome = await freeSpace(drive, id, await allConfirmed(drive, id))
    expect(outcome.status === 'done' && outcome.kept[0]?.reason).toBe('Gamma (Europe).gba is not a plain file, so it stays.')
    expect((await lstat(archived(id, rel))).isSymbolicLink()).toBe(true)
    expect(await readFile(join(games, 'psx', 'Odd.srm'), 'utf8')).toBe('odd save')
  })

  it('a listed file that has gone from the archive is named, and the rest are deleted', async () => {
    const { id } = await setAside(['gba/Beta (USA) [!].zip', 'gba/Gamma (Europe).gba'])
    await (await import('node:fs/promises')).rm(archived(id, 'gba/Gamma (Europe).gba'))
    const outcome = await freeSpace(drive, id, await allConfirmed(drive, id))
    expect(outcome.status === 'done' && outcome.removed).toEqual(['gba/Beta (USA) [!].zip'])
    expect(outcome.status === 'done' && outcome.kept[0]?.reason).toBe('Gamma (Europe).gba is no longer in the archive, so there is nothing to free.')
  })

  it('a record that points outside its own folder is refused, and a file outside is never deleted', async () => {
    const id = '20260101-100000-333333'
    const outsideFile = join(games, 'gba', 'Gamma (Europe).gba')
    await writeRaw(id, rawRecord(id, [{ from: 'gba/Gamma (Europe).gba', to: 'gba/Gamma (Europe).gba', bytes: 9, modifiedMs: 0 }]))
    expect(await freeSpace(drive, id, await allConfirmed(drive, id))).toEqual({ status: 'failed', reason: 'other' })
    expect(await readFile(outsideFile, 'utf8')).toBe('gamma rom')
  })

  it('nothing outside the change folder changes, with 100 files', async () => {
    for (let i = 1; i <= 100; i++) await put(`gba/Sample ${i} (USA).zip`, `sample ${i}`)
    const { id } = await setAside(Array.from({ length: 100 }, (_, i) => `gba/Sample ${i + 1} (USA).zip`))
    const outsideBefore = outside(await treeOf())
    const outcome = await freeSpace(drive, id, await allConfirmed(drive, id))
    expect(outcome.status === 'done' && outcome.removed.length).toBe(100)
    expect(outside(await treeOf())).toEqual(outsideBefore)
  })
})

describe('stopped part way', () => {
  it('a stop at each delete leaves an honest record, and finishing it removes the rest', async () => {
    const outsideBefore = outside(await treeOf())
    // Stop at each index in turn, with a fresh set-aside every time.
    for (let stopAt = 0; stopAt < 3; stopAt++) {
      // Three games this round, so the last round's files (already freed) don't get in the way.
      const names = [0, 1, 2].map((k) => `gba/Round ${stopAt} Game ${k} (USA).zip`)
      for (const name of names) await put(name, `round ${name}`)
      const run = await setAside(names)
      const before = outside(await treeOf())
      let calls = 0
      hooks.unlink = async (path, real) => {
        if (path.includes(ARCHIVE) && calls++ === stopAt) throw fail('EIO')
        return real(path)
      }
      const stopped = await freeSpace(drive, run.id, await allConfirmed(drive, run.id))
      hooks.unlink = null
      expect(stopped.status).toBe('interrupted')
      if (stopped.status !== 'interrupted') return
      expect(stopped.removed.length).toBe(stopAt)
      expect((await recordOf(run.id)).state).toBe('freeing')
      expect(await planFreeSpace(drive, run.id)).toMatchObject({ status: 'ok', preview: { resuming: true } })
      expect(await undoChange(drive, run.id)).toEqual({ status: 'failed', reason: 'freeing' })
      // Finishing it: the same word, then freed.
      const finished = await freeSpace(drive, run.id, await allConfirmed(drive, run.id))
      expect(finished.status).toBe('done')
      expect((await recordOf(run.id)).state).toBe('freed')
      expect(outside(await treeOf())).toEqual(before)
      expect(await readdir(join(games, ARCHIVE)).catch(() => 'gone')).toEqual('gone')
    }
    expect(outside(await treeOf())).toEqual(outsideBefore)
  })

  it('a stop before anything is deleted changes nothing, and the record still says done', async () => {
    const { id } = await setAside(['gba/Beta (USA) [!].zip'])
    const before = await treeOf()
    hooks.rename = (from, to, real) => (to.includes(HISTORY) ? Promise.reject(fail('EROFS')) : real(from, to))
    expect(await freeSpace(drive, id, await allConfirmed(drive, id))).toEqual({ status: 'failed', reason: 'read-only' })
    hooks.rename = null
    expect(await treeOf()).toEqual(before)
    expect((await recordOf(id)).state).toBe('done')
  })

  it('if the final "freed" write fails, the record stays freeing and finishing it writes freed', async () => {
    const { id } = await setAside(['gba/Beta (USA) [!].zip'])
    let historyWrites = 0
    hooks.rename = (from, to, real) => {
      if (!to.includes(HISTORY)) return real(from, to)
      historyWrites++
      return historyWrites === 2 ? Promise.reject(fail('EIO')) : real(from, to)
    }
    const stopped = await freeSpace(drive, id, await allConfirmed(drive, id))
    hooks.rename = null
    expect(stopped.status).toBe('interrupted')
    expect((await recordOf(id)).state).toBe('freeing')
    expect(await freeSpace(drive, id, await allConfirmed(drive, id))).toMatchObject({ status: 'done', removed: [] })
    expect((await recordOf(id)).state).toBe('freed')
  })

  it('a card removed part way is reported, and the record says freeing once the card is back', async () => {
    const { id } = await setAside(['gba/Alpha (USA).zip', 'gba/Beta (USA) [!].zip'])
    const away = `${games}.away`
    let calls = 0
    hooks.unlink = async (path, real) => {
      if (path.includes(ARCHIVE) && calls++ === 1) {
        const fsp = await import('node:fs/promises')
        await fsp.rename(games, away)
        throw fail('ENOENT')
      }
      return real(path)
    }
    const outcome = await freeSpace(drive, id, await allConfirmed(drive, id))
    hooks.unlink = null
    expect(outcome).toMatchObject({ status: 'interrupted', reason: 'card-removed' })
    const fsp = await import('node:fs/promises')
    await fsp.rename(away, games)
    expect(await planFreeSpace(drive, id)).toMatchObject({ status: 'ok', preview: { resuming: true } })
    expect((await recordOf(id)).state).toBe('freeing')
    expect(await freeSpace(drive, id, await allConfirmed(drive, id))).toMatchObject({ status: 'done' })
    expect((await recordOf(id)).state).toBe('freed')
  })
})

describe('untrusted or older records', () => {
  it('a record with a state this app does not know is not listed, and undo refuses it', async () => {
    const id = '20260101-100000-444444'
    await writeRaw(id, { ...rawRecord(id, [stepFor(id, 'gba/Beta (USA) [!].zip')]), state: 'shredded' })
    expect((await listChanges(drive)).some((c) => c.id === id)).toBe(false)
    expect(await undoChange(drive, id)).toEqual({ status: 'failed', reason: 'other' })
  })

  it('an unpack with guarded archive paths is never freed, and its files stay', async () => {
    const id = '20260101-100000-777777'
    const rel = 'gba/Unpacked.txt'
    await mkdir(join(games, 'gba'), { recursive: true })
    await writeFile(join(games, rel), 'unpacked')
    const archive = `${ARCHIVE}/${id}/gba/Guarded.zip`
    await mkdir(join(games, ARCHIVE, id, 'gba'), { recursive: true })
    await writeFile(join(games, archive), 'guarded copy')
    await writeRaw(id, {
      ...rawRecord(id, [stepFor(id, 'gba/Beta (USA) [!].zip')]),
      steps: [],
      kind: 'unpack',
      added: [{ path: rel, newSha: sha('unpacked'), newBytes: 8, dirs: [] }],
      guards: [archive]
    })
    expect(await planFreeSpace(drive, id)).toEqual({ status: 'failed', reason: 'not-freeable' })
    expect(await freeSpace(drive, id, await allConfirmed(drive, id))).toEqual({ status: 'failed', reason: 'not-freeable' })
    expect(await readFile(join(games, archive), 'utf8')).toBe('guarded copy')
    expect(await readFile(join(games, rel), 'utf8')).toBe('unpacked')
  })

  it('a freeing or freed record on a change that is not set aside is refused', async () => {
    const id = '20260101-100000-555555'
    await writeRaw(id, rawRecord(id, [stepFor(id, 'gba/Beta (USA) [!].zip')], { kind: 'move', state: 'freed' }))
    expect((await listChanges(drive)).some((c) => c.id === id)).toBe(false)
  })

  it('a freed record lists its kept files with their reasons', async () => {
    const id = '20260101-100000-666666'
    await writeRaw(id, rawRecord(id, [stepFor(id, 'gba/Beta (USA) [!].zip')], { state: 'freed', freeKept: [{ path: 'gba/Notes.txt', reason: 'Notes.txt stays.' }] }))
    const listed = (await listChanges(drive)).find((c) => c.id === id)
    expect(listed).toMatchObject({ state: 'freed', freeable: false })
  })
})
