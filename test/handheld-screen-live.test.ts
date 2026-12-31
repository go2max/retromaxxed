/**
 * The live view of the handheld's screen (issue #358, second step), with a fake link and fake timers. Covers the order
 * of the requests, the rate limit, the wait for each answer, the ten-minute stop, a refused or ended permission, a
 * hanging handheld, Stop in the middle, a black picture, one live view at a time, and the picture shown for saving.
 * The real link over sshd is in handheld-screen-reader.test.ts; the window part is checked in the tool test.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LIVE_MAX_MS,
  LIVE_MIN_GAP_MS,
  LIVE_REQUEST_TIMEOUT_MS,
  LIVE_STOPPED,
  LIVE_TIMES_UP,
  LiveView,
  type LiveShown
} from '../src/core/handheld-screen-live'
import { parseHeader, refusalMessage, type LinkAnswer, type OpenScreenLink } from '../src/core/handheld-screen-reader'

function header(turn = 0) {
  const parsed = parseHeader(JSON.stringify({ ok: true, width: 4, height: 2, format: 'xrgb8888', stride: 16, turn, screen: [4, 2], crtc: 40, plane: 10, blended: false, notes: [] }))
  if (!parsed.ok) throw new Error(parsed.reason)
  return parsed.header
}

const picture = (): LinkAnswer => ({ kind: 'picture', header: header(), frame: Buffer.alloc(32, 0xff) })
const black = (): LinkAnswer => ({ kind: 'picture', header: header(), frame: Buffer.alloc(32) })
const stop = (reason: string): LinkAnswer => ({ kind: 'stop', message: refusalMessage(reason) })

/** A fake link. `answer(n, timeoutMs)` gives the nth answer. Records when each request started, and the closes. */
function scripted(answer: (n: number, timeoutMs: number) => Promise<LinkAnswer>) {
  const log = { starts: [] as number[], closed: 0, opened: 0, timeouts: [] as number[] }
  const open: OpenScreenLink = () => {
    log.opened += 1
    let n = 0
    return {
      request: async (timeoutMs: number) => {
        n += 1
        log.starts.push(Date.now())
        log.timeouts.push(timeoutMs)
        return answer(n, timeoutMs)
      },
      close: () => {
        log.closed += 1
      }
    }
  }
  return { open, log }
}

const delay = (ms: number, value: LinkAnswer) => new Promise<LinkAnswer>((resolve) => setTimeout(() => resolve(value), ms))

function startWith(open: OpenScreenLink, shown: LiveShown[] = [], turn: 0 | 90 | 180 | 270 = 0) {
  const view = new LiveView()
  const started = view.start({ open, configPath: '/unused', turn, now: () => Date.now(), onShown: (s) => shown.push(s) })
  return { view, started }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('the live view: order and rate', () => {
  it('asks for the next picture only after the last one has arrived, and never sooner than the gap', async () => {
    const { open, log } = scripted(async (n) => (n === 1 ? delay(700, picture()) : picture()))
    const { view } = startWith(open)
    await vi.advanceTimersByTimeAsync(1500)
    expect(log.starts.length).toBeGreaterThanOrEqual(2)
    // The second question came after the first answer, which took 700 ms.
    expect(log.starts[1]! - log.starts[0]!).toBeGreaterThanOrEqual(700)
    view.stop()
  })

  it('asks at most five times a second, even when the pictures arrive at once', async () => {
    const { open, log } = scripted(async () => picture())
    const { view } = startWith(open)
    await vi.advanceTimersByTimeAsync(3000)
    view.stop()
    for (let i = 1; i < log.starts.length; i += 1) expect(log.starts[i]! - log.starts[i - 1]!).toBeGreaterThanOrEqual(LIVE_MIN_GAP_MS)
    const inOneSecond = log.starts.filter((t) => t - log.starts[0]! < 1000).length
    expect(inOneSecond).toBeLessThanOrEqual(5)
    expect(LIVE_MIN_GAP_MS).toBe(200)
  })

  it('shows the real rate, about five a second when the handheld is quick', async () => {
    const { open } = scripted(async () => picture())
    const { view } = startWith(open)
    await vi.advanceTimersByTimeAsync(3000)
    const rate = view.snapshot(0, Date.now()).rate
    expect(rate).toBeGreaterThan(4)
    expect(rate).toBeLessThanOrEqual(5.1)
    view.stop()
  })

  it('shows the pictures in the order they came, each once', async () => {
    const shown: LiveShown[] = []
    const { open } = scripted(async () => picture())
    const { view } = startWith(open, shown)
    await vi.advanceTimersByTimeAsync(1200)
    view.stop()
    expect(shown.map((s) => s.seq)).toEqual(shown.map((_, i) => i + 1))
    expect(shown.length).toBeGreaterThanOrEqual(3)
  })

  it('gives a picture to the window only when it is newer than the one the window has', async () => {
    const { open } = scripted(async () => picture())
    const { view } = startWith(open)
    await vi.advanceTimersByTimeAsync(600)
    const first = view.snapshot(0, Date.now())
    expect(first.shown).not.toBeNull()
    expect(view.snapshot(first.seq, Date.now()).shown).toBeNull()
    view.stop()
  })
})

describe('the live view: when it stops by itself', () => {
  it('stops after ten minutes, closes the link, and says so', async () => {
    const { open, log } = scripted(async () => picture())
    const { view } = startWith(open)
    await vi.advanceTimersByTimeAsync(LIVE_MAX_MS + 1000)
    expect(view.running).toBe(false)
    expect(view.snapshot(0, Date.now()).message).toBe(LIVE_TIMES_UP)
    expect(log.closed).toBeGreaterThanOrEqual(1)
  })

  it.each([
    ['the permission is missing', 'no-permission'],
    ['the permission has ended', 'permission-expired']
  ])('stops with the plain sentence when %s', async (_name, reason) => {
    const { open } = scripted(async (n) => (n < 3 ? picture() : stop(reason)))
    const { view } = startWith(open)
    await vi.advanceTimersByTimeAsync(2000)
    expect(view.running).toBe(false)
    expect(view.snapshot(0, Date.now()).message).toBe(refusalMessage(reason))
  })

  it('treats a permission taken back by Stop on the handheld the same way: the next picture is refused', async () => {
    const { open } = scripted(async (n) => (n === 1 ? picture() : stop('no-permission')))
    const { view } = startWith(open)
    await vi.advanceTimersByTimeAsync(800)
    expect(view.running).toBe(false)
    expect(view.snapshot(0, Date.now()).message).toMatch(/Let the computer see this screen/)
  })

  it('stops when the handheld does not answer in time, and does not ask again', async () => {
    const { open, log } = scripted((_n, timeoutMs) => new Promise<LinkAnswer>((resolve) => setTimeout(() => resolve({ kind: 'stop', message: 'The handheld did not finish the picture in time. Nothing was changed. Try again.' }), timeoutMs)))
    const { view } = startWith(open)
    await vi.advanceTimersByTimeAsync(LIVE_REQUEST_TIMEOUT_MS + 100)
    expect(view.running).toBe(false)
    expect(view.snapshot(0, Date.now()).message).toMatch(/in time/)
    expect(log.timeouts).toEqual([LIVE_REQUEST_TIMEOUT_MS])
    await vi.advanceTimersByTimeAsync(3000)
    expect(log.starts).toHaveLength(1)
  })

  it('stops when the connection is lost, with the link sentence', async () => {
    const { open } = scripted(async (n) => (n === 1 ? picture() : { kind: 'stop', message: 'The connection to the handheld dropped before the picture came. Nothing was changed. Try again.' }))
    const { view } = startWith(open)
    await vi.advanceTimersByTimeAsync(800)
    expect(view.snapshot(0, Date.now()).message).toMatch(/dropped/)
  })
})

describe('the live view: by the person', () => {
  it('Stop in the middle of a picture: nothing more is asked, the link is closed, and it says so', async () => {
    const { open, log } = scripted(async (n) => (n === 1 ? picture() : delay(1000, picture())))
    const { view } = startWith(open)
    await vi.advanceTimersByTimeAsync(400)
    expect(log.starts).toHaveLength(2)
    view.stop()
    expect(view.running).toBe(false)
    expect(view.snapshot(0, Date.now()).message).toBe(LIVE_STOPPED)
    expect(log.closed).toBeGreaterThanOrEqual(1)
    await vi.advanceTimersByTimeAsync(3000)
    expect(log.starts).toHaveLength(2)
  })

  it('does nothing when it is not running', () => {
    const view = new LiveView()
    expect(() => view.stop()).not.toThrow()
    expect(view.running).toBe(false)
  })

  it('allows one live view at a time', async () => {
    const { open } = scripted(async () => picture())
    const view = new LiveView()
    const input = { open, configPath: '/unused', turn: 0 as const, now: () => Date.now(), onShown: () => {} }
    expect(view.start(input)).toBe(true)
    expect(view.start(input)).toBe(false)
    view.stop()
  })

  it('keeps the picture shown, for Save the picture shown, until the next start', async () => {
    const { open } = scripted(async () => picture())
    const { view } = startWith(open)
    await vi.advanceTimersByTimeAsync(300)
    const shown = view.current()
    expect(shown).not.toBeNull()
    expect(shown!.png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
    view.stop()
    expect(view.current()).toBe(shown)
  })
})

describe('the live view: a black picture', () => {
  it('is not shown, says so as a note, and the view goes on', async () => {
    const shown: LiveShown[] = []
    const { open } = scripted(async (n) => (n === 1 ? black() : picture()))
    const { view } = startWith(open, shown)
    await vi.advanceTimersByTimeAsync(50)
    expect(view.running).toBe(true)
    expect(shown).toHaveLength(0)
    expect(view.snapshot(0, Date.now()).note).toMatch(/black/)
    await vi.advanceTimersByTimeAsync(600)
    expect(view.running).toBe(true)
    expect(shown).toHaveLength(view.snapshot(0, Date.now()).count)
    view.stop()
  })
})
