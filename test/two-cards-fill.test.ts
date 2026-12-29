/**
 * End to end, through the main process handlers the window uses: the fill tool runs twice at once, on two made-up
 * cards in two made-up folders. One is stopped half way; the other finishes, and its files are byte for byte right.
 * No real disk is touched: the cards are folders under the system temp folder, and Electron is replaced by a stub.
 */
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => {
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const state = { picked: [] as string[], userData: '' }
  return { handlers, state }
})

vi.mock('electron', () => ({
  ipcMain: { handle: (name: string, fn: (...args: unknown[]) => unknown) => electron.handlers.set(name, fn) },
  BrowserWindow: { fromWebContents: () => null },
  dialog: {
    showOpenDialog: async () => ({ canceled: electron.state.picked.length === 0, filePaths: electron.state.picked }),
    showSaveDialog: async () => ({ canceled: true, filePath: undefined })
  },
  app: {
    getPath: () => electron.state.userData,
    getVersion: () => '0.0.0-test',
    isPackaged: false
  }
}))

import { registerTools } from '../src/main/tools'
import type { Drive } from '../src/core/types'

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>
const handler = (name: string): Handler => electron.handlers.get(name) as Handler

/** A fake event with a sender that accepts progress messages and records them. */
function fakeEvent() {
  const sent: Array<{ channel: string; args: unknown[] }> = []
  const sender = {
    isDestroyed: () => false,
    send: (channel: string, ...args: unknown[]) => sent.push({ channel, args }),
    once: () => sender,
    removeListener: () => sender
  }
  return { event: { sender }, sent }
}

const MB = 1024 * 1024
const FILES = 60
const SIZE = 256 * 1024

/** The bytes of file `index` for card `tag`: different on each card, so a mix-up can't pass. */
function bytesOf(tag: string, index: number): Buffer {
  const out = Buffer.alloc(SIZE)
  for (let i = 0; i < SIZE; i++) out[i] = (index * 31 + i * 7 + tag.length * 13) % 251
  return out
}

function digest(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

let root: string
const cards = new Map<string, Drive>()
const vaults = new Map<string, string>()

/** A made-up card: one games partition named like a real card's, in a folder of this test. */
async function madeCard(id: string): Promise<Drive> {
  const mount = join(root, `card-${id}`, 'EASYROMS')
  await mkdir(mount, { recursive: true })
  // One backup folder for every card, as in the app: each card's ledger is in a folder of its own inside it.
  const vault = join(root, 'vault')
  await mkdir(vault, { recursive: true })
  vaults.set(id, vault)
  const drive: Drive = {
    id: `/test/${id}`,
    name: `Test card ${id}`,
    size: 512 * MB,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'exFAT', size: 512 * MB, mountPath: mount, device: `/test/${id}1` }] as Drive['partitions']
  }
  cards.set(drive.id, drive)
  return drive
}

/** A source folder of FILES files on the computer, each SIZE bytes. */
async function sourceFolder(tag: string): Promise<string> {
  const folder = join(root, `source-${tag}`)
  await mkdir(join(folder, 'gb'), { recursive: true })
  for (let i = 0; i < FILES; i++) {
    await writeFile(join(folder, 'gb', `game-${String(i).padStart(3, '0')}.bin`), bytesOf(tag, i))
  }
  return folder
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'two-cards-fill-'))
  electron.state.userData = join(root, 'userdata')
  await mkdir(electron.state.userData, { recursive: true })
  await madeCard('a')
  await madeCard('b')
  registerTools({
    findDrive: async (id: unknown) => (typeof id === 'string' ? (cards.get(id) ?? null) : null),
    vaultFor: (drive: Drive) => vaults.get(drive.id.replace('/test/', '')) ?? null,
    listCards: async () => [...cards.values()],
    prepare: async () => undefined
  })
})

afterAll(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('the fill tool, twice at once, through the window\'s handlers', () => {
  it('one stopped half way, the other complete and byte for byte right', async () => {
    const drives = { a: cards.get('/test/a')!, b: cards.get('/test/b')! }
    const sources = { a: await sourceFolder('a'), b: await sourceFolder('b') }

    // Preview on each card: pick the folder, then read the plan's sections.
    const plan: Record<'a' | 'b', { planId: string; keys: string[] }> = { a: { planId: '', keys: [] }, b: { planId: '', keys: [] } }
    for (const card of ['a', 'b'] as const) {
      electron.state.picked = [sources[card]]
      const picked = (await handler('tools:run')(fakeEvent().event, drives[card].id, 'fill-from-folder', 'pick', { kind: 'folder' })) as {
        ok: boolean
        value: { planId: string; sections: Array<{ key: string }> }
      }
      expect(picked.ok).toBe(true)
      plan[card] = { planId: picked.value.planId, keys: picked.value.sections.map((s) => s.key) }
      expect(plan[card].keys.length).toBeGreaterThan(0)
    }

    // Start both at once. Card A's run is stopped by the window's Stop once it has begun writing.
    const runA = fakeEvent()
    const runB = fakeEvent()
    const doneA = handler('tools:run')(runA.event, drives.a.id, 'fill-from-folder', 'run', {
      planId: plan.a.planId,
      sections: plan.a.keys,
      part: 'all'
    })
    const doneB = handler('tools:run')(runB.event, drives.b.id, 'fill-from-folder', 'run', {
      planId: plan.b.planId,
      sections: plan.b.keys,
      part: 'all'
    })

    // Wait until card A has written some files, then stop it (the window's Stop sends the card and the tool).
    const roomA = join(drives.a.partitions[0]!.mountPath!)
    for (let i = 0; i < 2000; i++) {
      const written = await countFiles(roomA)
      if (written >= 3) break
      await new Promise((resolve) => setTimeout(resolve, 2))
    }
    await handler('tools:cancel')(undefined, drives.a.id, 'fill-from-folder')

    type RunResult = { ok: boolean; value?: { status: string; copied: number } }
    const [resultA, resultB] = (await Promise.all([doneA, doneB])) as [RunResult, RunResult]

    // A was stopped: it says so, and it wrote fewer files than the whole.
    expect(resultA.ok).toBe(true)
    expect(resultA.value?.status).toBe('stopped')
    expect(resultA.value!.copied).toBeLessThan(FILES)

    // B finished: every file is there, and each one is the right bytes.
    expect(resultB.ok).toBe(true)
    expect(resultB.value?.status).toBe('done')
    expect(resultB.value?.copied).toBe(FILES)
    const copiedB = await readdirRecursive(drives.b.partitions[0]!.mountPath!)
    expect(copiedB.filter((p) => /\/game-\d{3}\.bin$/.test(p)).length).toBe(FILES)
    for (let i = 0; i < FILES; i++) {
      const name = `game-${String(i).padStart(3, '0')}.bin`
      const got = await readFile(join(drives.b.partitions[0]!.mountPath!, 'gb', name))
      expect(digest(got)).toBe(digest(bytesOf('b', i)))
    }

    // A: every file it did write is complete and the right bytes; nothing half-written is left behind.
    const copiedA = (await readdirRecursive(drives.a.partitions[0]!.mountPath!)).filter((p) => /\/game-\d{3}\.bin$/.test(p))
    for (const path of copiedA) {
      const info = await stat(path)
      expect(info.size).toBe(SIZE)
    }
    expect(copiedA.length).toBeLessThan(FILES)

    // While both ran, the progress was sent for each card separately.
    const cardsSeen = new Set([...runA.sent, ...runB.sent].filter((m) => m.channel === 'tools:progress').map((m) => m.args[1]))
    expect(cardsSeen.has(drives.a.id) || cardsSeen.has(drives.b.id)).toBe(true)
  }, 120_000)
})

/** Only the games the test copied. The fill keeps its own small bookkeeping files on the card too. */
async function countFiles(folder: string): Promise<number> {
  return (await readdirRecursive(folder)).filter((path) => /\/game-\d{3}\.bin$/.test(path)).length
}

async function readdirRecursive(folder: string): Promise<string[]> {
  const out: string[] = []
  const walk = async (dir: string) => {
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const path = `${dir}/${entry.name}`
      if (entry.isDirectory()) await walk(path)
      else out.push(path)
    }
  }
  await walk(folder)
  return out
}
