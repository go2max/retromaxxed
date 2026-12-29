// The card is pulled out while a job runs. Every job must settle, say so calmly (never "fine"), and work again
// when the card comes back. Pulling is simulated: after N file calls, calls on the card folder fail with ENOENT.
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises'
import { join as pathJoin } from 'node:path'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeTestCard } from '../scripts/make-test-card.mjs'
import { scanCard } from '../src/core/scan'
import { readLibrary } from '../src/core/library'
import { applyPlan, checkChanges, listChanges, planArchive, undoChange } from '../src/core/changes'
import { createBackup } from '../src/core/backup'
import { saveToComputer } from '../src/core/bring-over'
import { copyOutcomeText } from '../src/renderer/src/move/text'
import { BACKUP_FAILURES } from '../src/renderer/src/backup-words'
import type { Drive } from '../src/core/types'

const vanish = vi.hoisted(() => ({ root: '', after: Infinity, calls: 0 }))

vi.mock('node:fs/promises', async (importOriginal) => {
  // The app's own code joins paths with the system's separator, so Windows has both kinds. The card is gone for each.
  const slashes = (path: string): string => path.replaceAll('\\', '/')
  const real = await importOriginal<typeof import('node:fs/promises')>()
  const guard = <F extends (...args: never[]) => unknown>(fn: F): F =>
    ((...args: unknown[]) => {
      vanish.calls++
      const first = args[0]
      if (vanish.calls > vanish.after && typeof first === 'string' && vanish.root !== '' && slashes(first).startsWith(slashes(vanish.root))) {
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
    appendFile: guard(real.appendFile),
    unlink: guard(real.unlink),
    rm: guard(real.rm),
    open: guard(real.open)
  }
})

let base = ''
let card = ''
let vault = ''
let drive: Drive

beforeAll(async () => {
  base = await mkdtemp(join(tmpdir(), 'rk-pull-'))
  card = `${base}/card`
  vault = `${base}/vault`
  await makeTestCard(card, { games: 120, consoles: 4, pictures: 20, saves: 10 })
  await (await import('node:fs/promises')).mkdir(vault, { recursive: true })
  drive = {
    id: '/test/pull-card',
    name: 'Pull test card',
    size: 512_000_000_000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [
      { label: 'BOOT', filesystem: 'vfat', size: 1, mountPath: `${card}/BOOT` },
      { label: 'EASYROMS', filesystem: 'vfat', size: 1, mountPath: `${card}/EASYROMS` }
    ]
  }
})

afterAll(async () => {
  vanish.root = ''
  await rm(base, { recursive: true, force: true })
})

beforeEach(() => {
  vanish.root = ''
  vanish.calls = 0
  vanish.after = Infinity
})

/** Pulls the card after `after` file calls, or from the start when 0. */
function pullAfter(after: number): void {
  vanish.root = card
  vanish.calls = 0
  vanish.after = after
}
function returnCard(): void {
  vanish.root = ''
  vanish.after = Infinity
}

type Settled<T> = { ok: true; value: T; timedOut: false } | { ok: false; error: Error; timedOut: boolean }

/** Runs the work. A timeout is reported as timedOut, never as a result: a job that hangs must fail the test. */
async function settles<T>(work: () => Promise<T>): Promise<Settled<T>> {
  const timeout = Symbol('timeout')
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<typeof timeout>((resolve) => {
    timer = setTimeout(() => resolve(timeout), 20_000)
  })
  try {
    const value = await Promise.race([work(), late])
    if (value === timeout) return { ok: false, error: new Error('did not settle'), timedOut: true }
    return { ok: true, value, timedOut: false }
  } catch (error) {
    return { ok: false, error: error as Error, timedOut: false }
  } finally {
    clearTimeout(timer)
  }
}

describe('card pulled during a job', () => {
  it('the first look at the card settles, and never says a pulled card is fine', async () => {
    pullAfter(0)
    const outcome = await settles(() => scanCard(drive, false, { quick: true }))
    expect(outcome.ok).toBe(true)
    if (outcome.ok) {
      expect(outcome.value.layout).toBe('unknown')
      expect(outcome.value.notes).toHaveLength(1)
    }
    returnCard()
    const again = await scanCard(drive, false, { quick: true })
    expect(again.layout).not.toBe('unknown')
  })

  it('the size pass settles and says what could not be read', async () => {
    pullAfter(20)
    const outcome = await settles(() => scanCard(drive))
    expect(outcome.ok).toBe(true)
    if (outcome.ok) {
      expect(outcome.value.layout).toBe('unknown')
      expect(outcome.value.notes).toHaveLength(1)
      expect(outcome.value.notes[0]).not.toMatch(/fine|complete|ok/i)
    }
    returnCard()
    const again = await scanCard(drive)
    expect(again.consoles.reduce((n, c) => n + c.games, 0)).toBe(120)
  })

  it('the games list settles, and reads the whole list again when the card returns', async () => {
    pullAfter(30)
    const outcome = await settles(() => readLibrary(drive))
    expect(outcome.timedOut).toBe(false)
    returnCard()
    const again = await readLibrary(drive)
    expect(again.games.length).toBe(120)
  })

  it('a check settles with a result or nothing, and the card works after', async () => {
    pullAfter(0)
    const outcome = await settles(() => checkChanges(drive))
    expect(outcome.timedOut).toBe(false)
    returnCard()
    expect(await checkChanges(drive)).not.toBeUndefined()
  })

  it('a backup that loses the card fails, leaves no finished copy, and works again later', async () => {
    pullAfter(15)
    const outcome = await settles(() => createBackup(drive, vault))
    expect(outcome.ok).toBe(true)
    // One outcome, with the reason the screen words: the card was unplugged.
    if (outcome.ok) {
      expect(outcome.value).toEqual({ status: 'failed', reason: 'card-removed' })
      // The one line the screen shows for it: plain, and says the card was unplugged.
      if (outcome.value.status === 'failed') {
        expect(BACKUP_FAILURES[outcome.value.reason]).toBe('The card was unplugged, so no backup was saved. Plug it back in and try again.')
      }
    }
    const left = (await readdir(vault)).filter((name) => name.endsWith('.zip'))
    expect(left).toEqual([])
    returnCard()
    const again = await createBackup(drive, vault)
    expect(again.status).toBe('complete')
  })

  it('a copy to this computer, pulled before or during the look at the card, stops as removed and says so once', async () => {
    const seen: string[] = []
    for (const after of [0, 100, 150]) {
      const dest = `${base}/copy-${after}`
      await (await import('node:fs/promises')).mkdir(dest, { recursive: true })
      pullAfter(after)
      const outcome = await settles(() => saveToComputer(drive, dest))
      returnCard()
      expect(outcome.timedOut).toBe(false)
      if (!outcome.ok) continue
      // Never finished: nothing reported as copied, and a copy that did not finish says so.
      expect(outcome.value.status).toBe('failed')
      if (outcome.value.status !== 'failed') continue
      expect(outcome.value.reason).toBe('removed')
      // The screen words it once, calmly.
      const message = copyOutcomeText({ status: 'failed', reason: outcome.value.reason, copied: outcome.value.copied })
      expect(message.title).toBe('The card was taken out.')
      seen.push(message.title)
    }
    expect(seen).toHaveLength(3)
  })

  it('a change with several files, pulled half-way, is recorded as interrupted, and can be undone when the card returns', async () => {
    const games = (await readLibrary(drive)).games.slice(0, 4).map((g) => g.id)
    expect(games.length).toBe(4)
    const plan = await planArchive(drive, games)
    expect(plan.steps.length).toBeGreaterThanOrEqual(4)
    const before = await treeOf(card)
    pullAfter(40)
    const outcome = await settles(() => applyPlan(drive, plan))
    // Pulled after the first file has moved: some moved, the rest not.
    expect(outcome.ok && outcome.value.status).toBe('interrupted')
    returnCard()
    const records = await listChanges(drive)
    const mine = records.find((r) => r.id === plan.id)
    expect(mine).toBeDefined()
    expect(mine?.state).not.toBe('done')
    const check = await checkChanges(drive)
    expect(check?.interrupted.some((r) => r.id === plan.id)).toBe(true)
    const undone = await undoChange(drive, plan.id)
    expect(undone.status).toBe('done')
    expect(await treeOf(card)).toEqual(before)
  })
})

/** Every file under a folder, as "path size", sorted. Used to show nothing changed. */
async function treeOf(root: string): Promise<string[]> {
  const out: string[] = []
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = pathJoin(dir, entry.name)
      if (entry.isDirectory()) await walk(full)
      else if (!full.split(/[\\/]/).includes('.rk3326-studio')) {
        // The change record lives in the app's own folder on the card. Game and save files are what must not change.
        out.push(`${full.slice(root.length)} ${(await stat(full)).size}`)
      }
    }
  }
  await walk(root)
  return out.sort()
}
