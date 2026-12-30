import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { runHelperJob, type HelperJobDeps } from '../src/main/helper-job'
import { assertNoFlash, FlashBusyError, isFlashRunning, issuePairPermit, runAsPair, tryAcquireFlashLock } from '../src/core/flash/lock'

// The card lock: one card id per job, and a pair's permit as the only way two different cards may run together.
// Every combination not allowed here must be refused.

const root = mkdtempSync(join(tmpdir(), 'flash-pair-lock-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const jobPathIn = (args: string[]): string => {
  const hit = args.find((a) => a.endsWith('job.json'))
  if (!hit) throw new Error('no job file in the launch arguments')
  return hit
}

/** Lets the test end each helper run by hand. Fake runner: writes this job's own result when told to. */
function gate() {
  const launched: string[] = []
  const finish = new Map<string, () => void>()
  const arrivals: Array<() => void> = []
  return {
    launched,
    /** Resolves when `n` launches have happened (both jobs running at the same time). */
    untilLaunched(n: number): Promise<void> {
      return new Promise((resolve) => {
        const check = () => (launched.length >= n ? resolve() : arrivals.push(check))
        check()
      })
    },
    runner: async (_file: string, args: string[], options: { signal: AbortSignal }) => {
      const job = jobPathIn(args)
      const folder = dirname(job)
      const token = JSON.parse(readFileSync(job, 'utf8')).token as string
      const ended = new Promise<void>((resolve) => {
        finish.set(token, resolve)
        options.signal.addEventListener('abort', () => resolve(), { once: true })
      })
      launched.push(folder)
      arrivals.splice(0).forEach((c) => c())
      await ended
      if (!options.signal.aborted) writeFileSync(join(folder, 'result.json'), JSON.stringify({ token, status: 'done', checked: true }))
    },
    /** Ends one job's run, by its token: which of two jobs is launched first is up to the computer. */
    end(token: string) {
      const stop = finish.get(token)
      if (!stop) throw new Error(`no job ${token} is running`)
      stop()
    }
  }
}

const helperDeps = (runner: unknown): HelperJobDeps => ({
  platform: 'linux',
  execPath: '/usr/bin/node',
  helperPath: '/app/helper.js',
  runner: runner as HelperJobDeps['runner'],
  jobRoot: root,
  pollMs: 5
})

/** Writes a job file that carries the token, the way the real job writer does. */
const jobWriter = (token: string) => async (folder: string) => {
  const p = join(folder, 'job.json')
  writeFileSync(p, JSON.stringify({ token }))
  return p
}

describe('card lock: no card id (unchanged)', () => {
  it('alone: refused while anything is held, and blocks everything', () => {
    const r1 = tryAcquireFlashLock()
    expect(r1).not.toBeNull()
    expect(isFlashRunning()).toBe(true)
    expect(tryAcquireFlashLock()).toBeNull()
    expect(tryAcquireFlashLock('sdb')).toBeNull()
    expect(() => assertNoFlash()).toThrow(FlashBusyError)
    r1?.()
    expect(isFlashRunning()).toBe(false)
  })
})

describe('card lock: one card id', () => {
  it('a card id is refused while an app-wide lock is held', () => {
    const alone = tryAcquireFlashLock()
    expect(tryAcquireFlashLock('sdb')).toBeNull()
    alone?.()
    const card = tryAcquireFlashLock('sdb')
    expect(card).not.toBeNull()
    expect(tryAcquireFlashLock()).toBeNull()
    card?.()
  })

  it('the same card is refused; a different card is refused without a permit', () => {
    const a = tryAcquireFlashLock('sdb')
    expect(a).not.toBeNull()
    expect(tryAcquireFlashLock('sdb')).toBeNull()
    expect(tryAcquireFlashLock('sdc')).toBeNull()
    expect(() => assertNoFlash()).toThrow(FlashBusyError)
    a?.()
    expect(isFlashRunning()).toBe(false)
  })

  it('a release gives the lock back once, and a second release does nothing', () => {
    const a = tryAcquireFlashLock('sdb')
    const b = tryAcquireFlashLock('sdb')
    expect(b).toBeNull()
    a?.()
    a?.()
    expect(isFlashRunning()).toBe(false)
    const again = tryAcquireFlashLock('sdb')
    expect(again).not.toBeNull()
    again?.()
    expect(isFlashRunning()).toBe(false)
  })
})

describe('card lock: the pair permit', () => {
  it('two cards named by the permit may be held together, inside its scope', async () => {
    const permit = issuePairPermit('sdb', 'sdc')
    await runAsPair(permit, async () => {
      const a = tryAcquireFlashLock('sdb')
      const b = tryAcquireFlashLock('sdc')
      expect(a).not.toBeNull()
      expect(b).not.toBeNull()
      // A third card, the same card, or an app-wide lock: all refused.
      expect(tryAcquireFlashLock('sdd')).toBeNull()
      expect(tryAcquireFlashLock('sdb')).toBeNull()
      expect(tryAcquireFlashLock()).toBeNull()
      a?.()
      b?.()
    })
    expect(isFlashRunning()).toBe(false)
  })

  it('outside the permit\'s scope the same two cards are refused', async () => {
    const permit = issuePairPermit('sdb', 'sdc')
    const a = await runAsPair(permit, async () => tryAcquireFlashLock('sdb'))
    expect(a).not.toBeNull()
    // Not inside runAsPair: no permit.
    expect(tryAcquireFlashLock('sdc')).toBeNull()
    // Inside a permit for other cards: refused, the held card is not in it.
    const other = issuePairPermit('sdx', 'sdy')
    expect(await runAsPair(other, async () => tryAcquireFlashLock('sdc'))).toBeNull()
    a?.()
  })

  it('a held card outside the permit blocks a card inside it', async () => {
    // A card held under another permit (sdz, sdq) must still refuse a card of this permit (sdb, sdc).
    const outer = await runAsPair(issuePairPermit('sdz', 'sdq'), async () => tryAcquireFlashLock('sdz'))
    expect(outer).not.toBeNull()
    const inner = issuePairPermit('sdb', 'sdc')
    expect(await runAsPair(inner, async () => tryAcquireFlashLock('sdb'))).toBeNull()
    outer?.()
    expect(isFlashRunning()).toBe(false)
  })

  it('a permit is refused when it names one card twice, and a made-up object is refused', () => {
    expect(() => issuePairPermit('sdb', 'sdb')).toThrow()
    expect(() => runAsPair({ ids: ['sdb', 'sdc'] } as never, async () => 1)).toThrow()
  })
})

describe('two helper jobs through the real runHelperJob path', () => {
  it('a pair runs both jobs at the same time, each with its own folder, token and result', async () => {
    const g = gate()
    const permit = issuePairPermit('sdb', 'sdc')
    const system = runAsPair(permit, () =>
      runHelperJob({ deps: helperDeps(g.runner), token: 'SYS', cardId: 'sdb', writeJob: jobWriter('SYS') })
    )
    const games = runAsPair(permit, () =>
      runHelperJob({ deps: helperDeps(g.runner), token: 'GAM', cardId: 'sdc', writeJob: jobWriter('GAM') })
    )
    await g.untilLaunched(2)
    expect(isFlashRunning()).toBe(true)
    expect(g.launched[0]).not.toBe(g.launched[1])
    g.end('SYS')
    g.end('GAM')
    const [a, b] = await Promise.all([system, games])
    expect(a).toMatchObject({ kind: 'result', result: { token: 'SYS', status: 'done' } })
    expect(b).toMatchObject({ kind: 'result', result: { token: 'GAM', status: 'done' } })
    expect(isFlashRunning()).toBe(false)
  })

  it('Stop on one job reaches only that job: the other finishes with its result', async () => {
    const g = gate()
    const permit = issuePairPermit('sdb', 'sdc')
    const stopGames = new AbortController()
    const system = runAsPair(permit, () =>
      runHelperJob({ deps: helperDeps(g.runner), token: 'SYS', cardId: 'sdb', writeJob: jobWriter('SYS') })
    )
    const games = runAsPair(permit, () =>
      runHelperJob({ deps: helperDeps(g.runner), token: 'GAM', cardId: 'sdc', writeJob: jobWriter('GAM'), signal: stopGames.signal })
    )
    await g.untilLaunched(2)
    stopGames.abort()
    const b = await games
    expect(b.kind).toBe('cancelled')
    // The system job is still running and was not told to stop.
    expect(isFlashRunning()).toBe(true)
    g.end('SYS')
    const a = await system
    expect(a).toMatchObject({ kind: 'result', result: { token: 'SYS' } })
    expect(isFlashRunning()).toBe(false)
  })

  it('a job outside the pair, or a third card, is refused busy and nothing is launched', async () => {
    const g = gate()
    const permit = issuePairPermit('sdb', 'sdc')
    const system = runAsPair(permit, () =>
      runHelperJob({ deps: helperDeps(g.runner), token: 'SYS', cardId: 'sdb', writeJob: jobWriter('SYS') })
    )
    await g.untilLaunched(1)
    // Second side outside the pair: busy, not launched.
    let launches = 0
    const countingRunner = async (...args: Parameters<typeof g.runner>) => {
      launches++
      return g.runner(...args)
    }
    const outside = await runHelperJob({ deps: helperDeps(countingRunner), token: 'X', cardId: 'sdc', writeJob: jobWriter('X') })
    expect(outside.kind).toBe('busy')
    // A third card inside the pair's permit: busy too.
    const third = await runAsPair(permit, () =>
      runHelperJob({ deps: helperDeps(countingRunner), token: 'Y', cardId: 'sdd', writeJob: jobWriter('Y') })
    )
    expect(third.kind).toBe('busy')
    expect(launches).toBe(0)
    g.end('SYS')
    await system
    expect(isFlashRunning()).toBe(false)
  })

  it('the job folders of two jobs are different and are both removed afterwards', async () => {
    const g = gate()
    const permit = issuePairPermit('sdb', 'sdc')
    const before = readdirSync(root).length
    const system = runAsPair(permit, () => runHelperJob({ deps: helperDeps(g.runner), token: 'SYS', cardId: 'sdb', writeJob: jobWriter('SYS') }))
    const games = runAsPair(permit, () => runHelperJob({ deps: helperDeps(g.runner), token: 'GAM', cardId: 'sdc', writeJob: jobWriter('GAM') }))
    await g.untilLaunched(2)
    expect(g.launched[0]).not.toBe(g.launched[1])
    expect(dirname(g.launched[0] ?? '')).toBe(dirname(g.launched[1] ?? ''))
    g.end('SYS')
    g.end('GAM')
    await Promise.all([system, games])
    expect(readdirSync(root).length).toBe(before)
  })
})
