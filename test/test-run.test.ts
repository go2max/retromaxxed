import { describe, expect, it } from 'vitest'
import type { ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'
import {
  LIMITS,
  RECORDING_FORMAT,
  RECORDING_VERSION,
  StuckWatch,
  checkGame,
  checkpointsFrom,
  firstDivergence,
  parseRecording,
  sha256Hex,
  type FrameSample,
  type Recording,
} from '../src/core/test-run/rules'
import { drive, runTest } from '../src/core/test-run/engine'

const SIM = fileURLToPath(new URL('./fixtures/test-run/sim-core.mjs', import.meta.url))
const NONSENSE_CHILD = fileURLToPath(new URL('./fixtures/test-run/nonsense-child.mjs', import.meta.url))
const enc = new TextEncoder()

function gameFor(mode: string): Uint8Array {
  return enc.encode(`SIMGAME ${mode}\n` + 'x'.repeat(64))
}

function recordingFor(game: Uint8Array, frames: number, presses: Recording['presses'] = []): Recording {
  return {
    format: RECORDING_FORMAT,
    version: RECORDING_VERSION,
    game: { sha256: sha256Hex(game), system: 'gb', bytes: game.byteLength },
    emulator: { name: 'sim', version: '1' },
    frames,
    presses,
  }
}

/** Every 300 frames (5 seconds of game time) press A down, then up. */
function periodicPresses(frames: number): Recording['presses'] {
  const out: Recording['presses'] = []
  for (let f = 300; f < frames; f += 300) {
    out.push({ frame: f, button: 'A', down: true })
    out.push({ frame: f + 1, button: 'A', down: false })
  }
  return out
}

function run(game: Uint8Array, rec: Recording, extra: Partial<Parameters<typeof runTest>[0]> = {}) {
  return runTest({ recordingText: JSON.stringify(rec), game, coreFile: SIM, ...extra })
}

describe('recording format', () => {
  const game = gameFor('good')
  const rec = recordingFor(game, 100, [{ frame: 5, button: 'A', down: true }])

  it('accepts a good recording', () => {
    const r = parseRecording(JSON.stringify(rec))
    expect(r.ok).toBe(true)
  })

  it('refuses a recording that is too large before it is parsed', () => {
    const big = JSON.stringify(rec) + ' '.repeat(LIMITS.maxRecordingBytes)
    expect(parseRecording(big)).toEqual({ ok: false, reason: 'recording too large' })
  })

  it('refuses another version, a bad SHA-256, unknown buttons and presses out of order', () => {
    expect(parseRecording(JSON.stringify({ ...rec, version: 2 })).ok).toBe(false)
    expect(parseRecording(JSON.stringify({ ...rec, game: { ...rec.game, sha256: 'ABC' } })).ok).toBe(false)
    expect(parseRecording(JSON.stringify({ ...rec, presses: [{ frame: 1, button: 'X', down: true }] })).ok).toBe(false)
    expect(
      parseRecording(
        JSON.stringify({
          ...rec,
          presses: [
            { frame: 9, button: 'A', down: true },
            { frame: 2, button: 'A', down: false },
          ],
        }),
      ).ok,
    ).toBe(false)
  })

  it('refuses text that is not JSON', () => {
    expect(parseRecording('{ not json').ok).toBe(false)
  })
})

describe('game check', () => {
  it('refuses a game whose SHA-256 is not the recorded one', () => {
    const game = gameFor('good')
    const other = gameFor('menu')
    const rec = recordingFor(game, 10)
    expect(checkGame(other, rec)).toEqual({ ok: false, reason: 'wrong-sha256' })
    expect(checkGame(game, rec)).toEqual({ ok: true })
  })
})

describe('stuck rule', () => {
  function feed(
    watch: StuckWatch,
    frames: number,
    f: (frame: number) => Partial<FrameSample> = () => ({}),
  ) {
    for (let frame = 0; frame < frames; frame++) {
      watch.see({
        frame,
        pictureHash: 'a'.repeat(16),
        soundHash: 'b'.repeat(16),
        stateHash: 'c'.repeat(16),
        pressed: false,
        ...f(frame),
      })
    }
  }

  it('is not stuck while the picture moves', () => {
    const w = new StuckWatch()
    feed(w, 5000, (f) => ({ pictureHash: f.toString(16).padStart(16, '0') }))
    expect(w.result.stuck).toBeNull()
  })

  it('is stuck when picture, sound and state stop for the limit', () => {
    const w = new StuckWatch(600)
    feed(w, 3000, (f) => (f < 1000 ? { pictureHash: f.toString(16).padStart(16, '0') } : {}))
    // The fixed default hash at frame 1000 is a change from the last moving frame (999), so activity ends at 1000.
    expect(w.result.stuck).toEqual({ lastActivityFrame: 1000, stuckAtFrame: 1600 })
  })

  it('is not stuck for a still menu that reacts to presses', () => {
    const w = new StuckWatch(600)
    feed(w, 3000, (f) => (f % 300 === 0 ? { stateHash: f.toString(16).padStart(16, '0'), pressed: true } : {}))
    expect(w.result.stuck).toBeNull()
  })

  it('reports unresponsive (not stuck) when the picture moves but presses change nothing', () => {
    const w = new StuckWatch(600)
    feed(w, 3000, (f) => ({
      pictureHash: f.toString(16).padStart(16, '0'),
      stateHash: 'c'.repeat(16),
      pressed: f % 300 === 0,
    }))
    expect(w.result.stuck).toBeNull()
    expect(w.result.unresponsiveAtFrame).not.toBeNull()
  })

  it('refuses frames out of order', () => {
    const w = new StuckWatch()
    w.see({ frame: 5, pictureHash: '0'.repeat(16), soundHash: '0'.repeat(16), stateHash: '0'.repeat(16), pressed: false })
    expect(() =>
      w.see({ frame: 5, pictureHash: '0'.repeat(16), soundHash: '0'.repeat(16), stateHash: '0'.repeat(16), pressed: false }),
    ).toThrow()
  })
})

describe('checkpoints', () => {
  it('same samples give the same checkpoints; the first difference is reported', () => {
    const mk = (pic: (f: number) => string) =>
      Array.from({ length: 3 * LIMITS.checkpointEveryFrames + 1 }, (_, frame) => ({
        frame,
        pictureHash: pic(frame),
        soundHash: '0'.repeat(16),
        stateHash: '0'.repeat(16),
        pressed: false,
      }))
    const a = checkpointsFrom(mk(() => '1'.repeat(16)))
    const b = checkpointsFrom(mk(() => '1'.repeat(16)))
    expect(a).toEqual(b)
    expect(firstDivergence(a, b)).toBeNull()
    const c = checkpointsFrom(mk((f) => (f >= LIMITS.checkpointEveryFrames ? '2'.repeat(16) : '1'.repeat(16))))
    expect(firstDivergence(a, c)?.frame).toBe(LIMITS.checkpointEveryFrames)
  })
})

describe('engine', () => {
  it('a good game runs to the end and passes', async () => {
    const game = gameFor('good')
    const out = await run(game, recordingFor(game, 1200))
    expect(out).toMatchObject({ status: 'passed', frames: 1200 })
  })

  it('a game that hangs on purpose is found at the right time (within one second)', async () => {
    const freeze = 1800
    const game = gameFor(`hang:${freeze}`)
    const out = await run(game, recordingFor(game, 6000))
    expect(out.status).toBe('stuck')
    if (out.status !== 'stuck') return
    // Expected: 10 seconds after the last change, which is at frame freeze - 1.
    const expected = freeze - 1 + LIMITS.stuckAfterFrames
    expect(Math.abs(out.stuck.stuckAtFrame - expected)).toBeLessThanOrEqual(60)
  })

  it('a still menu that reacts to presses is not called stuck', async () => {
    const game = gameFor('menu')
    const frames = 3000
    const out = await run(game, recordingFor(game, frames, periodicPresses(frames)))
    expect(out).toMatchObject({ status: 'passed' })
  })

  it('a game that jumps into garbage is not called stuck; presses get no answer', async () => {
    const game = gameFor('garbage:600')
    const frames = 3000
    const out = await run(game, recordingFor(game, frames, periodicPresses(frames)))
    expect(out.status).toBe('unresponsive')
  })

  it('waits for a button sequence before it goes on', async () => {
    const game = gameFor('wait:UP,DOWN,A')
    const seq: Recording['presses'] = [
      { frame: 10, button: 'UP', down: true },
      { frame: 20, button: 'DOWN', down: true },
      { frame: 30, button: 'A', down: true },
    ]
    const frames = 2000
    expect((await run(game, recordingFor(game, frames, seq)))).toMatchObject({ status: 'passed' })
    const wrong = await run(game, recordingFor(game, frames, [{ frame: 10, button: 'A', down: true }]))
    expect(wrong.status).toBe('stuck')
  })

  it('the same recording gives the same checkpoints twice', async () => {
    const game = gameFor('good')
    const rec = recordingFor(game, 2 * LIMITS.checkpointEveryFrames + 5)
    const a = await run(game, rec)
    const b = await run(game, rec)
    expect(a.status).toBe('passed')
    expect(a).toEqual(b)
  })

  it('reads the last lines of an engine that has already ended', async () => {
    // A stand-in for a process: it ends first, and its last output arrives after that.
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stdin: new PassThrough(), exitCode: 0, signalCode: null, kill: () => true })
    const game = gameFor('good')
    const driven = drive(child as unknown as ChildProcess, recordingFor(game, 1), [], {})
    child.emit('exit', 0)
    const h = '0'.repeat(16)
    child.stdout.write(`{"t":"samples","items":[[0,"${h}","${h}","${h}",0]]}\n{"t":"done","frames":1}\n`)
    await new Promise((r) => setImmediate(r))
    child.emit('close', 0)
    expect((await driven).outcome.status).toBe('passed')
  })

  it('refuses a game with the wrong SHA-256 without starting the engine', async () => {
    const game = gameFor('good')
    const rec = recordingFor(gameFor('menu'), 10)
    expect(await run(game, rec)).toEqual({ status: 'failed', reason: 'wrong-sha256' })
  })

  it('refuses a recording that is too large', async () => {
    const game = gameFor('good')
    const text = JSON.stringify(recordingFor(game, 10)) + ' '.repeat(LIMITS.maxRecordingBytes)
    expect(await runTest({ recordingText: text, game, coreFile: SIM })).toEqual({
      status: 'failed',
      reason: 'refused-recording',
    })
  })

  it('says so when no emulator is installed', async () => {
    const game = gameFor('good')
    expect(await runTest({ recordingText: JSON.stringify(recordingFor(game, 10)), game })).toEqual({
      status: 'failed',
      reason: 'no-emulator',
    })
  })

  it('a core that throws is a failed run, not a freeze', async () => {
    const game = gameFor('crash:100')
    const out = await run(game, recordingFor(game, 500))
    expect(out).toEqual({ status: 'failed', reason: 'core-error' })
  })

  it('a core that returns nonsense is a failed run', async () => {
    const game = gameFor('nonsense')
    const out = await run(game, recordingFor(game, 50))
    expect(out).toEqual({ status: 'failed', reason: 'core-error' })
  })

  it('an engine that prints nonsense is refused and killed', async () => {
    const game = gameFor('good')
    const out = await run(game, recordingFor(game, 50), { childScript: NONSENSE_CHILD })
    expect(out).toEqual({ status: 'failed', reason: 'engine-nonsense' })
  })

  it('an engine that runs too long is stopped at the time limit', async () => {
    const game = gameFor('spin:100')
    const t0 = Date.now()
    const out = await run(game, recordingFor(game, 500), { wallMs: 2000 })
    expect(out).toEqual({ status: 'failed', reason: 'timeout' })
    expect(Date.now() - t0).toBeLessThan(15_000)
  })

  it('an engine stopped in the middle is killed cleanly', async () => {
    const game = gameFor('spin:100')
    const ctl = new AbortController()
    const p = run(game, recordingFor(game, 500), { signal: ctl.signal, wallMs: 60_000 })
    setTimeout(() => ctl.abort(), 1000)
    const t0 = Date.now()
    expect(await p).toEqual({ status: 'failed', reason: 'stopped' })
    expect(Date.now() - t0).toBeLessThan(10_000)
  })

  it('a core cannot read files it was not given (the read is refused, the run still goes on)', async () => {
    // The fixture throws if its read of /etc/hostname succeeds, so a pass proves the read was refused.
    const game = gameFor('snoop')
    const out = await run(game, recordingFor(game, 20))
    expect(out).toMatchObject({ status: 'passed', frames: 20 })
  })
})
