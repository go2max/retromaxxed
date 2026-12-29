import { createHash } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readdir, readFile, readlink, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crc32 } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  applyEdits,
  applyPlan,
  applyStreamedFiles,
  checkChanges,
  listChanges,
  newChangeGroup,
  planFiles,
  undoChange,
  undoGroup
} from '../src/core/changes'
import type { Drive } from '../src/core/types'

// Tests for History groups: a job's records shown as one entry, with one Undo that checks every part first.

const STUDIO = '.rk3326-studio'
const HISTORY = join(STUDIO, 'history')
const CHD = 'psx/Glass (Disc 1).chd'
const MENU = 'psx/Odd.m3u'
const SET_ASIDE = 'gba/Beta (USA).zip'
const CHD_BYTES = Buffer.from('compressed disc bytes, not really a disc')
const MENU_NEW = 'Glass (Disc 1).chd\n'

let root: string
let games: string
let drive: Drive
let clock = 1_700_000_000

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-groups-'))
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
  await put('gba/Beta (USA).zip', 'beta rom')
  await put('psx/Glass (Disc 1).cue', 'FILE "Glass (Disc 1).bin" BINARY\n')
  await put('psx/Glass (Disc 1).bin', 'disc one bytes')
  await put('psx/Odd.m3u', 'Odd.srm\n')
  await put('psx/Odd.srm', 'odd save')
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

async function put(rel: string, content: string): Promise<void> {
  const abs = join(games, ...rel.split('/'))
  await mkdir(join(abs, '..'), { recursive: true })
  await writeFile(abs, content)
  clock += 60
  await utimes(abs, clock, clock)
}

const shaOf = (data: Buffer | string) => createHash('sha256').update(data).digest('hex')

/** Every file and folder on the card except the studio's own folder: kind, size and SHA-256 (not times). */
async function shapeOf(): Promise<string[]> {
  const out: string[] = []
  const walk = async (dir: string, rel: string) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name
      if (childRel === STUDIO) continue
      const abs = join(dir, entry.name)
      if (entry.isSymbolicLink()) out.push(`${childRel} link ${await readlink(abs)}`)
      else if (entry.isDirectory()) {
        out.push(`${childRel} dir`)
        await walk(abs, childRel)
      } else {
        const info = await lstat(abs)
        out.push(`${childRel} file ${info.size} ${shaOf(await readFile(abs))}`)
      }
    }
  }
  await walk(games, '')
  return out.sort()
}

/** Makes the three records of one join: the .chd, the menu edit and the old disc set aside. Returns the ids in order. */
async function makeGroup(title = 'Joined and shrunk Glass (Disc 1)'): Promise<{ id: string; ids: string[] }> {
  const group = newChangeGroup(title, 3)
  const a = await applyStreamedFiles(
    drive,
    [{ path: CHD, bytes: CHD_BYTES.length, crc32: crc32(CHD_BYTES), open: async () => (async function* () { yield CHD_BYTES })() }],
    'Shrink Glass: add the .chd copies',
    () => {},
    undefined,
    [],
    group.tag(0)
  )
  const b = await applyEdits(drive, {
    label: null,
    title: 'Shrink Glass: menu',
    edits: [{ path: MENU, next: Buffer.from(MENU_NEW, 'utf8'), expectSha: shaOf('Odd.srm\n') }],
    group: group.tag(1)
  })
  const plan = await planFiles(drive, [SET_ASIDE], 'Set aside the old disc')
  const c = await applyPlan(drive, plan, undefined, group.tag(2))
  for (const outcome of [a, b, c]) expect(outcome.status).toBe('done')
  return {
    id: group.id,
    ids: [a.status === 'done' ? a.changeId : '', b.status === 'done' ? b.changeId : '', c.status === 'done' ? c.changeId : '']
  }
}

async function recordPath(id: string): Promise<string> {
  return join(games, HISTORY, `${id}.json`)
}

async function editRecord(id: string, change: (data: Record<string, unknown>) => void): Promise<void> {
  const path = await recordPath(id)
  const data = JSON.parse(await readFile(path, 'utf8'))
  change(data)
  await writeFile(path, JSON.stringify(data, null, 2) + '\n')
}

describe('History groups', () => {
  it('shows a join as one entry, with its parts marked', async () => {
    const { id } = await makeGroup()
    const list = await listChanges(drive)
    expect(list.length).toBe(3)
    for (const change of list) expect(change.group?.id).toBe(id)
    expect(list.map((c) => c.group?.index).sort()).toEqual([0, 1, 2])
  })

  it('undoes a whole group byte for byte', async () => {
    const before = await shapeOf()
    const { id } = await makeGroup()
    expect(await shapeOf()).not.toEqual(before)
    const outcome = await undoGroup(drive, id)
    expect(outcome.status).toBe('done')
    expect(await shapeOf()).toEqual(before)
    for (const change of await listChanges(drive)) expect(change.state).toBe('undone')
  })

  it('puts nothing back and says why when one part\'s file changed since', async () => {
    const { id } = await makeGroup()
    await writeFile(join(games, ...MENU.split('/')), 'someone edited this by hand')
    const before = await shapeOf()
    const outcome = await undoGroup(drive, id)
    expect(outcome.status).toBe('partial')
    if (outcome.status !== 'partial') return
    expect(outcome.files).toBe(0)
    expect(outcome.left.length).toBeGreaterThan(0)
    expect(outcome.left[0]!.reason).toMatch(/changed/)
    expect(await shapeOf()).toEqual(before)
  })

  it('puts nothing back when one record of the group is missing from the card', async () => {
    const { id, ids } = await makeGroup()
    await rm(await recordPath(ids[1]!))
    const before = await shapeOf()
    const outcome = await undoGroup(drive, id)
    expect(outcome.status).toBe('partial')
    expect(await shapeOf()).toEqual(before)
    // The two parts that are left are shown as single records, not as a group.
    const list = await listChanges(drive)
    expect(list.length).toBe(2)
    for (const change of list) expect(change.group).toBeUndefined()
  })

  it('shows damaged group data as single records and never as a group', async () => {
    const { ids } = await makeGroup()
    await editRecord(ids[1]!, (data) => {
      data.group = { id: 'not-a-group-id', title: 'Joined and shrunk Glass (Disc 1)', index: 1, count: 3 }
    })
    const list = await listChanges(drive)
    expect(list.length).toBe(3)
    for (const change of list) expect(change.group).toBeUndefined()
    expect((await undoGroup(drive, ids[0]!)).status).toBe('failed')
  })

  it('treats a group with a wrong count or a repeated part as single records', async () => {
    const { ids } = await makeGroup()
    await editRecord(ids[1]!, (data) => {
      data.group = { ...(data.group as object), count: 5 }
    })
    expect((await listChanges(drive)).every((c) => c.group === undefined)).toBe(true)
    await editRecord(ids[1]!, (data) => {
      data.group = { ...(data.group as object), count: 3, index: 0 }
    })
    expect((await listChanges(drive)).every((c) => c.group === undefined)).toBe(true)
  })

  it('refuses when a second change was made on top of the group', async () => {
    const { id } = await makeGroup()
    const later = await applyEdits(drive, {
      label: null,
      title: 'Later edit',
      edits: [{ path: MENU, next: Buffer.from('Glass.chd\n', 'utf8'), expectSha: shaOf(MENU_NEW) }]
    })
    expect(later.status).toBe('done')
    const before = await shapeOf()
    const outcome = await undoGroup(drive, id)
    expect(outcome.status).toBe('partial')
    expect(await shapeOf()).toEqual(before)
  })

  it('offers to finish a group undo that stopped after each step', async () => {
    const original = await shapeOf()
    const { id, ids } = await makeGroup()
    // Stop after the newest part is put back, then after the middle one too.
    expect((await undoChange(drive, ids[2]!)).status).toBe('done')
    let check = await checkChanges(drive)
    expect(check?.interrupted.map((c) => c.id).sort()).toEqual([ids[0], ids[1]].sort())
    expect((await undoChange(drive, ids[1]!)).status).toBe('done')
    check = await checkChanges(drive)
    expect(check?.interrupted.map((c) => c.id)).toEqual([ids[0]])
    // The next open finishes it.
    expect((await undoGroup(drive, id)).status).toBe('done')
    expect(await shapeOf()).toEqual(original)
    expect((await checkChanges(drive))?.interrupted).toEqual([])
  })

  it('finishes a group whose set-aside was interrupted while it was being written', async () => {
    const original = await shapeOf()
    const { id, ids } = await makeGroup()
    // The last part was stopped before it was marked done: its moves were made, its record still says running.
    await editRecord(ids[2]!, (data) => {
      data.state = 'running'
    })
    expect((await checkChanges(drive))?.interrupted.map((c) => c.id)).toEqual([ids[2]])
    expect((await undoGroup(drive, id)).status).toBe('done')
    expect(await shapeOf()).toEqual(original)
  })

  it('shows the parts as single records when the job stopped before the last part was written', async () => {
    const { ids } = await makeGroup()
    await rm(await recordPath(ids[2]!))
    const list = await listChanges(drive)
    expect(list.length).toBe(2)
    expect(list.every((c) => c.group === undefined)).toBe(true)
    // Each single record still has its own undo.
    expect((await undoChange(drive, ids[1]!)).status).toBe('done')
  })

  it('keeps records without a group exactly as before', async () => {
    const edit = await applyEdits(drive, {
      label: null,
      title: 'Plain edit',
      edits: [{ path: MENU, next: Buffer.from('changed\n', 'utf8'), expectSha: shaOf('Odd.srm\n') }]
    })
    expect(edit.status).toBe('done')
    const raw = JSON.parse(await readFile(await recordPath(edit.status === 'done' ? edit.changeId : ''), 'utf8'))
    expect('group' in raw).toBe(false)
    const [only] = await listChanges(drive)
    expect(only!.group).toBeUndefined()
    expect(only!.state).toBe('done')
  })
})
