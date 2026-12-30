import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// History records the app's version; the test has no Electron app.
vi.mock('electron', () => ({ app: { getVersion: () => 'test', getPath: () => tmpdir() } }))
import { applyStreamedFiles, listChanges, undoChange } from '../src/core/changes'
import { crc32Update } from '../src/core/game-import'
import { ToolBusyError } from '../src/core/tool-types'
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
    const two = await act('choose', { fromDrop: true, planId: one.planId })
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
    expect(undone).toEqual({ status: 'done', message: 'Taken back: the 1 game added by the last copy.' })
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

  it('a drop from an earlier plan that was left is not added to: choose A, leave, drop B, only B is planned', async () => {
    const a = join(computer, 'Left.gba')
    const b = join(computer, 'New.gba')
    await writeFile(a, 'left bytes')
    await writeFile(b, 'new bytes')
    await stageDrop(drive, [a])
    await act('choose', { fromDrop: true })
    // The person leaves the tool: the next drop comes with no plan on the screen.
    await stageDrop(drive, [b])
    const plan = await act('choose', { fromDrop: true })
    expect(plan.items.map((i: { name: string }) => i.name)).toEqual(['New.gba'])
  })

  it('after a copy with an unclear file, the unclear file is kept and answering adds it', async () => {
    const mario = join(computer, 'Mario.gba')
    const bin = join(computer, 'Disc.bin')
    await writeFile(mario, 'mario bytes')
    await writeFile(bin, 'disc bytes')
    await stageDrop(drive, [mario, bin])
    const plan = await act('choose', { fromDrop: true })
    const done = await act('copy', { planId: plan.planId, choices: {}, zipFolders: [], anyway: [], testAfter: false })
    expect(done).toMatchObject({ status: 'done', copied: 1, undoText: 'Undo takes back the 1 game added just now.' })
    expect(done.message).toBe('One file still needs a console.')
    expect(done.next.needChoice.map((n: { ext: string }) => n.ext)).toEqual(['.bin'])
    const answered = await act('plan', { planId: done.next.planId, choices: { '.bin': '3do' }, zipFolders: [], anyway: [] })
    expect(answered.readyCount).toBe(1)
    const added = await act('copy', { planId: done.next.planId, choices: { '.bin': '3do' }, zipFolders: [], anyway: [], testAfter: false })
    expect(added).toMatchObject({ status: 'done', copied: 1 })
    expect(await readFile(join(card, '3do', 'Disc.bin'), 'utf8')).toBe('disc bytes')
    // Undo now takes back what was added last, the one game of the second copy.
    const undone = await act('undo')
    expect(undone.message).toBe('Taken back: the 1 game added by the last copy.')
    expect(await readdir(join(card, '3do'))).toEqual([])
    expect(await readFile(join(card, 'gba', 'Mario.gba'), 'utf8')).toBe('mario bytes')
  })

  it('Undo goes through the card busy flag: while something else writes, it is refused as busy', async () => {
    await writeFile(join(computer, 'Busy.gba'), 'busy bytes')
    await stageDrop(drive, [join(computer, 'Busy.gba')])
    const plan = await act('choose', { fromDrop: true })
    await act('copy', { planId: plan.planId, choices: {}, zipFolders: [], anyway: [], testAfter: false })
    const busy = {
      ...ctx(),
      change: async () => {
        throw new ToolBusyError()
      },
    } as unknown as ToolContext
    await expect((tool.actions.undo as (c: ToolContext) => Promise<unknown>)(busy)).rejects.toBeInstanceOf(ToolBusyError)
    // Nothing was taken back, so the normal Undo still works.
    expect(await act('undo')).toMatchObject({ status: 'done' })
  })

  it('a copy undone in History first: the button says so in plain words and does not undo again', async () => {
    await writeFile(join(computer, 'History.gba'), 'history bytes')
    await stageDrop(drive, [join(computer, 'History.gba')])
    const plan = await act('choose', { fromDrop: true })
    await act('copy', { planId: plan.planId, choices: {}, zipFolders: [], anyway: [], testAfter: false })
    const id = (await listChanges(drive)).find((c) => c.state === 'done')!.id
    expect((await undoChange(drive, id)).status).toBe('done')
    expect(await act('undo')).toEqual({ status: 'refused', reason: 'These games were already taken back in History.' })
  })

  it('after another change on the card, the button does not take back the older copy', async () => {
    await writeFile(join(computer, 'Older.gba'), 'older bytes')
    await stageDrop(drive, [join(computer, 'Older.gba')])
    const plan = await act('choose', { fromDrop: true })
    await act('copy', { planId: plan.planId, choices: {}, zipFolders: [], anyway: [], testAfter: false })
    const bytes = Buffer.from('other bytes')
    let crc = 0
    crc = crc32Update(crc, bytes)
    await applyStreamedFiles(
      drive,
      [{ path: 'gba/Other.gba', bytes: bytes.length, crc32: crc, open: async () => (async function* () { yield bytes })() }],
      'Other change'
    )
    const refused = await act('undo')
    expect(refused).toEqual({ status: 'refused', reason: 'Something else was changed on this card since. Take that back first, or undo in History.' })
    expect(await readFile(join(card, 'gba', 'Older.gba'), 'utf8')).toBe('older bytes')
  })
})
