import { mkdir, mkdtemp, readdir, readFile, rm, writeFile, lstat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { applyPlan, planFiles, undoChange } from '../src/core/changes'
import { findScreenshots, parseShot, readShotBytes, safeExportName } from '../src/core/screenshots'
import type { Drive } from '../src/core/types'

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('fake-picture-body')])
const SHOT_A = 'Alpha (USA)-2024-01-02-18-33-51-332221.png'
const SHOT_B = 'Alpha (USA)-2024-01-03-09-05-00.png'

let root: string
let games: string
let drive: Drive

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-shots-'))
  games = join(root, 'EASYROMS')
  await mkdir(games, { recursive: true })
  drive = cardWith([{ label: 'EASYROMS', mountPath: games }])
  await put('gba/Alpha (USA).zip', 'game')
  await put('gba/gamelist.xml', '<gameList/>')
  await put(`gba/${SHOT_A}`, PNG)
  await put(`gba/${SHOT_B}`, PNG)
  await put('gba/Alpha (USA).png', PNG) // box art: not a screenshot
  await put('gba/images/Alpha (USA)-2024-01-02-18-33-51.png', PNG) // inside a media folder: never a screenshot
  await put('gba/Orphan-2023-05-05-10-10-10.png', PNG) // no game of this name: unmatched
  await put('psx/Cart.p8.png', PNG)
  await put('psx/Cart-2024-01-01-00-00-00.p8.png', PNG) // PICO-8 style: never a screenshot
  await put('_screenshots/Alpha (USA)-2024-01-04-12-00-00.png', PNG) // shared folder: matched to gba
  await put('_screenshots/Nobody-2024-01-04-12-00-00.png', PNG) // shared folder, no owner: unmatched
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

async function put(rel: string, content: string | Buffer): Promise<void> {
  const abs = join(games, ...rel.split('/'))
  await mkdir(join(abs, '..'), { recursive: true })
  await writeFile(abs, content)
}

async function fileList(dir: string): Promise<string[]> {
  const out: string[] = []
  const walk = async (d: string, rel: string) => {
    for (const e of await readdir(d, { withFileTypes: true })) {
      const next = rel ? `${rel}/${e.name}` : e.name
      if (e.isDirectory()) await walk(join(d, e.name), next)
      else out.push(next)
    }
  }
  await walk(dir, '')
  return out.sort()
}

const sha = (b: Uint8Array | Buffer) => createHash('sha256').update(b).digest('hex')

describe('finding screenshots', () => {
  it('finds RetroArch screenshots by game, and leaves out box art, media folders and PICO-8 images', async () => {
    const { shots, notes } = await findScreenshots(drive)
    expect(notes).toEqual([])
    const names = shots.map((s) => s.name).sort()
    expect(names).toEqual([SHOT_A, SHOT_B, 'Nobody-2024-01-04-12-00-00.png', 'Orphan-2023-05-05-10-10-10.png', 'Alpha (USA)-2024-01-04-12-00-00.png'].sort())
    const alpha = shots.filter((s) => s.game === 'Alpha (USA)')
    expect(alpha.every((s) => s.matched && s.console === 'Game Boy Advance')).toBe(true)
    expect(shots.find((s) => s.name.startsWith('Orphan'))?.matched).toBe(false)
    expect(shots.find((s) => s.name.startsWith('Nobody'))?.console).toBe('Unmatched')
  })

  it('sorts newest first by the time in the name', async () => {
    const { shots } = await findScreenshots(drive)
    const times = shots.map((s) => s.takenKey)
    expect(times).toEqual([...times].sort((a, b) => b - a))
    expect(shots[0]!.taken).toBe('2024-01-04 12:00:00')
  })

  it('does not change the card just by looking', async () => {
    const before = await fileList(games)
    const stamp = await lstat(join(games, 'gba', SHOT_A))
    await findScreenshots(drive)
    expect(await fileList(games)).toEqual(before)
    expect((await lstat(join(games, 'gba', SHOT_A))).mtimeMs).toBe(stamp.mtimeMs)
  })

  it('handles 10,000 games and still lists the screenshots', async () => {
    for (let i = 0; i < 10_000; i++) await writeFile(join(games, 'gba', `Game ${i}.zip`), 'g')
    await writeFile(join(games, 'gba', 'Game 42-2024-06-01-01-02-03.png'), PNG)
    const { shots } = await findScreenshots(drive)
    expect(shots.some((s) => s.name === 'Game 42-2024-06-01-01-02-03.png' && s.matched)).toBe(true)
  }, 60_000)

  it('skips a card that is not safe, with a plain reason', async () => {
    const unsafe = { ...drive, removable: false }
    const { shots, notes } = await findScreenshots(unsafe)
    expect(shots).toEqual([])
    expect(notes[0]).toMatch(/removable/)
  })

  it('reads a damaged name without guessing a time', () => {
    expect(parseShot('Alpha-2024-13-40-99-00-00.png')).toBeNull()
    expect(parseShot('-2024-01-01-00-00-00.png')).toBeNull()
    expect(parseShot('Cart-2024-01-01-00-00-00.p8.png')).toBeNull()
    expect(parseShot(SHOT_A)?.taken).toBe('2024-01-02 18:33:51')
  })
})

describe('copying out', () => {
  it('reads the exact bytes, and only real PNGs of the right size', async () => {
    const { shots } = await findScreenshots(drive)
    const alpha = shots.find((s) => s.name === SHOT_A)!
    const bytes = await readShotBytes(drive, alpha.path)
    expect(bytes && sha(bytes)).toBe(sha(PNG))
    await put('gba/Fake-2024-01-01-01-01-01.png', 'not a picture at all')
    const fake = (await findScreenshots(drive)).shots.find((s) => s.name.startsWith('Fake'))!
    expect(await readShotBytes(drive, fake.path)).toBeNull()
    expect(await readShotBytes(drive, alpha.path, 4)).toBeNull()
  })

  it('refuses paths that leave the games partition or go deeper than a console folder', async () => {
    expect(await readShotBytes(drive, '../' + SHOT_A)).toBeNull()
    expect(await readShotBytes(drive, 'gba/images/Alpha (USA)-2024-01-02-18-33-51.png')).toBeNull()
    expect(await readShotBytes(drive, 'gba/Alpha (USA).zip')).toBeNull()
  })

  it('makes export names that Windows accepts, and keeps the rest', () => {
    expect(safeExportName('a:b*c?.png')).toBe('a_b_c_.png')
    expect(safeExportName('..x.png')).toBe('_x.png')
    expect(safeExportName(SHOT_A)).toBe(SHOT_A)
  })
})

describe('deleting with undo', () => {
  it('shows the exact files, moves them out, and undo brings back identical files', async () => {
    const before = (await fileList(games)).filter((f) => !f.startsWith('.rk3326-studio/'))
    const { shots } = await findScreenshots(drive)
    const picks = shots.filter((s) => s.name === SHOT_A || s.name === SHOT_B).map((s) => s.path)
    const plan = await planFiles(drive, picks, 'Delete 2 screenshots')
    expect(plan.steps.map((s) => s.from).sort()).toEqual(['gba/' + SHOT_A, 'gba/' + SHOT_B].sort())
    expect(await applyPlan(drive, plan)).toEqual({ status: 'done', changeId: plan.id, files: 2 })
    expect((await findScreenshots(drive)).shots.some((s) => s.name === SHOT_A)).toBe(false)
    expect(await undoChange(drive, plan.id)).toEqual({ status: 'done', files: 2 })
    // The app's own history folder is ignored: it is the record that makes the undo possible.
    const after = (await fileList(games)).filter((f) => !f.startsWith('.rk3326-studio/'))
    expect(after).toEqual(before)
    expect(sha(await readFile(join(games, 'gba', SHOT_A)))).toBe(sha(PNG))
  })

  it('never moves game lists, even if one is passed in', async () => {
    const plan = await planFiles(drive, ['gba/gamelist.xml'], 'Delete')
    expect(plan.steps).toEqual([])
    expect(plan.skipped.length).toBeGreaterThan(0)
  })
})
