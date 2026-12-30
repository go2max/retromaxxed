/*
 * Tests after a copy: they start without holding anything up, run one at a time, keep every result, and never
 * test more than the limit. Uses a fake test runner, so no emulator runs here.
 */
import { describe, expect, it } from 'vitest'
import { MAX_COPY_TESTS, startCopyTests } from '../src/core/test-run/after-copy'
import type { CardTestResult } from '../src/core/test-run/card-test'

const ok = (headline: string): CardTestResult => ({ ok: true, headline, lines: [], limit: 'x' })
const tick = () => new Promise((r) => setTimeout(r, 0))

describe('tests after a copy', () => {
  it('returns at once, while the first test has not finished', () => {
    let release: (value: CardTestResult) => void = () => undefined
    const run = startCopyTests([{ name: 'A.gb', id: 'gb/A.gb' }], () => new Promise((r) => (release = r)))
    expect(run.state).toBe('running')
    expect(run.done).toBe(0)
    expect(run.items).toEqual([])
    release(ok('It started and kept running for the first 60 seconds'))
  })

  it('runs one game at a time, in order, and keeps every result', async () => {
    let inFlight = 0
    let most = 0
    const seen: string[] = []
    const run = startCopyTests(
      [
        { name: 'A.gb', id: 'gb/A.gb' },
        { name: 'B.gba', id: 'gba/B.gba' },
        { name: 'C.gb', id: 'gb/C.gb' }
      ],
      async (id) => {
        inFlight += 1
        most = Math.max(most, inFlight)
        seen.push(id)
        await tick()
        inFlight -= 1
        return ok(id)
      }
    )
    while (run.state !== 'done') await tick()
    expect(seen).toEqual(['gb/A.gb', 'gba/B.gba', 'gb/C.gb'])
    expect(most).toBe(1)
    expect(run.done).toBe(3)
    expect(run.items.map((i) => i.name)).toEqual(['A.gb', 'B.gba', 'C.gb'])
  })

  it('a test that throws is "Can\'t tell", and the others still run', async () => {
    const run = startCopyTests(
      [
        { name: 'A.gb', id: 'gb/A.gb' },
        { name: 'B.gb', id: 'gb/B.gb' }
      ],
      async (id) => {
        if (id === 'gb/A.gb') throw new Error('harness missing')
        return ok(id)
      }
    )
    while (run.state !== 'done') await tick()
    expect(run.items[0]!.result).toEqual({ ok: false, text: "Can't tell: the test did not finish." })
    expect(run.items[1]!.result).toMatchObject({ ok: true })
  })

  it('no more than the limit is tested, and the rest are counted as not tested', async () => {
    const many = Array.from({ length: MAX_COPY_TESTS + 5 }, (_, i) => ({ name: `G${i}.gb`, id: `gb/G${i}.gb` }))
    const run = startCopyTests(many, async (id) => ok(id))
    while (run.state !== 'done') await tick()
    expect(run.total).toBe(MAX_COPY_TESTS)
    expect(run.items.length).toBe(MAX_COPY_TESTS)
    expect(run.skipped).toBe(5)
  })

  it('nothing to test means done at once', () => {
    const run = startCopyTests([], async () => ok('x'))
    expect(run.state).toBe('done')
    expect(run.total).toBe(0)
  })
})
