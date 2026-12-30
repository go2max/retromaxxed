/**
 * The real work of "Set up my new cards" (src/main/new-cards.ts makeRealWork), with a fake helper. The helper is the
 * only thing that reads the raw card or writes one, so each test checks what the app asks it to do and what it does
 * with the helper's result. Nothing here touches a real disk: the cards are plain drive records and files in a folder.
 */
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ ipcMain: { handle: () => undefined } }))

import type { Drive, Partition } from '../src/core/types'
import { makeRealWork, printOf, systemWriteRefusal, isOldCardRefused, isOurGamesCard, type CopyRef, type WorkOutcome } from '../src/main/new-cards'
import type { HelperJobDeps } from '../src/main/helper-job'

const GB = 1024 * 1024 * 1024
const MB = 1024 * 1024
const root = mkdtempSync(join(tmpdir(), 'newcards-real-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const parts: Partition[] = [
  { label: 'BOOT', filesystem: 'vfat', size: 64 * MB, mountPath: null },
  { label: 'ROMS', filesystem: 'exfat', size: 8 * GB - 64 * MB, mountPath: null }
]
const card = (id: string, size: number, partitions: Partition[] = []): Drive => ({
  id,
  name: 'USB Reader',
  size,
  bus: 'usb',
  removable: true,
  system: false,
  partitions
})

/** A copy file of the old card: 2 MB of made-up bytes, and the record the app keeps for it. */
function makeCopy(name: string, cardBytes: number, source: Drive): { copy: CopyRef; bytes: Buffer } {
  const file = join(root, name)
  const bytes = Buffer.alloc(2 * MB, 0x33)
  writeFileSync(file, bytes)
  const head = createHash('sha256').update(bytes.subarray(0, MB)).digest('hex')
  return { copy: { file, cardBytes, head, source: printOf(source) }, bytes }
}


type Runner = (file: string, args: string[], options: { signal: AbortSignal; timeout: number }) => Promise<unknown>

/** A helper that writes the result the test chooses into the job folder, with the job's token. */
function fakeHelper(result: (job: Record<string, unknown>, folder: string) => Record<string, unknown> | 'hang' | 'decline') {
  const calls: Array<{ job: Record<string, unknown> }> = []
  const runner: Runner = async (_file, args, options) => {
    const jobPath = args.find((a) => a.endsWith('job.json'))!
    const folder = dirname(jobPath)
    const job = JSON.parse(readFileSync(jobPath, 'utf8')) as Record<string, unknown>
    calls.push({ job })
    const r = result(job, folder)
    if (r === 'decline') {
      const e = Object.assign(new Error('declined'), { code: 126 })
      throw e
    }
    if (r === 'hang') {
      await new Promise<void>((resolve) => options.signal.addEventListener('abort', () => resolve(), { once: true }))
      writeFileSync(join(folder, 'result.json'), JSON.stringify({ token: job.token, status: 'incomplete', reason: 'cancelled', remountFailed: [] }))
      return
    }
    writeFileSync(join(folder, 'result.json'), JSON.stringify({ token: job.token, ...r }))
  }
  return { calls, runner }
}

const deps = (runner: Runner, extra: Partial<HelperJobDeps> = {}) => ({
  platform: 'linux' as const,
  minCardBytes: 4 * MB,
  computerFolders: [],
  dataFolder: root,
  freeBytes: async () => 1000 * GB,
  writesEnabled: true,
  flashingEnabled: true,
  helper: {
    platform: 'linux' as const,
    execPath: '/usr/bin/node',
    helperPath: '/app/helper.js',
    runner: runner as unknown as HelperJobDeps['runner'],
    jobRoot: root,
    pollMs: 5,
    ...extra
  }
})

const OLD = card('/dev/sdb', 8 * GB, parts)

describe('the old card is never written over (the write uses the old card as it was copied)', () => {
  it('the old card put in for the system step, under the same disk id: refused, and no helper starts', async () => {
    const { copy, bytes } = makeCopy('refuse-same-id.img', 8 * GB, OLD)
    const spy = fakeHelper(() => ({ status: 'done' }))
    const work = makeRealWork(deps(spy.runner))
    // The reader gives the same id and the same layout the copy was made from.
    const outcome: WorkOutcome = await work.writeSystem(card('/dev/sdb', 8 * GB, parts), copy, () => undefined, new AbortController().signal)
    expect(outcome).toEqual({ status: 'failed', reason: 'source-card', touched: 'no' })
    expect(spy.calls.length).toBe(0)
    expect(readFileSync(copy.file).equals(bytes)).toBe(true)
  })

  it('a card with the same size as the old one but no layout is refused too: it cannot be told apart from the old card', () => {
    const { copy } = makeCopy('refuse-blank.img', 8 * GB, OLD)
    expect(isOldCardRefused(copy.source, card('/dev/sdb', 8 * GB, []))).toBe(true)
    expect(systemWriteRefusal(card('/dev/sdb', 8 * GB, []), copy, 'linux', 4 * MB)).toBe('is-source-card')
  })

  it('a different card (other size, other layout) is not refused by the old-card rule', () => {
    const { copy } = makeCopy('allow-other.img', 8 * GB, OLD)
    const other = card('/dev/sdb', 16 * GB, [])
    expect(isOldCardRefused(copy.source, other)).toBe(false)
    expect(systemWriteRefusal(other, copy, 'linux', 4 * MB)).toBeNull()
  })

  it('the write is refused before any helper starts when the card is the old card, even with the switch on', async () => {
    const { copy } = makeCopy('switch-on.img', 8 * GB, OLD)
    const spy = fakeHelper(() => ({ status: 'done' }))
    const work = makeRealWork(deps(spy.runner))
    const outcome = await work.writeSystem(card('/dev/sdb', 8 * GB, parts), copy, () => undefined, new AbortController().signal)
    expect(outcome.status).toBe('failed')
    expect(spy.calls).toHaveLength(0)
  })
})

describe('the copy of the old card goes through the privileged helper', () => {
  // The copies folder exists in the app (the person chose it); the tests make it the same way.
  const folderFor = (name: string) => {
    const f = join(root, name)
    mkdirSync(f, { recursive: true })
    return f
  }

  it('the helper is asked for a copy job of this card, and the copy is recorded with its head', async () => {
    const dest = folderFor('dest-done')
    const copyFile = join(dest, 'old-card-test.img')
    const bytes = Buffer.alloc(2 * MB, 0x44)
    writeFileSync(copyFile, bytes)
    const spy = fakeHelper((job) => ({
      status: 'done',
      path: copyFile,
      recordPath: copyFile + '.json',
      bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      gaps: [],
      remountFailed: []
    }))
    const work = makeRealWork(deps(spy.runner))
    const outcome = await work.copyOld(OLD, dest, () => undefined, new AbortController().signal)
    expect(spy.calls).toHaveLength(1)
    expect(spy.calls[0]!.job).toMatchObject({ kind: 'copy', targetId: '/dev/sdb', expectedSize: 8 * GB, gapsAllowed: false, destFolder: dest })
    expect(outcome).toMatchObject({ status: 'done', checked: true, file: copyFile })
    if (outcome.status === 'done') expect(outcome.head).toBe(createHash('sha256').update(bytes.subarray(0, MB)).digest('hex'))
  })

  it('the card pulled while the copy helper runs: refused as changed, reported as pulled', async () => {
    const spy = fakeHelper(() => ({ status: 'refused', reason: 'changed', remountFailed: [] }))
    const outcome = await makeRealWork(deps(spy.runner)).copyOld(OLD, folderFor('dest-pulled'), () => undefined, new AbortController().signal)
    expect(outcome).toEqual({ status: 'pulled', touched: 'no', remountFailed: [] })
  })

  it('stop while the copy helper runs: the helper stops at its next block and the step is stopped', async () => {
    const spy = fakeHelper(() => 'hang')
    const controller = new AbortController()
    const pending = makeRealWork(deps(spy.runner, { pollMs: 5 })).copyOld(OLD, folderFor('dest-stop'), () => undefined, controller.signal)
    await new Promise((r) => setTimeout(r, 50))
    controller.abort()
    const outcome = await pending
    expect(outcome.status).toBe('stopped')
  })

  it('a copy the helper could not do because the card was in use: failed, not called fine', async () => {
    const spy = fakeHelper(() => ({ status: 'refused', reason: 'in-use', message: 'busy', remountFailed: [] }))
    const outcome = await makeRealWork(deps(spy.runner)).copyOld(OLD, folderFor('dest-busy'), () => undefined, new AbortController().signal)
    expect(outcome).toEqual({ status: 'failed', reason: 'other', touched: 'no', remountFailed: [] })
  })

  it('a partition the helper could not mount again is named in the outcome', async () => {
    const dest = folderFor('dest-remount')
    mkdirSync(dest, { recursive: true })
    const copyFile = join(dest, 'x.img')
    writeFileSync(copyFile, Buffer.alloc(2 * MB, 0x55))
    const spy = fakeHelper(() => ({
      status: 'done',
      path: copyFile,
      recordPath: copyFile + '.json',
      bytes: 2 * MB,
      sha256: 'x',
      gaps: [],
      remountFailed: [{ mountPath: '/media/ROMS', reason: 'busy' }]
    }))
    const outcome = await makeRealWork(deps(spy.runner)).copyOld(OLD, dest, () => undefined, new AbortController().signal)
    expect(outcome).toMatchObject({ status: 'done', remountFailed: ['/media/ROMS'] })
  })

  it('declined password: reported as declined, nothing is copied', async () => {
    const spy = fakeHelper(() => 'decline')
    const outcome = await makeRealWork(deps(spy.runner)).copyOld(OLD, folderFor('dest-declined'), () => undefined, new AbortController().signal)
    expect(outcome.status).toBe('declined')
  })

  it('with the switch off nothing starts, copy or write', async () => {
    const spy = fakeHelper(() => ({ status: 'done' }))
    const work = makeRealWork({ ...deps(spy.runner), writesEnabled: false })
    expect(await work.copyOld(OLD, root, () => undefined, new AbortController().signal)).toEqual({ status: 'not-available' })
    const { copy } = makeCopy('off.img', 8 * GB, OLD)
    expect(await work.writeSystem(card('/dev/sdb', 16 * GB), copy, () => undefined, new AbortController().signal)).toEqual({ status: 'not-available' })
    expect(spy.calls).toHaveLength(0)
    expect(readdirSync(root).filter((n) => n.startsWith('job'))).toEqual([])
  })
})

describe('the look, on the real work (the games part must be mounted again first)', () => {
  it('a new card whose games part is not mounted again: the look is not copied, and the card is not called ready', async () => {
    const copy = makeCopy('look-unmounted.img', 8 * GB, OLD).copy
    const work = makeRealWork(deps(fakeHelper(() => ({ status: 'done' })).runner))
    const newCard = card('/dev/sdb', 16 * GB, [
      { label: 'BOOT', filesystem: 'vfat', size: 64 * MB, mountPath: null },
      { label: 'ROMS', filesystem: 'exfat', size: 16 * GB - 64 * MB, mountPath: null }
    ])
    const outcome = await work.copyLook(newCard, copy, () => undefined, new AbortController().signal)
    expect(outcome).toMatchObject({ status: 'failed' })
    if (outcome.status === 'failed') expect(outcome.reason).toMatch(/not mounted/)
  })

  it('the look with the switch off is not started', async () => {
    const copy = makeCopy('look-off.img', 8 * GB, OLD).copy
    const work = makeRealWork({ ...deps(fakeHelper(() => ({ status: 'done' })).runner), writesEnabled: false })
    expect(await work.copyLook(card('/dev/sdb', 16 * GB, parts), copy, () => undefined, new AbortController().signal)).toEqual({ status: 'not-available' })
  })
})

describe('the games card on the real work', () => {
  it('a card that is not in the reader when the format is asked for: refused, the helper is not started', async () => {
    const copy = makeCopy('games-refused.img', 8 * GB, OLD).copy
    const spy = fakeHelper(() => ({ status: 'done' }))
    const work = makeRealWork(deps(spy.runner))
    // An id no real computer has: the format's own listing must not find it, so nothing is written.
    const outcome = await work.writeGames(card('/dev/sdzq', 16 * GB), copy, { systemPrint: null, formatted: false, gamesPrint: null }, () => undefined, new AbortController().signal)
    expect(outcome.status).toBe('refused')
    expect(spy.calls).toHaveLength(0)
  })

  it('a games card already formatted by an earlier run, not in the reader now: not formatted again, nothing is copied', async () => {
    const copy = makeCopy('games-resume-gone.img', 8 * GB, OLD).copy
    const spy = fakeHelper(() => ({ status: 'done' }))
    const work = makeRealWork(deps(spy.runner))
    const outcome = await work.writeGames(card('/dev/sdzq', 16 * GB), copy, { systemPrint: null, formatted: true, gamesPrint: printOf(card('/dev/sdzq', 16 * GB)) }, () => undefined, new AbortController().signal)
    expect(outcome.status).toBe('failed')
    expect(spy.calls).toHaveLength(0)
  })
})

describe('the games card step never touches another card', () => {
  const gamesCard = (over: Partial<Partition> = {}, size = 16 * GB) => card('/dev/sdb', size, [{ label: 'ROMS2', filesystem: 'exfat', size: size - 16 * MB, mountPath: '/media/x/ROMS2', ...over }])
  const known = { gamesPrint: null, size: 16 * GB, oldCard: printOf(OLD) }

  it('the old card in the reader, under the same disk id: refused before anything starts, also when going on', async () => {
    const { copy } = makeCopy('games-old-card.img', 8 * GB, OLD)
    for (const formatted of [false, true]) {
      const spy = fakeHelper(() => ({ status: 'done' }))
      const work = makeRealWork(deps(spy.runner))
      const outcome = await work.writeGames(card('/dev/sdb', 8 * GB, parts), copy, { systemPrint: null, formatted, gamesPrint: formatted ? printOf(gamesCard()) : null }, () => undefined, new AbortController().signal)
      expect(outcome).toEqual({ status: 'failed', reason: 'source-card', touched: 'no' })
      expect(spy.calls).toHaveLength(0)
    }
  })
  it('right after the format: only a card of the same size with the one games partition gets the games', () => {
    expect(isOurGamesCard(gamesCard(), known)).toBe(true)
    expect(isOurGamesCard(gamesCard({}, 32 * GB), known)).toBe(false)
    expect(isOurGamesCard(gamesCard({ label: 'PHOTOS' }), known)).toBe(false)
    expect(isOurGamesCard(gamesCard({ filesystem: 'vfat' }), known)).toBe(false)
    expect(isOurGamesCard(card('/dev/sdb', 16 * GB, parts), known)).toBe(false)
    expect(isOurGamesCard(OLD, { ...known, size: OLD.size })).toBe(false)
  })
  it('going on: only the card as it was printed then', () => {
    const print = printOf(gamesCard())
    expect(isOurGamesCard(gamesCard(), { ...known, gamesPrint: print })).toBe(true)
    expect(isOurGamesCard(gamesCard({ size: 15 * GB }), { ...known, gamesPrint: print })).toBe(false)
    expect(isOurGamesCard(gamesCard({}, 32 * GB), { ...known, gamesPrint: print })).toBe(false)
  })
})
