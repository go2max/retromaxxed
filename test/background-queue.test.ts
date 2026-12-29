import { describe, expect, it, afterEach } from 'vitest'
import { backgroundPending, dropBackgroundFor, runInBackground, setUserBusy } from '../src/main/background'
import { scanShared } from '../src/main/scan-share'
import type { CardReport, Drive } from '../src/core/types'

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

afterEach(() => {
  setUserBusy(() => false)
})

/** A job that records when it started and finished, and waits for a gate the test opens. */
function gated() {
  let open!: () => void
  const gate = new Promise<void>((resolve) => (open = resolve))
  const log: string[] = []
  return { gate, open, log }
}

describe('background queue', () => {
  it('runs one job at a time, lowest rank first, then in the order they came', async () => {
    const log: string[] = []
    let inside = 0
    let worst = 0
    const job = (name: string) => async () => {
      inside++
      worst = Math.max(worst, inside)
      log.push(name)
      await sleep(5)
      inside--
      return name
    }
    // A first job holds the queue, so the next ones wait and are ordered by rank, not by arrival.
    const hold = gated()
    const first = runInBackground('card-a', 0, async () => {
      await hold.gate
      log.push('hold')
      return 'hold'
    })
    const results = [
      runInBackground('card-a', 3, job('cleanup')),
      runInBackground('card-a', 2, job('kinds-1')),
      runInBackground('card-a', 1, job('saves')),
      runInBackground('card-a', 2, job('kinds-2'))
    ]
    hold.open()
    expect(await first).toBe('hold')
    await Promise.all(results)
    expect(log).toEqual(['hold', 'saves', 'kinds-1', 'kinds-2', 'cleanup'])
    expect(worst).toBe(1)
    expect(await Promise.all(results)).toEqual(['cleanup', 'kinds-1', 'saves', 'kinds-2'])
    expect(backgroundPending()).toBe(0)
  })

  it('does not start while the person is working, and starts when they stop', async () => {
    let busy = true
    setUserBusy(() => busy)
    let ran = false
    const done = runInBackground('card-p', 1, async () => {
      ran = true
      return 'ok'
    })
    await sleep(600)
    expect(ran).toBe(false)
    busy = false
    expect(await done).toBe('ok')
    expect(ran).toBe(true)
  })

  it('a running job gets stop() = true at once when its card goes', async () => {
    const g = gated()
    let sawStop = false
    const running = runInBackground('card-s', 1, async (stop) => {
      await g.gate
      sawStop = stop()
      return 'stopped-early'
    })
    await sleep(5)
    dropBackgroundFor('card-s')
    g.open()
    expect(await running).toBe('stopped-early')
    expect(sawStop).toBe(true)
  })

  it('jobs still waiting for a card that goes are dropped and never run', async () => {
    const g = gated()
    const first = runInBackground('card-x', 1, () => g.gate.then(() => 'first'))
    let droppedRan = false
    const waiting = runInBackground('card-x', 2, async () => {
      droppedRan = true
      return 'never'
    })
    const other = runInBackground('card-y', 3, async () => 'other card still runs')
    dropBackgroundFor('card-x')
    expect(await waiting).toBeNull()
    g.open()
    expect(await first).toBe('first')
    expect(await other).toBe('other card still runs')
    expect(droppedRan).toBe(false)
  })

  it('one failing job rejects only its own promise; the next job still runs', async () => {
    const failing = runInBackground('card-f', 1, async () => {
      throw new Error('broken')
    })
    const next = runInBackground('card-f', 2, async () => 'next ran')
    await expect(failing).rejects.toThrow('broken')
    expect(await next).toBe('next ran')
  })
})

describe('shared scan', () => {
  const drive = { id: '/dev/sdz', name: 'Test', size: 1, bus: 'usb', removable: true, system: false, partitions: [] } as Drive
  const report = { driveId: '/dev/sdz' } as CardReport

  it('two scans that start together read the card once and share the answer', async () => {
    let runs = 0
    const run = async () => {
      runs++
      await sleep(20)
      return report
    }
    const [a, b] = await Promise.all([scanShared(drive, run), scanShared(drive, run)])
    expect(runs).toBe(1)
    expect(a).toBe(b)
  })

  it('a scan started after the first one finished reads the card again', async () => {
    let runs = 0
    const run = async () => {
      runs++
      return report
    }
    await scanShared(drive, run)
    await scanShared(drive, run)
    expect(runs).toBe(2)
  })
})
