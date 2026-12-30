import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { applyEdits, applyNewFiles, applyPlan, listChanges, planArchive, readChanges, undoChange } from '../src/core/changes'
import type { Drive } from '../src/core/types'

// A card pulled at every file step of a change. After the pull, every change that is on the card must be undoable, and
// undoing them all must give back the card exactly as it was (game files and lists; the studio folder is not compared).

const harness = vi.hoisted(() => ({ root: '', after: Infinity, calls: 0 }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  const slashes = (p: string): string => p.replaceAll('\\', '/')
  const guard = <F extends (...args: never[]) => unknown>(fn: F): F =>
    ((...args: unknown[]) => {
      harness.calls++
      const first = args[0]
      if (harness.calls > harness.after && typeof first === 'string' && harness.root !== '' && slashes(first).startsWith(slashes(harness.root))) {
        return Promise.reject(Object.assign(new Error(`ENOENT: ${first}`), { code: 'ENOENT' }))
      }
      return (fn as unknown as (...a: unknown[]) => unknown)(...args)
    }) as unknown as F
  return {
    ...real,
    readdir: guard(real.readdir),
    lstat: guard(real.lstat),
    readFile: guard(real.readFile),
    writeFile: guard(real.writeFile),
    rename: guard(real.rename),
    mkdir: guard(real.mkdir),
    unlink: guard(real.unlink),
    open: guard(real.open)
  }
})

const sha = (t: string | Buffer): string => createHash('sha256').update(t).digest('hex')
const STUDIO = '.rk3326-studio'
const GAMELIST = '<gameList>\r\n  <game><name>Alpha</name></game>\r\n</gameList>\r\n'

let root: string
let games: string
let drive: Drive

async function build(): Promise<void> {
  await rm(games, { recursive: true, force: true })
  await mkdir(join(games, 'gba'), { recursive: true })
  await writeFile(join(games, 'gba', 'Alpha (USA).zip'), 'alpha rom')
  await writeFile(join(games, 'gba', 'Beta (USA).zip'), 'beta rom')
  await writeFile(join(games, 'gba', 'gamelist.xml'), GAMELIST)
}

/** Every file of the card outside the studio folder, with its bytes. */
async function snapshot(dir = games, rel = ''): Promise<string[]> {
  const out: string[] = []
  for (const entry of await readdir(join(dir, rel), { withFileTypes: true }).catch(() => [])) {
    const child = rel ? `${rel}/${entry.name}` : entry.name
    if (child === STUDIO) continue
    if (entry.isDirectory()) out.push(...(await snapshot(dir, child)))
    else out.push(`${child}:${sha(await readFile(join(dir, child)))}`)
  }
  return out.sort()
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-pull-steps-'))
  games = join(root, 'EASYROMS')
  drive = {
    id: 'test-card',
    name: 'Test card',
    size: 32_000_000_000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'exFAT', size: 32_000_000_000, mountPath: games }]
  }
  await build()
})

afterEach(async () => {
  harness.root = ''
  harness.after = Infinity
  await rm(root, { recursive: true, force: true })
})

/** Runs `action` with the card pulled after `after` file calls, then undoes everything on the card. */
async function sweep(name: string, action: () => Promise<unknown>, limit: number): Promise<void> {
  const original = await snapshot()
  for (let after = 0; after < limit; after++) {
    await build()
    harness.root = games
    harness.calls = 0
    harness.after = after
    await action().catch(() => {})
    harness.after = Infinity
    harness.root = ''
    const read = await readChanges(drive)
    expect(read?.unreadable, `${name} after=${after}: a record can't be read`).toBe(0)
    for (let pass = 0; pass < 3; pass++) {
      for (const change of await listChanges(drive)) if (change.state !== 'undone') await undoChange(drive, change.id)
    }
    expect(await snapshot(), `${name} after=${after}: undo does not give the card back`).toEqual(original)
  }
}

describe('a card pulled at each file step of a change', () => {
  it('a set-aside of two games', async () => {
    await sweep(
      'set-aside',
      async () => {
        const plan = await planArchive(drive, ['gba/Alpha (USA).zip', 'gba/Beta (USA).zip'])
        await applyPlan(drive, plan)
      },
      60
    )
  }, 120_000)

  it('a text edit of a gamelist', async () => {
    const next = Buffer.from(GAMELIST.replace('Alpha', 'Alpha Renamed'))
    await sweep(
      'edit',
      () => applyEdits(drive, { label: null, title: 'Rename', edits: [{ path: 'gba/gamelist.xml', next, expectSha: sha(GAMELIST) }] }),
      40
    )
  }, 120_000)

  it('a new text file', async () => {
    await sweep('add', () => applyNewFiles(drive, [{ path: 'gba/Note.txt', text: 'hello' }], 'Add a note'), 30)
  }, 120_000)
})
