import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { listChanges, undoChange } from '../src/core/changes'
import { stageDrop, tool } from '../src/main/tools/game-importer'
import type { LedgerEntry } from '../src/core/ledger'
import type { ToolContext } from '../src/core/tool-types'
import type { Drive } from '../src/core/types'

/*
 * A drop end to end on real folders: stage the paths (main process), look at the plan, add the games, undo.
 * The window never gets a computer path: every returned value is checked for the computer's folder names.
 */

let work: string
let computer: string
let card: string
let drive: Drive
let ledger: LedgerEntry[]
let controller: AbortController

function cardFor(root: string): Drive {
  return {
    id: 'drop-card',
    name: 'Drop card',
    size: 32_000_000_000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'exFAT', size: 32_000_000_000, mountPath: root }]
  }
}

function ctx(): ToolContext {
  return {
    drive,
    vault: join(work, 'vault'),
    signal: controller.signal,
    progress: () => {},
    change: async (task: () => Promise<unknown>) => task(),
    record: async (entry: Omit<LedgerEntry, 'when' | 'appVersion'>) => {
      ledger.push({ ...entry, when: new Date(), appVersion: 'test' } as LedgerEntry)
    },
    askSave: async () => null,
    askOpen: async () => []
  } as unknown as ToolContext
}

const act = (name: string, args?: unknown) => (tool.actions[name] as (c: ToolContext, a?: unknown) => Promise<any>)(ctx(), args)

function noComputerPath(value: unknown): void {
  const text = JSON.stringify(value)
  expect(text).not.toContain('Drop games (private)')
  expect(text).not.toContain(work)
  expect(text).not.toContain(card)
}

beforeEach(async () => {
  work = await mkdtemp(join(tmpdir(), 'drop-tool-'))
  computer = join(work, 'Drop games (private)')
  card = join(work, 'card')
  await mkdir(computer, { recursive: true })
  await mkdir(join(card, 'gba'), { recursive: true })
  await mkdir(join(card, '3do'), { recursive: true })
  drive = cardFor(card)
  ledger = []
  controller = new AbortController()
})

afterEach(async () => {
  await rm(work, { recursive: true, force: true })
})

describe('a drop on the Games tab, end to end', () => {
  it('refuses a drop that holds a path on the card, and stages nothing', async () => {
    await writeFile(join(card, 'gba', 'Card.gba'), 'card bytes')
    const r = await stageDrop(drive, [join(card, 'gba', 'Card.gba')])
    expect(r.ok).toBe(false)
    const after = await act('choose', { fromDrop: true })
    expect(after.status).toBe('refused')
  })

  it('stages a folder: its games are sorted by the folder name, and the left-over files are counted', async () => {
    const pack = join(computer, 'Handheld pack')
    await mkdir(join(pack, 'gba'), { recursive: true })
    await mkdir(join(pack, 'unknown'), { recursive: true })
    await writeFile(join(pack, 'gba', 'Mario.gba'), 'mario bytes')
    await writeFile(join(pack, '.DS_Store'), 'junk')
    await writeFile(join(pack, 'unknown', 'Game.bin'), 'bin bytes')
    await writeFile(join(pack, 'unknown', 'notes.pdf'), 'pdf bytes')
    const staged = await stageDrop(drive, [pack])
    expect(staged).toMatchObject({ ok: true, files: 2 })
    const plan = await act('choose', { fromDrop: true })
    noComputerPath(plan)
    expect(plan.status).toBe('ok')
    expect(plan.leftOutLine).toBe('2 other files are left alone.')
    const mario = plan.items.find((i: { name: string }) => i.name === 'Mario.gba')
    expect(mario).toMatchObject({ status: 'ready', to: 'gba/Mario.gba', folderFrom: 'one-console' })
    // The .bin sits in a folder that names no console, so the person is asked once for the type, not per file.
    expect(plan.needChoice.map((n: { ext: string; files: number }) => [n.ext, n.files])).toEqual([['.bin', 1]])
  })

  it('a second drop before the copy is added to the plan that is open', async () => {
    const first = join(computer, 'First.gba')
    const second = join(computer, 'Second.gba')
    await writeFile(first, 'first bytes')
    await writeFile(second, 'second bytes')
    await stageDrop(drive, [first])
    const one = await act('choose', { fromDrop: true })
    expect(one.items.map((i: { name: string }) => i.name)).toEqual(['First.gba'])
    await stageDrop(drive, [second])
    const two = await act('choose', { fromDrop: true })
    expect(two.items.map((i: { name: string }) => i.name).sort()).toEqual(['First.gba', 'Second.gba'])
  })

  it('adds the games, the bytes match, and Undo takes them back', async () => {
    const mario = join(computer, 'Mario.gba')
    await writeFile(mario, 'mario bytes')
    await stageDrop(drive, [mario])
    const plan = await act('choose', { fromDrop: true })
    const done = await act('copy', { planId: plan.planId, choices: {}, zipFolders: [], anyway: [], testAfter: false })
    expect(done.status).toBe('done')
    expect(await readFile(join(card, 'gba', 'Mario.gba'), 'utf8')).toBe('mario bytes')
    const changes = await listChanges(drive)
    const change = changes.find((c) => c.state === 'done')
    expect(change).toBeDefined()
    const undo = await undoChange(drive, change!.id)
    expect(undo.status).toBe('done')
    expect(await readdir(join(card, 'gba'))).toEqual([])
  })

  it('a drop that is not staged gives one sentence and changes nothing', async () => {
    const r = await act('choose', { fromDrop: true })
    expect(r).toEqual({ status: 'refused', reason: 'Drop the games again. Nothing was added.' })
    expect(await readdir(join(card, 'gba'))).toEqual([])
  })

  it('copies the ready games while a file with an open question stays listed, and copy takes that plan', async () => {
    await writeFile(join(computer, 'Mario.gba'), 'mario bytes')
    await writeFile(join(computer, 'Game.bin'), 'bin bytes')
    await stageDrop(drive, [join(computer, 'Mario.gba'), join(computer, 'Game.bin')])
    const plan = await act('choose', { fromDrop: true })
    expect(plan.status).toBe('ok')
    expect(plan.needChoice.map((n: { ext: string }) => n.ext)).toEqual(['.bin'])
    expect(plan.readyCount).toBe(1)
    const done = await act('copy', { planId: plan.planId, choices: {}, zipFolders: [], anyway: [], testAfter: false })
    expect(done.status).toBe('done')
    expect(done.copied).toBe(1)
    expect(await readFile(join(card, 'gba', 'Mario.gba'), 'utf8')).toBe('mario bytes')
    expect(await readdir(join(card, '3do'))).toEqual([])
  })

  it('Undo from the screen takes the last copy back, and says so', async () => {
    await writeFile(join(computer, 'Undo.gba'), 'undo bytes')
    await stageDrop(drive, [join(computer, 'Undo.gba')])
    const plan = await act('choose', { fromDrop: true })
    const done = await act('copy', { planId: plan.planId, choices: {}, zipFolders: [], anyway: [], testAfter: false })
    expect(done.undoable).toBe(true)
    const undone = await act('undo')
    expect(undone).toEqual({ status: 'done', message: 'The games were taken back.' })
    expect(await readdir(join(card, 'gba'))).toEqual([])
    expect(await act('undo')).toEqual({ status: 'refused', reason: 'Nothing was added here to take back.' })
  })

  it('a zip with one kind of game inside goes to that console; a zip with two kinds is a question', async () => {
    const yazl = await import('yazl')
    const { createWriteStream } = await import('node:fs')
    const make = (path: string, entries: string[]) =>
      new Promise<void>((resolve, reject) => {
        const zip = new yazl.ZipFile()
        for (const name of entries) zip.addBuffer(Buffer.from(`${name} bytes`), name)
        zip.end()
        const out = createWriteStream(path)
        zip.outputStream.pipe(out)
        out.on('close', () => resolve())
        out.on('error', reject)
      })
    const one = join(computer, 'Pack one.zip')
    const two = join(computer, 'Pack two.zip')
    await make(one, ['Mario.gba', 'readme.txt'])
    await make(two, ['Mario.gba', 'Zelda.nes'])
    await stageDrop(drive, [one, two])
    const plan = await act('choose', { fromDrop: true })
    expect(plan.status).toBe('ok')
    const good = plan.items.find((i: { name: string }) => i.name === 'Pack one.zip')
    expect(good).toMatchObject({ status: 'ready', console: 'Game Boy Advance', folderFrom: 'contents' })
    const mixed = plan.items.find((i: { name: string }) => i.name === 'Pack two.zip')
    expect(mixed.status).toBe('needs-choice')
    expect(plan.needChoice.map((n: { ext: string }) => n.ext)).toEqual(['.zip'])
    // Nothing is unpacked: the card has no folder made from the zip.
    expect(await readdir(join(card, 'gba'))).toEqual([])
  })
})
