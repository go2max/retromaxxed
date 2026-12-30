import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { applyEdits, applyPlan, freeSpace, listChanges, newChangeGroup, planArchive, planFreeSpace, undoChange, undoGroup } from '../src/core/changes'
import type { Drive } from '../src/core/types'

// Real functions, real files in a temporary folder. The only stand-in is a write hook that passes every write through.

const hooks = vi.hoisted(() => ({
  write: null as null | ((path: string) => void)
}))

vi.mock('../src/core/verified-write', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/core/verified-write')>()
  return {
    ...real,
    writeVerified: (...args: Parameters<typeof real.writeVerified>) => {
      hooks.write?.(String(args[0].path).replace(/\\/g, '/'))
      return real.writeVerified(...args)
    }
  }
})

const sha = (text: string | Buffer): string => createHash('sha256').update(text).digest('hex')
const STUDIO = '.rk3326-studio'

let root: string
let games: string
let drive: Drive

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-hunt-undo-'))
  games = join(root, 'EASYROMS')
  await mkdir(join(games, 'gba'), { recursive: true })
  drive = {
    id: 'test-card',
    name: 'Test card',
    size: 32_000_000_000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'exFAT', size: 32_000_000_000, mountPath: games }]
  }
})

afterEach(async () => {
  hooks.write = null
  await rm(root, { recursive: true, force: true })
})

const GAMELIST = 'gba/gamelist.xml'
const ORIGINAL = Buffer.from('<gameList>\r\n  <game><name>Alpha</name></game>\r\n</gameList>\r\n')
const FIRST = Buffer.from('<gameList>\r\n  <game><name>Alpha Renamed</name></game>\r\n</gameList>\r\n')
const SECOND = Buffer.from('<gameList>\r\n  <game><name>Alpha Again</name></game>\r\n</gameList>\r\n')

async function write(rel: string, data: Buffer | string): Promise<void> {
  await writeFile(join(games, ...rel.split('/')), data)
}
async function read(rel: string): Promise<Buffer> {
  return readFile(join(games, ...rel.split('/')))
}
/** Every file under a folder, as relative paths. A missing folder has none. */
async function filesUnder(dir: string): Promise<string[]> {
  const out: string[] = []
  const walk = async (rel: string): Promise<void> => {
    for (const entry of await readdir(join(dir, rel), { withFileTypes: true }).catch(() => [])) {
      const child = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) await walk(child)
      else out.push(child)
    }
  }
  await walk('')
  return out
}
async function onlyCopiesOf(id: string): Promise<string[]> {
  const preview = await planFreeSpace(drive, id)
  return preview.status === 'ok' ? preview.preview.onlyCopies.map((f) => f.path) : ['<not ok>']
}

describe('undo gives back the same bytes', () => {
  it('two edits to one gamelist.xml: undo in the right order restores the first original', async () => {
    await write(GAMELIST, ORIGINAL)
    const a = await applyEdits(drive, { label: null, title: 'Rename', edits: [{ path: GAMELIST, next: FIRST, expectSha: sha(ORIGINAL) }] })
    const b = await applyEdits(drive, { label: null, title: 'Rename again', edits: [{ path: GAMELIST, next: SECOND, expectSha: sha(FIRST) }] })
    if (a.status !== 'done' || b.status !== 'done') throw new Error('setup failed')
    expect(await undoChange(drive, b.changeId)).toMatchObject({ status: 'done' })
    expect(await undoChange(drive, a.changeId)).toMatchObject({ status: 'done' })
    expect((await read(GAMELIST)).equals(ORIGINAL)).toBe(true)
  })

  it('a later change that reverts the file to the first original: undoing the first change is refused, and says which change to undo first', async () => {
    await write(GAMELIST, ORIGINAL)
    const a = await applyEdits(drive, { label: null, title: 'Rename', edits: [{ path: GAMELIST, next: FIRST, expectSha: sha(ORIGINAL) }] })
    const b = await applyEdits(drive, { label: null, title: 'Rename back', edits: [{ path: GAMELIST, next: ORIGINAL, expectSha: sha(FIRST) }] })
    if (a.status !== 'done' || b.status !== 'done') throw new Error('setup failed')
    const undoA = await undoChange(drive, a.changeId)
    expect(undoA.status).toBe('partial')
    if (undoA.status !== 'partial') return
    expect(undoA.files).toBe(0)
    expect(undoA.left[0]!.reason).toMatch(/^Undo "Rename back" from .+ first, because it also changed gba\/gamelist\.xml\.$/)
    expect((await read(GAMELIST)).equals(ORIGINAL)).toBe(true)
    expect(await undoChange(drive, b.changeId)).toMatchObject({ status: 'done' })
    expect((await read(GAMELIST)).equals(FIRST)).toBe(true)
    expect(await undoChange(drive, a.changeId)).toMatchObject({ status: 'done' })
    expect((await read(GAMELIST)).equals(ORIGINAL)).toBe(true)
  })

  it('a later record that cannot be read refuses the undo, and nothing changes', async () => {
    await write(GAMELIST, ORIGINAL)
    const a = await applyEdits(drive, { label: null, title: 'Rename', edits: [{ path: GAMELIST, next: FIRST, expectSha: sha(ORIGINAL) }] })
    if (a.status !== 'done') throw new Error('setup failed')
    const damaged = join(games, STUDIO, 'history', '99991231-235959-ffffff.json')
    await writeFile(damaged, '{ not a record')
    expect(await undoChange(drive, a.changeId)).toMatchObject({ status: 'partial', files: 0 })
    expect((await read(GAMELIST)).equals(FIRST)).toBe(true)
    await rm(damaged)
    expect(await undoChange(drive, a.changeId)).toMatchObject({ status: 'done' })
  })
})

describe('free up space', () => {
  it('a plain set-aside (every file in the archive, old places empty) asks nothing extra', async () => {
    await write('gba/Beta (USA).zip', 'beta rom')
    const plan = await planArchive(drive, ['gba/Beta (USA).zip'])
    expect(await applyPlan(drive, plan)).toMatchObject({ status: 'done' })
    const preview = await planFreeSpace(drive, plan.id)
    expect(preview.status === 'ok' && preview.preview.onlyCopies).toEqual([])
    expect(await freeSpace(drive, plan.id, 'DELETE')).toMatchObject({ status: 'done', removed: ['gba/Beta (USA).zip'] })
  })

  it('a mixed old record (one file back, one still in the archive) asks about the archive copy', async () => {
    await write('gba/Alpha (USA).zip', 'alpha rom')
    await write('gba/Beta (USA).zip', 'beta rom')
    const plan = await planArchive(drive, ['gba/Alpha (USA).zip', 'gba/Beta (USA).zip'])
    expect(await applyPlan(drive, plan)).toMatchObject({ status: 'done' })
    // Alpha is back at its old place by hand; Beta is still in the archive.
    const { rename } = await import('node:fs/promises')
    await rename(join(games, STUDIO, 'archive', plan.id, 'gba', 'Alpha (USA).zip'), join(games, 'gba', 'Alpha (USA).zip'))
    const preview = await planFreeSpace(drive, plan.id)
    expect(preview.status === 'ok' && preview.preview.files).toEqual([])
    expect(await onlyCopiesOf(plan.id)).toEqual(['gba/Beta (USA).zip'])
    expect(await freeSpace(drive, plan.id, 'DELETE')).toMatchObject({ status: 'done', removed: [] })
    expect((await readFile(join(games, STUDIO, 'archive', plan.id, 'gba', 'Beta (USA).zip'))).toString()).toBe('beta rom')
  })

  it('a set-aside whose undo stopped part way is marked, is not freeable, and frees nothing', async () => {
    await write('gba/Alpha (USA).zip', 'alpha rom')
    await write('gba/Beta (USA).zip', 'beta rom')
    const plan = await planArchive(drive, ['gba/Alpha (USA).zip', 'gba/Beta (USA).zip'])
    expect(await applyPlan(drive, plan)).toMatchObject({ status: 'done' })
    // Beta's old place now holds another file, so the undo puts Alpha back and stops at Beta.
    await write('gba/Beta (USA).zip', 'other rom')
    const undo = await undoChange(drive, plan.id)
    expect(undo).toMatchObject({ status: 'partial', files: 1 })
    const listed = (await listChanges(drive)).find((c) => c.id === plan.id)
    expect(listed).toMatchObject({ undoStopped: true, freeable: false })
    expect(await freeSpace(drive, plan.id, { word: 'DELETE', confirmed: await onlyCopiesOf(plan.id) })).toEqual({ status: 'failed', reason: 'not-freeable' })
    expect((await readFile(join(games, STUDIO, 'archive', plan.id, 'gba', 'Beta (USA).zip'))).toString()).toBe('beta rom')
  })

  it('an old record (no mark) whose old place holds another file keeps its archive copy until the person confirms it', async () => {
    await write('gba/Beta (USA).zip', 'beta rom')
    const plan = await planArchive(drive, ['gba/Beta (USA).zip'])
    expect(await applyPlan(drive, plan)).toMatchObject({ status: 'done' })
    await write('gba/Beta (USA).zip', 'other rom')
    const preview = await planFreeSpace(drive, plan.id)
    expect(preview.status).toBe('ok')
    if (preview.status !== 'ok') return
    expect(preview.preview.files).toEqual([])
    expect(preview.preview.onlyCopies.map((f) => f.path)).toEqual(['gba/Beta (USA).zip'])
    expect(await freeSpace(drive, plan.id, 'DELETE')).toMatchObject({ status: 'done', removed: [] })
    expect((await readFile(join(games, STUDIO, 'archive', plan.id, 'gba', 'Beta (USA).zip'))).toString()).toBe('beta rom')
  })

  it('an archived file whose time changed is not deleted, and is named', async () => {
    await write('gba/Beta (USA).zip', 'beta rom')
    const plan = await planArchive(drive, ['gba/Beta (USA).zip'])
    expect(await applyPlan(drive, plan)).toMatchObject({ status: 'done' })
    const archived = join(games, STUDIO, 'archive', plan.id, 'gba', 'Beta (USA).zip')
    const later = new Date(Date.now() + 3_600_000)
    await utimes(archived, later, later)
    const preview = await planFreeSpace(drive, plan.id)
    expect(preview.status === 'ok' && preview.preview.kept.map((k) => k.reason)).toEqual([
      'Beta (USA).zip has changed since it was set aside, so it stays.'
    ])
    expect(await freeSpace(drive, plan.id, { word: 'DELETE', confirmed: await onlyCopiesOf(plan.id) })).toMatchObject({ status: 'done', removed: [] })
    expect((await readFile(archived)).toString()).toBe('beta rom')
  })
})

describe('an edit whose write fails leaves no saved copy behind', () => {
  it('when the edited file itself cannot be written, the saved original is removed with the record', async () => {
    await write(GAMELIST, ORIGINAL)
    hooks.write = (path) => {
      // The game's own file only: its saved copy lives under .rk3326-studio and is written first.
      if (path.endsWith('/gba/gamelist.xml') && !path.includes(`/${STUDIO}/`)) throw new Error('disk full')
    }
    const outcome = await applyEdits(drive, { label: null, title: 'Rename', edits: [{ path: GAMELIST, next: FIRST, expectSha: sha(ORIGINAL) }] })
    expect(outcome.status).toBe('failed')
    hooks.write = null
    expect((await read(GAMELIST)).equals(ORIGINAL)).toBe(true)
    expect(await filesUnder(join(games, STUDIO, 'archive'))).toEqual([])
    expect(await listChanges(drive)).toEqual([])
  })

  it('when the saved copy itself cannot be written, nothing is left behind and the file is unchanged', async () => {
    await write(GAMELIST, ORIGINAL)
    hooks.write = (path) => {
      if (path.includes('/archive/')) throw new Error('disk full')
    }
    const outcome = await applyEdits(drive, { label: null, title: 'Rename', edits: [{ path: GAMELIST, next: FIRST, expectSha: sha(ORIGINAL) }] })
    expect(outcome.status).toBe('failed')
    hooks.write = null
    expect((await read(GAMELIST)).equals(ORIGINAL)).toBe(true)
    expect(await filesUnder(join(games, STUDIO, 'archive'))).toEqual([])
    expect(await listChanges(drive)).toEqual([])
  })
})

describe('a grouped undo checks the whole group first', () => {
  it('a later change to one of the group files refuses the whole group, and nothing is put back', async () => {
    const NOTE = 'gba/Notes.xml'
    await write(GAMELIST, ORIGINAL)
    await write(NOTE, '<notes>one</notes>')
    const group = newChangeGroup('Rename two lists', 2)
    const a = await applyEdits(drive, { label: null, title: 'Rename list', edits: [{ path: GAMELIST, next: FIRST, expectSha: sha(ORIGINAL) }], group: group.tag(0) })
    const b = await applyEdits(drive, { label: null, title: 'Rename notes', edits: [{ path: NOTE, next: Buffer.from('<notes>two</notes>'), expectSha: sha('<notes>one</notes>') }], group: group.tag(1) })
    if (a.status !== 'done' || b.status !== 'done') throw new Error('setup failed')
    const later = await applyEdits(drive, { label: null, title: 'Rename again', edits: [{ path: GAMELIST, next: SECOND, expectSha: sha(FIRST) }] })
    if (later.status !== 'done') throw new Error('setup failed')
    const outcome = await undoGroup(drive, group.id)
    expect(outcome.status).toBe('partial')
    if (outcome.status !== 'partial') return
    expect(outcome.files).toBe(0)
    expect(outcome.left.map((l) => l.reason).join(' ')).toMatch(/^Undo "Rename again" from .+ first, because it also changed gba\/gamelist\.xml\.$/)
    expect((await read(GAMELIST)).equals(SECOND)).toBe(true)
    expect((await read(NOTE)).toString()).toBe('<notes>two</notes>')
  })
})

describe('a leftover that never finished, and a damaged record, do not block for ever', () => {
  it('a change folder with no finished record (only the temporary name, and copies) blocks nothing', async () => {
    await write(GAMELIST, ORIGINAL)
    const a = await applyEdits(drive, { label: null, title: 'Rename', edits: [{ path: GAMELIST, next: FIRST, expectSha: sha(ORIGINAL) }] })
    if (a.status !== 'done') throw new Error('setup failed')
    const ghost = '20991231-235959-aaaaaa'
    await mkdir(join(games, STUDIO, 'history'), { recursive: true })
    await writeFile(join(games, STUDIO, 'history', `.${ghost}.json.1a2b3c4d.tmp`), '{"format":1')
    await mkdir(join(games, STUDIO, 'archive', ghost, 'gba'), { recursive: true })
    await writeFile(join(games, STUDIO, 'archive', ghost, 'gba', 'Alpha (USA).zip'), 'alpha rom')
    expect(await undoChange(drive, a.changeId)).toMatchObject({ status: 'done' })
    expect((await read(GAMELIST)).equals(ORIGINAL)).toBe(true)
  })

  it('a damaged finished record is named and blocks; Put back anyway undoes a change whose files are as it left them', async () => {
    await write(GAMELIST, ORIGINAL)
    const a = await applyEdits(drive, { label: null, title: 'Rename', edits: [{ path: GAMELIST, next: FIRST, expectSha: sha(ORIGINAL) }] })
    if (a.status !== 'done') throw new Error('setup failed')
    const damaged = '99991231-235959-ffffff'
    await writeFile(join(games, STUDIO, 'history', `${damaged}.json`), '{ cut off')
    const blocked = await undoChange(drive, a.changeId)
    expect(blocked).toMatchObject({ status: 'partial', files: 0, blockedByDamaged: true })
    if (blocked.status !== 'partial') return
    expect(blocked.left[0]!.reason).toContain(`${damaged}.json`)
    expect((await read(GAMELIST)).equals(FIRST)).toBe(true)
    expect(await undoChange(drive, a.changeId, () => {}, { anyway: true })).toMatchObject({ status: 'done' })
    expect((await read(GAMELIST)).equals(ORIGINAL)).toBe(true)
  })

  it('Put back anyway refuses, and names the file, when a file is no longer as the change left it', async () => {
    await write(GAMELIST, ORIGINAL)
    const a = await applyEdits(drive, { label: null, title: 'Rename', edits: [{ path: GAMELIST, next: FIRST, expectSha: sha(ORIGINAL) }] })
    if (a.status !== 'done') throw new Error('setup failed')
    await writeFile(join(games, STUDIO, 'history', '99991231-235959-ffffff.json'), '{ cut off')
    await write(GAMELIST, SECOND)
    const outcome = await undoChange(drive, a.changeId, () => {}, { anyway: true })
    expect(outcome).toMatchObject({ status: 'partial', files: 0 })
    if (outcome.status !== 'partial') return
    expect(outcome.left[0]!.reason).toMatch(/^gamelist\.xml is not as this change left it, so nothing was put back\.$/)
    expect((await read(GAMELIST)).equals(SECOND)).toBe(true)
  })

  it('an undone unpack with no files listed still reads (a stop before the first file was listed)', async () => {
    const id = '20991231-235959-bbbbbb'
    await mkdir(join(games, STUDIO, 'history'), { recursive: true })
    await writeFile(
      join(games, STUDIO, 'history', `${id}.json`),
      JSON.stringify({ format: 1, id, title: 'Unpack', created: '2099-12-31T23:59:59.000Z', state: 'undone', kind: 'unpack', steps: [], added: [], planned: [] })
    )
    const listed = await listChanges(drive)
    expect(listed.find((c) => c.id === id)).toMatchObject({ state: 'undone' })
  })
})
