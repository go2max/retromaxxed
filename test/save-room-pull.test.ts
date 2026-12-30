import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Drive } from '../src/core/types'
import type { ToolContext } from '../src/core/tool-types'
import { checkZipAgainst } from '../src/core/game-save-zip'

/*
 * "Save room" (issue #357, part 1): cancel and a pulled card. The card's folder fails for every file call after N
 * calls. Each run must end with the original game or the stored zip, never both and never a half-written file.
 */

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
    stat: guard(real.stat),
    lstat: guard(real.lstat),
    readFile: guard(real.readFile),
    writeFile: guard(real.writeFile),
    rename: guard(real.rename),
    mkdir: guard(real.mkdir),
    copyFile: guard(real.copyFile),
    unlink: guard(real.unlink),
    rm: guard(real.rm),
    open: guard(real.open)
  }
})

const { tool } = await import('../src/main/tools/game-importer')

let work: string
let card: string
let computer: string
let drive: Drive
let controller: AbortController
let picks: string[]

function ctx(): ToolContext {
  return {
    drive,
    vault: join(work, 'vault'),
    signal: controller.signal,
    progress: () => undefined,
    change: async (task: () => Promise<unknown>) => task(),
    record: async () => undefined,
    askSave: async () => null,
    askOpen: async () => picks
  } as unknown as ToolContext
}

const act = (name: string, args?: unknown) => (tool.actions[name] as (c: ToolContext, a?: unknown) => Promise<any>)(ctx(), args)

/** Bytes that squeeze well, so the zip is measured as worth it. */
const GAME = Buffer.alloc(120 * 1024)
for (let i = 0; i < GAME.length; i++) GAME[i] = (i % 97) & 0x3f

beforeEach(async () => {
  work = await mkdtemp(join(tmpdir(), 'save-room-pull-'))
  card = join(work, 'card')
  computer = join(work, 'computer')
  await mkdir(join(card, 'gba'), { recursive: true })
  await mkdir(computer, { recursive: true })
  await writeFile(join(computer, 'Mario.gba'), GAME)
  drive = {
    id: 'pull-card',
    name: 'Pull card',
    size: 32_000_000_000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'exFAT', size: 32_000_000_000, mountPath: card }]
  } as unknown as Drive
  controller = new AbortController()
  picks = [join(computer, 'Mario.gba')]
  harness.root = ''
  harness.after = Infinity
  harness.calls = 0
})

afterEach(async () => {
  harness.root = ''
  harness.after = Infinity
  await rm(work, { recursive: true, force: true })
})

describe('leftover temporary copies', () => {
  it('a pull that leaves a temporary copy is cleared by the next try, and the copy is never listed as a game', async () => {
    let leftovers = 0
    for (let after = 0; after < 40; after++) {
      await rm(join(card, 'gba'), { recursive: true, force: true })
      await mkdir(join(card, 'gba'), { recursive: true })
      const chosen = await act('choose')
      const planned = await act('plan', { planId: chosen.planId, choices: {}, zipFolders: ['gba'] })
      if (planned.status !== 'ok') continue
      harness.root = card
      harness.calls = 0
      harness.after = after
      await act('copy', { planId: chosen.planId, choices: {}, zipFolders: ['gba'] }).catch(() => undefined)
      harness.after = Infinity
      harness.root = ''
      const tmp = (await readdir(join(card, 'gba'))).filter((n) => /\.tmp$/.test(n))
      if (tmp.length === 0) continue
      leftovers++
      // The card is back: the next try writes the same name, and clears the copy left by the pull first.
      const again = await act('choose')
      const replanned = await act('plan', { planId: again.planId, choices: {}, zipFolders: ['gba'] })
      expect(replanned.status).toBe('ok')
      const copied = await act('copy', { planId: again.planId, choices: {}, zipFolders: ['gba'] })
      expect(copied.status, `after=${after}`).toBe('done')
      const names = await readdir(join(card, 'gba'))
      expect(names.filter((n) => /\.tmp$/.test(n)), `after=${after}`).toEqual([])
      expect(names, `after=${after}`).toEqual(['Mario.zip'])
      // Never listed as a game: the card's list of games skips names that start with a dot.
      const { readLibrary } = await import('../src/core/library')
      const library = await readLibrary(drive).catch(() => null)
      const listed = JSON.stringify(library ?? {})
      expect(listed.includes('.tmp'), `after=${after}`).toBe(false)
      await rm(join(card, 'gba'), { recursive: true, force: true })
      await mkdir(join(card, 'gba'), { recursive: true })
    }
    expect(leftovers).toBeGreaterThan(0)
  }, 180_000)
})

describe('Save room: cancel and a pulled card', () => {
  it('a cancel while zipping leaves the card as it was and copies nothing', async () => {
    const chosen = await act('choose')
    controller.abort()
    const planned = await act('plan', { planId: chosen.planId, choices: {}, zipFolders: ['gba'] })
    expect(planned.status).toBe('refused')
    expect(planned.reason).toContain('Nothing was copied')
    const copied = await act('copy', { planId: chosen.planId, choices: {}, zipFolders: ['gba'] })
    expect(copied.status).toBe('refused')
    expect(await readdir(join(card, 'gba'))).toEqual([])
  })

  it('a card pulled at each step leaves the original or the checked zip, never both and never a partial file', async () => {
    for (let after = 0; after < 40; after++) {
      await rm(join(card, 'gba'), { recursive: true, force: true })
      await mkdir(join(card, 'gba'), { recursive: true })
      const chosen = await act('choose')
      const planned = await act('plan', { planId: chosen.planId, choices: {}, zipFolders: ['gba'] })
      if (planned.status !== 'ok') continue
      harness.root = card
      harness.calls = 0
      harness.after = after
      const copied = await act('copy', { planId: chosen.planId, choices: {}, zipFolders: ['gba'] }).catch(() => ({ status: 'failed' }))
      harness.after = Infinity
      harness.root = ''
      // The engine's own temporary name for a file being written. A pull mid-write can leave it: it is named as ours
      // and is never the game. Those names are set aside here; the game and zip names are checked below.
      const names = (await readdir(join(card, 'gba')).catch(() => [])).sort().filter((n) => !/^\.Mario\.zip\.[0-9a-f]+\.tmp$/.test(n))
      const hasGame = names.includes('Mario.gba')
      const hasZip = names.includes('Mario.zip')
      expect(names.filter((n) => n.startsWith('.')), `after=${after} ${names.join(',')}`).toEqual([])
      if (copied.status === 'done') {
        expect(hasZip && !hasGame, `after=${after}`).toBe(true)
      } else if (copied.status === 'failed') {
        // Nothing copied, or the copy stopped: never both files, never a half-written one (checked below).
        expect(hasGame && hasZip, `after=${after}`).toBe(false)
      }
      if (hasZip) {
        const check = await checkZipAgainst(join(card, 'gba', 'Mario.zip'), join(computer, 'Mario.gba'), 'Mario.gba', GAME.length)
        expect(check, `after=${after}`).toEqual({ ok: true })
      }
      if (hasGame) {
        expect((await readFile(join(card, 'gba', 'Mario.gba'))).equals(GAME), `after=${after}`).toBe(true)
      }
    }
  }, 120_000)
})
