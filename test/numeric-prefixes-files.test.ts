import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { undoChange } from '../src/core/changes'
import type { Drive } from '../src/core/types'
import type { ToolContext } from '../src/core/tool-types'
import { tool } from '../src/main/tools/numeric-prefixes'

// The rename hook: when set, every rename goes through it, so a test can pull the card out partway.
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

const LABEL = 'EASYROMS'
type Entry = { path: string; name: string | null; image?: string }

let root: string
let games: string
let drive: Drive
let records: { result: string }[]
/** Each change's id, in the order the changes were made. */
let changeIds: string[]

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-prefix-files-'))
  games = join(root, LABEL)
  await mkdir(join(games, 'gba'), { recursive: true })
  drive = {
    id: 'test-card',
    name: 'Test card',
    size: 32_000_000_000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [{ label: LABEL, filesystem: 'exFAT', size: 32_000_000_000, mountPath: games }]
  } as unknown as Drive
  records = []
  changeIds = []
})

afterEach(async () => {
  hooks.rename = null
  await rm(root, { recursive: true, force: true })
})

/** A game list, with a <name> for each entry that has one. */
function listOf(entries: Entry[]): string {
  const body = entries
    .map((e) => {
      const name = e.name === null ? '' : `\n    <name>${e.name}</name>`
      const image = e.image ? `\n    <image>${e.image}</image>` : ''
      return `  <game>\n    <path>./${e.path}</path>${name}${image}\n  </game>`
    })
    .join('\n')
  return `<?xml version="1.0"?>\n<gameList>\n${body}\n</gameList>\n`
}

/**
 * Every game file under the card, as relative path to sha256, so two states can be compared byte for byte. The
 * History folder (.rk3326-studio) is left out: it keeps the record of each change, which is meant to stay.
 */
async function snapshot(): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  const walk = async (dir: string, rel: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (rel === '' && entry.name === '.rk3326-studio') continue
      const abs = join(dir, entry.name)
      const r = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) await walk(abs, r)
      else out.set(r, createHash('sha256').update(await readFile(abs)).digest('hex'))
    }
  }
  await walk(games, '')
  return out
}

function contextFor(): ToolContext {
  return {
    drive,
    vault: root,
    signal: new AbortController().signal,
    progress() {},
    async change(task) {
      const outcome = await task()
      const id = (outcome as { changeId?: string }).changeId
      if (id) changeIds.push(id)
      return outcome
    },
    async record(entry) {
      records.push({ result: entry.result })
    },
    async askSave() {
      return null
    },
    async askOpen() {
      return []
    }
  }
}

interface Row {
  id: string
  fileName: string
  after: string
  allowed: boolean
  chosen: boolean
  note: string | null
  fileNote: string | null
}
interface Preview {
  previewId?: string
  note: string | null
  folders: { folder: string; candidates: Row[] }[]
}

async function look(mode: 'titles' | 'files' = 'files'): Promise<{ preview: Preview; rows: Row[] }> {
  const ctx = contextFor()
  const preview = (await tool.actions.preview!(ctx, { mode })) as Preview
  const rows = preview.folders.flatMap((f) => f.candidates)
  return { preview, rows }
}

async function applyFiles(picks: string[], previewId: string | undefined): Promise<any> {
  return tool.actions.apply!(contextFor(), { mode: 'files', picks, previewId })
}

/** Writes a numbered folder: n games "NNNN Game N.zip", each with a save, a picture and a list entry. */
async function numberedFolder(n: number, start = 1): Promise<Entry[]> {
  const entries: Entry[] = []
  for (let i = start; i < start + n; i++) {
    const file = `${String(i).padStart(4, '0')} Game ${i}.zip`
    const stem = `${String(i).padStart(4, '0')} Game ${i}`
    await writeFile(join(games, 'gba', file), `rom ${i}`)
    await writeFile(join(games, 'gba', `${stem}.srm`), `save ${i}`)
    await mkdir(join(games, 'gba', 'images'), { recursive: true })
    await writeFile(join(games, 'gba', 'images', `${stem}.png`), `picture ${i}`)
    entries.push({ path: file, name: `${String(i).padStart(4, '0')} Game ${i}`, image: `./images/${stem}.png` })
  }
  return entries
}

async function writeList(entries: Entry[]): Promise<void> {
  await writeFile(join(games, 'gba', 'gamelist.xml'), listOf(entries), 'utf8')
}

describe('File names too', () => {
  it('renames one game with its save and picture, and undo gives back identical bytes', async () => {
    const entries = await numberedFolder(3)
    await writeList(entries)
    const before = await snapshot()

    const { preview, rows } = await look()
    const row = rows.find((r) => r.fileNote !== null && r.id === 'gba/0002 Game 2.zip')!
    expect(row.allowed).toBe(true)
    expect(row.fileNote).toContain('Game 2.zip')
    expect(preview.previewId).toMatch(/^[0-9a-f]{16}$/)

    const result = await applyFiles(['gba/0002 Game 2.zip'], preview.previewId)
    expect(result.status).toBe('files')
    expect(result.renamed).toBe(1)
    expect(result.done).toEqual([{ name: '0002 Game 2.zip', to: 'Game 2.zip' }])

    const names = (await readdir(join(games, 'gba'))).sort()
    expect(names).toContain('Game 2.zip')
    expect(names).toContain('Game 2.srm')
    expect(names).toContain('images')
    expect((await readdir(join(games, 'gba', 'images'))).sort()).toContain('Game 2.png')
    const list = await readFile(join(games, 'gba', 'gamelist.xml'), 'utf8')
    expect(list).toContain('<path>./Game 2.zip</path>\n    <name>Game 2</name>')
    expect(list).toContain('<image>./images/Game 2.png</image>')
    expect(list).toContain('<path>./0001 Game 1.zip</path>')
    expect(records).toEqual([{ result: 'done' }])

    // Undo: every file as it was, bytes and all.
    expect((await undoChange(drive, changeIds[0]!)).status).toBe('done')
    expect(await snapshot()).toEqual(before)
  })

  it('refuses a name the card does not allow, and says why, without changing anything', async () => {
    await writeList(await numberedFolder(0))
    await writeFile(join(games, 'gba', '0001 Tom & Jerry.zip'), 'a')
    await writeFile(join(games, 'gba', '0002 Game 2.zip'), 'b')
    await writeFile(join(games, 'gba', '0003 Game 3.zip'), 'c')
    const before = await snapshot()
    const { rows } = await look()
    const row = rows.find((r) => r.fileName === '0001 Tom & Jerry.zip')!
    expect(row.allowed).toBe(false)
    expect(row.fileNote).toMatch(/^Left alone: /)
    // The pick is still ticked for the title, but its file check refuses it, so it is skipped with the reason.
    const result = await applyFiles([row.id], (await look()).preview.previewId)
    expect(result.renamed).toBe(0)
    expect(result.skipped).toEqual([expect.objectContaining({ name: '0001 Tom & Jerry.zip' })])
    expect(await snapshot()).toEqual(before)
  })

  it('does not rename either game when two would get the same name, and flags both', async () => {
    await writeFile(join(games, 'gba', '0001 Zelda.zip'), 'a')
    await writeFile(join(games, 'gba', '0002 Metroid.zip'), 'b')
    await writeFile(join(games, 'gba', '0003 Kirby.zip'), 'c')
    await writeFile(join(games, 'gba', 'Zelda.zip'), 'z')
    await writeFile(join(games, 'gba', 'gamelist.xml'), listOf([]), 'utf8')
    const before = await snapshot()
    const { rows } = await look()
    const row = rows.find((r) => r.fileName === '0001 Zelda.zip')!
    expect(row.allowed).toBe(false)
    expect(row.note).toMatch(/Another game would get this title too/)
    expect((await snapshot()).get('gba/Zelda.zip')).toBe(before.get('gba/Zelda.zip'))
    expect(await snapshot()).toEqual(before)
  })

  it('never renames a game whose name has no game list, or an arcade folder', async () => {
    for (const n of ['0001 A.zip', '0002 B.zip', '0003 C.zip']) await writeFile(join(games, 'gba', n), 'rom')
    const { rows } = await look()
    expect(rows.every((r) => r.allowed === false)).toBe(true)
    await mkdir(join(games, 'mame'), { recursive: true })
    for (const n of ['0001 A.zip', '0002 B.zip', '0003 C.zip']) await writeFile(join(games, 'mame', n), 'rom')
    await writeFile(join(games, 'mame', 'gamelist.xml'), listOf([]), 'utf8')
    const again = await look()
    expect(again.rows.filter((r) => r.id.startsWith('mame/')).every((r) => r.allowed === false)).toBe(true)
  })

  it('a stale preview stops only the game that changed, and the rest go on', async () => {
    const entries = await numberedFolder(4)
    await writeList(entries)
    const { preview, rows } = await look()
    const ids = rows.filter((r) => r.allowed).map((r) => r.id)
    expect(ids.length).toBe(4)
    // Game 2's file changes size after the preview: its check no longer matches.
    await writeFile(join(games, 'gba', '0002 Game 2.zip'), 'a much longer rom than before')
    const result = await applyFiles(ids, preview.previewId)
    expect(result.status).toBe('files')
    expect(result.renamed).toBe(3)
    expect(result.skipped).toEqual([
      { name: '0002 Game 2.zip', reason: 'The folder changed since the names were checked. Look at the names again.' }
    ])
    const names = await readdir(join(games, 'gba'))
    expect(names).toContain('0002 Game 2.zip')
    expect(names).toContain('Game 1.zip')
  })

  it('refuses a request with an unknown mode, or files without a preview from this app', async () => {
    expect(await tool.actions.preview!(contextFor(), { mode: 'everything' })).toEqual(
      expect.objectContaining({ note: 'That choice is not known.' })
    )
    expect(await applyFiles(['gba/x.zip'], undefined)).toEqual({ status: 'failed', reason: 'other' })
    expect(await tool.actions.apply!(contextFor(), { mode: 'files', picks: ['gba/x.zip'], previewId: '../../etc' })).toEqual({
      status: 'failed',
      reason: 'other'
    })
    expect(await applyFiles(['gba/x.zip'], '0123456789abcdef')).toEqual({ status: 'changed' })
  })

  it('pulls the card out halfway: says how many were done, stops, and each done game can be undone', async () => {
    const entries = await numberedFolder(5)
    await writeList(entries)
    const before = await snapshot()
    const { preview, rows } = await look()
    const ids = rows.filter((r) => r.allowed).map((r) => r.id)
    const away = join(root, 'card-away')
    let moves = 0
    hooks.rename = async (from, to, real) => {
      if (from.endsWith('0003 Game 3.zip')) {
        // The card goes: the folder is taken away, then the move fails.
        await rename(games, away)
        throw new Error('card removed')
      }
      moves++
      await real(from, to)
    }
    const result = await applyFiles(ids, preview.previewId)
    hooks.rename = null
    expect(result.status).toBe('files')
    expect(result.renamed).toBe(2)
    expect(result.stopped).toMatch(/The card was taken out partway/)
    expect(moves).toBeGreaterThan(0)
    expect(records.map((r) => r.result)).toEqual(['done', 'done', 'failed'])

    // The card comes back. The two done games undo to identical bytes; the failed one is left for History.
    await rename(away, games)
    // Every change made is in History. Undo all of them, newest first, and the folder is as it was before.
    for (const id of [...changeIds].reverse()) expect((await undoChange(drive, id)).status).toBe('done')
    expect(await snapshot()).toEqual(before)
  })
})

describe('200 games in one go', () => {
  it('renames all 200, and undo of all of them in reverse gives identical bytes', async () => {
    const entries = await numberedFolder(200)
    await writeList(entries)
    const before = await snapshot()
    const { preview, rows } = await look()
    const ids = rows.filter((r) => r.allowed).map((r) => r.id)
    expect(ids.length).toBe(200)
    const result = await applyFiles(ids, preview.previewId)
    expect(result.status).toBe('files')
    expect(result.renamed).toBe(200)
    expect(result.skipped).toEqual([])
    expect(records.length).toBe(200)

    expect(changeIds.length).toBe(200)
    for (const id of [...changeIds].reverse()) expect((await undoChange(drive, id)).status).toBe('done')
    expect(await snapshot()).toEqual(before)
  }, 600_000)

  it('undo of one game from the middle works once the games after it are undone, and is refused cleanly before that', async () => {
    const entries = await numberedFolder(20)
    await writeList(entries)
    const before = await snapshot()
    const { preview, rows } = await look()
    const ids = rows.filter((r) => r.allowed).map((r) => r.id)
    const result = await applyFiles(ids, preview.previewId)
    expect(result.renamed).toBe(20)
    const undoList = changeIds
    expect(undoList.length).toBe(20)
    const middle = undoList[9]!

    // Refused while the games after it are still renamed: the list has changed since, so nothing moves.
    const refused = await undoChange(drive, middle)
    expect(refused.status).toBe('partial')
    expect((await readdir(join(games, 'gba'))).includes('Game 10.zip')).toBe(true)
    expect((await readdir(join(games, 'gba'))).includes('0010 Game 10.zip')).toBe(false)

    // Undo the newer ones, newest first, then the middle one works.
    for (const id of undoList.slice(10).reverse()) expect((await undoChange(drive, id)).status).toBe('done')
    expect((await undoChange(drive, middle)).status).toBe('done')
    expect((await readdir(join(games, 'gba'))).includes('0010 Game 10.zip')).toBe(true)
    for (const id of undoList.slice(0, 9).reverse()) expect((await undoChange(drive, id)).status).toBe('done')
    expect(await snapshot()).toEqual(before)
  }, 600_000)
})

describe('Titles only', () => {
  it('lists 10,000 games in one partition without trouble, and changes nothing', async () => {
    for (const sys of ['gba', 'snes']) {
      const folder = join(games, sys)
      await mkdir(folder, { recursive: true })
      const names: string[] = []
      for (let i = 1; i <= 5000; i++) names.push(`${String(i).padStart(4, '0')} Game ${i}.zip`)
      await Promise.all(names.map((n) => writeFile(join(folder, n), 'r')))
      await writeFile(join(folder, 'gamelist.xml'), listOf(names.map((n) => ({ path: n, name: n.replace(/\.zip$/, '') }))), 'utf8')
    }
    const before = await snapshot()
    const started = Date.now()
    const { preview } = await look('titles')
    expect(Date.now() - started).toBeLessThan(120_000)
    expect(preview.folders.length).toBe(2)
    expect(JSON.stringify(preview)).not.toContain(root)
    expect(await snapshot()).toEqual(before)
  }, 300_000)

  it('shows no file names as changed in titles mode', async () => {
    await writeList(await numberedFolder(3))
    const { rows } = await look('titles')
    expect(rows.every((r) => r.fileNote === null)).toBe(true)
  })
})

