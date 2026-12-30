import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { applyEdits, applyPlan, freeSpace, planArchive, planFreeSpace, undoChange } from '../src/core/changes'
import type { Drive } from '../src/core/types'

// Real functions, real files in a temporary folder. No mocks.

const sha = (text: string | Buffer): string => createHash('sha256').update(text).digest('hex')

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
  await rm(root, { recursive: true, force: true })
})

const GAMELIST = 'gba/gamelist.xml'
const ORIGINAL = Buffer.from('<gameList>\r\n  <game><name>Alpha</name></game>\r\n</gameList>\r\n')
const FIRST = Buffer.from('<gameList>\r\n  <game><name>Alpha Renamed</name></game>\r\n</gameList>\r\n')

async function write(rel: string, data: Buffer): Promise<void> {
  await writeFile(join(games, ...rel.split('/')), data)
}
async function read(rel: string): Promise<Buffer> {
  return readFile(join(games, ...rel.split('/')))
}

describe('undo gives back the same bytes', () => {
  it('two edits to one gamelist.xml: undo in the right order restores the first original', async () => {
    await write(GAMELIST, ORIGINAL)
    const a = await applyEdits(drive, { label: null, title: 'Rename', edits: [{ path: GAMELIST, next: FIRST, expectSha: sha(ORIGINAL) }] })
    expect(a.status).toBe('done')
    if (a.status !== 'done') return
    const b = await applyEdits(drive, { label: null, title: 'Rename again', edits: [{ path: GAMELIST, next: ORIGINAL, expectSha: sha(FIRST) }] })
    expect(b.status).toBe('done')
    if (b.status !== 'done') return
    expect(await undoChange(drive, b.changeId)).toMatchObject({ status: 'done' })
    expect(await undoChange(drive, a.changeId)).toMatchObject({ status: 'done' })
    expect((await read(GAMELIST)).equals(ORIGINAL)).toBe(true)
  })

  // KNOWN FAULT (undo order): fails today. Remove `.fails` when fixed.
  it.fails('a later change that reverts the file to the first original: undoing the first change must not report success while the later change is still there', async () => {
    // Original -> FIRST (change A), then FIRST -> ORIGINAL bytes again (change B). The card holds ORIGINAL now.
    await write(GAMELIST, ORIGINAL)
    const a = await applyEdits(drive, { label: null, title: 'Rename', edits: [{ path: GAMELIST, next: FIRST, expectSha: sha(ORIGINAL) }] })
    const b = await applyEdits(drive, { label: null, title: 'Rename back', edits: [{ path: GAMELIST, next: ORIGINAL, expectSha: sha(FIRST) }] })
    expect(a.status).toBe('done')
    expect(b.status).toBe('done')
    if (a.status !== 'done' || b.status !== 'done') return

    const undoA = await undoChange(drive, a.changeId)
    // Undoing A while B sits on top must not claim it was put back. Either it is refused, or it is done and the bytes stay right.
    if (undoA.status === 'done') {
      // Then undoing B must leave the file as it was before A (ORIGINAL) — but B's result IS ORIGINAL, so B's undo must restore FIRST,
      // and the card would end on FIRST, which is not the state before A.
      expect(await undoChange(drive, b.changeId)).toMatchObject({ status: 'done' })
    }
    expect((await read(GAMELIST)).equals(ORIGINAL)).toBe(true)
  })
})

describe('free up space never removes what an undo still needs', () => {
  // KNOWN FAULT (free up): fails today. Remove `.fails` when fixed.
  it.fails('a set-aside whose undo stopped part way (a newer file in its old place) keeps its archive copy when space is freed', async () => {
    const rel = 'gba/Beta (USA) [!].zip'
    await write(rel, Buffer.from('beta rom'))
    const plan = await planArchive(drive, [rel])
    expect(await applyPlan(drive, plan)).toMatchObject({ status: 'done' })
    // A newer file now sits where the game was. The undo must leave the archived copy alone.
    await write(rel, Buffer.from('other rom'))
    const undo = await undoChange(drive, plan.id)
    expect(undo.status).toBe('partial')
    // Its archived copy is now the only copy of the game. Free up must not offer to delete it.
    const preview = await planFreeSpace(drive, plan.id)
    expect(preview.status).toBe('ok')
    if (preview.status !== 'ok') return
    expect(preview.preview.files).toEqual([])
    await freeSpace(drive, plan.id, 'DELETE')
    expect((await readFile(join(games, '.rk3326-studio', 'archive', plan.id, ...rel.split('/')))).toString()).toBe('beta rom')
  })
})
