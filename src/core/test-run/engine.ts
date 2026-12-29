/**
 * Runs one test in its own process, with a time limit, a heap limit, and no file access beyond the
 * game bytes and the core it is given. Network blocking is NOT done here yet (see docs/game-test-run.md). Everything the child sends is checked as untrusted data.
 * Rules and limits live in rules.ts.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  LIMITS,
  checkGame,
  checkpointsFrom,
  parseRecording,
  StuckWatch,
  type Checkpoint,
  type FrameSample,
  type Recording,
  type Stuck,
} from './rules.js'

export type TestOutcome =
  | { status: 'passed'; frames: number; checkpoints: Checkpoint[] }
  | { status: 'stuck'; stuck: Stuck; checkpoints: Checkpoint[] }
  | { status: 'unresponsive'; atFrame: number; checkpoints: Checkpoint[] }
  | {
      status: 'failed'
      reason:
        | 'refused-recording'
        | 'too-large'
        | 'wrong-size'
        | 'wrong-sha256'
        | 'no-emulator'
        | 'core-error'
        | 'engine-nonsense'
        | 'engine-error'
        | 'timeout'
        | 'stopped'
    }

export interface RunOptions {
  /** The recording as text. It is checked again here, never trusted from the caller. */
  recordingText: string
  /** The exact game bytes. */
  game: Uint8Array
  /** The emulator core module (absolute path). Undefined means no emulator is installed yet. */
  coreFile?: string
  /** A different child script, for tests of the parent only. Undefined uses engine-child.mjs. */
  childScript?: string
  signal?: AbortSignal
  wallMs?: number
  /** Heap limit for the child, in MB. */
  heapMb?: number
}

const CHILD = fileURLToPath(new URL('./engine-child.mjs', import.meta.url))
const HEX16 = /^[0-9a-f]{16}$/
const MAX_LINE = 256 * 1024

export async function runTest(opts: RunOptions): Promise<TestOutcome> {
  const parsed = parseRecording(opts.recordingText)
  if (!parsed.ok) return { status: 'failed', reason: 'refused-recording' }
  const rec: Recording = parsed.recording

  const check = checkGame(opts.game, rec)
  if (!check.ok) return { status: 'failed', reason: check.reason }

  if (!opts.coreFile && !opts.childScript) return { status: 'failed', reason: 'no-emulator' }

  const header = Buffer.from(
    JSON.stringify({
      frames: rec.frames,
      presses: rec.presses,
      checkpointEvery: LIMITS.checkpointEveryFrames,
      samplesPerMessage: LIMITS.samplesPerMessage,
    }),
    'utf8',
  )
  const len = Buffer.alloc(4)
  len.writeUInt32BE(header.length, 0)

  const child = spawn(
    process.execPath,
    [
      `--max-old-space-size=${opts.heapMb ?? 256}`,
      '--permission',
      `--allow-fs-read=${opts.childScript ?? CHILD}`,
      ...(opts.coreFile ? [`--allow-fs-read=${opts.coreFile}`] : []),
      opts.childScript ?? CHILD,
      ...(opts.coreFile ? [opts.coreFile] : []),
    ],
    { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, env: {} },
  )
  const driven = await drive(child, rec, [len, header, Buffer.from(opts.game)], opts)
  return driven.outcome
}

export interface Driven {
  outcome: TestOutcome
  samples: FrameSample[]
}

export function drive(
  child: ChildProcess,
  rec: Recording,
  input: Buffer[],
  opts: { signal?: AbortSignal; wallMs?: number },
): Promise<Driven> {
  return new Promise<Driven>((resolve) => {
    const watch = new StuckWatch()
    const samples: FrameSample[] = []
    let buffered = ''
    let lastFrame = -1
    let seen = 0
    let settled = false
    let unresponsiveAt: number | null = null
    let killedBy: 'timeout' | 'stopped' | 'stuck' | 'nonsense' | 'silent' | null = null
    let idle: ReturnType<typeof setTimeout> | null = null

    const finish = (outcome: TestOutcome) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (idle) clearTimeout(idle)
      opts.signal?.removeEventListener('abort', onAbort)
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
      resolve({ outcome, samples })
    }

    const kill = (why: typeof killedBy) => {
      killedBy = why
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    }

    const onAbort = () => {
      kill('stopped')
      finish({ status: 'failed', reason: 'stopped' })
    }
    const timer = setTimeout(() => {
      kill('timeout')
      finish({ status: 'failed', reason: 'timeout' })
    }, opts.wallMs ?? LIMITS.maxWallMs)
    if (opts.signal?.aborted) {
      onAbort()
      return
    }
    opts.signal?.addEventListener('abort', onAbort, { once: true })

    const nonsense = () => {
      kill('nonsense')
      finish({ status: 'failed', reason: 'engine-nonsense' })
    }

    const accept = (line: string): boolean => {
      if (line.length > MAX_LINE) return false
      let msg: unknown
      try {
        msg = JSON.parse(line)
      } catch {
        return false
      }
      if (!msg || typeof msg !== 'object') return false
      const m = msg as Record<string, unknown>
      if (m.t === 'ready') return true
      if (m.t === 'error') {
        finish({ status: 'failed', reason: m.reason === 'no emulator core is installed' ? 'no-emulator' : 'core-error' })
        return true
      }
      if (m.t === 'done') {
        if (m.frames !== rec.frames || seen !== rec.frames) return false
        const checkpoints = checkpointsFrom(samples)
        if (unresponsiveAt !== null) {
          finish({ status: 'unresponsive', atFrame: unresponsiveAt, checkpoints })
          return true
        }
        finish({ status: 'passed', frames: rec.frames, checkpoints })
        return true
      }
      if (m.t !== 'samples' || !Array.isArray(m.items) || m.items.length === 0) return false
      if (m.items.length > LIMITS.samplesPerMessage) return false
      for (const it of m.items as unknown[]) {
        if (!Array.isArray(it) || it.length !== 5) return false
        const [frame, pic, snd, st, pr] = it as unknown[]
        if (typeof frame !== 'number' || !Number.isInteger(frame)) return false
        if (frame <= lastFrame || frame < 0 || frame >= rec.frames) return false
        if (typeof pic !== 'string' || !HEX16.test(pic)) return false
        if (typeof snd !== 'string' || !HEX16.test(snd)) return false
        if (typeof st !== 'string' || !HEX16.test(st)) return false
        if (pr !== 0 && pr !== 1) return false
        lastFrame = frame
        seen++
        const sample: FrameSample = { frame, pictureHash: pic, soundHash: snd, stateHash: st, pressed: pr === 1 }
        samples.push(sample)
        watch.see(sample)
        const r = watch.result
        if (r.stuck) {
          const checkpoints = checkpointsFrom(samples)
          kill('stuck')
          finish({ status: 'stuck', stuck: r.stuck, checkpoints })
          return true
        }
        unresponsiveAt = r.unresponsiveAtFrame
      }
      return true
    }

    child.stdout?.setEncoding('utf8')
    // No output for a minute means the program has stopped responding (seen on Windows for an illegal instruction:
    // no output, no exit). The run is killed and reported as a core error. Normal runs send output every fraction of a second.
    const SILENT_MS = 60_000
    const resetIdle = () => {
      if (idle) clearTimeout(idle)
      idle = setTimeout(() => {
        if (settled) return
        kill('silent')
        finish({ status: 'failed', reason: 'core-error' })
      }, SILENT_MS)
    }
    resetIdle()
    child.stdout?.on('data', (chunk: string) => {
      if (settled) return
      resetIdle()
      buffered += chunk
      if (buffered.length > MAX_LINE * 2) return nonsense()
      let nl: number
      while ((nl = buffered.indexOf('\n')) >= 0) {
        const line = buffered.slice(0, nl)
        buffered = buffered.slice(nl + 1)
        if (!accept(line)) return nonsense()
        if (settled) return
      }
    })
    child.on('error', () => finish({ status: 'failed', reason: 'engine-error' }))
    // A child that exits without a 'done' or 'error' line died inside the core (seen on Windows for an illegal
    // instruction). Its pipes can stay open for a while, so a short grace period is given for 'close', then the run ends.
    child.on('exit', (code) => {
      if (settled) return
      setTimeout(() => {
        if (settled) return
        if (killedBy === 'stopped') return finish({ status: 'failed', reason: 'stopped' })
        if (killedBy === 'timeout') return finish({ status: 'failed', reason: 'timeout' })
        finish({ status: 'failed', reason: code === 0 ? 'engine-nonsense' : 'core-error' })
      }, 2000).unref()
    })
    // 'close', not 'exit': a process can have ended while its last lines are still on their way here.
    child.on('close', (code) => {
      if (settled) return
      if (killedBy === 'stopped') return finish({ status: 'failed', reason: 'stopped' })
      if (killedBy === 'timeout') return finish({ status: 'failed', reason: 'timeout' })
      finish({ status: 'failed', reason: code === 0 ? 'engine-nonsense' : 'core-error' })
    })
    child.stdin?.on('error', () => {
      /* the child may exit first; its exit is handled above */
    })
    for (const chunk of input) child.stdin?.write(chunk)
    child.stdin?.end()
  })
}
