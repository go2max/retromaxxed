/**
 * Runs one game with the native libmgba harness, in its own process, and judges the run.
 * The harness is found by the caller (path); this file never downloads or builds it.
 * The game bytes go into a fresh folder that is removed afterwards. Output is checked the same way as engine.ts.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkGame, LIMITS, parseRecording, sha256Hex, type Button, type Press, type Recording, RECORDING_FORMAT, RECORDING_VERSION, type SystemId } from './rules.js'
import { drive, type TestOutcome } from './engine.js'
import { judgeRun, type Verdict } from './verdict.js'

/** Bit numbers the harness uses. Same for Game Boy and GBA: A, B, Select, Start, Right, Left, Up, Down, R, L. */
export const KEY_BIT: Record<Button, number> = {
  A: 0,
  B: 1,
  SELECT: 2,
  START: 3,
  RIGHT: 4,
  LEFT: 5,
  UP: 6,
  DOWN: 7,
  R: 8,
  L: 9,
}

export interface NativeReport {
  outcome: TestOutcome
  verdict: Verdict
}

export async function runNative(opts: {
  harnessPath: string
  game: Uint8Array
  system: SystemId
  presses: Press[]
  frames: number
  /** The SHA-256 the recording was made for. Required: the run refuses any other game. */
  expectedSha256: string
  signal?: AbortSignal
  wallMs?: number
}): Promise<NativeReport> {
  const frames = opts.frames
  if (sha256Hex(opts.game) !== opts.expectedSha256) throw new Error('wrong-sha256')
  const rec: Recording = {
    format: RECORDING_FORMAT,
    version: RECORDING_VERSION,
    game: { sha256: opts.expectedSha256, system: opts.system, bytes: opts.game.byteLength },
    emulator: { name: 'libmgba', version: '0.11.0' },
    frames,
    presses: opts.presses,
  }
  const parsed = parseRecording(JSON.stringify(rec))
  if (!parsed.ok) throw new Error(`plan refused: ${parsed.reason}`)
  const check = checkGame(opts.game, parsed.recording)
  if (!check.ok) throw new Error(`game refused: ${check.reason}`)
  if (opts.game.byteLength > LIMITS.maxGameBytes) throw new Error('game too large')

  const dir = await mkdtemp(join(tmpdir(), 'rk-test-run-'))
  let child: ChildProcess | null = null
  const gamePath = join(dir, opts.system === 'gb' ? 'game.gb' : 'game.gba')
  try {
    await writeFile(gamePath, opts.game, { mode: 0o600 })
    const plan = [`frames ${frames}`]
    for (const p of opts.presses) plan.push(`P ${p.frame} ${KEY_BIT[p.button]} ${p.down ? 1 : 0}`)
    child = spawn(opts.harnessPath, [gamePath, opts.system], {
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
      env: {},
      cwd: dir,
    })
    const driven = await drive(child, parsed.recording, [Buffer.from(plan.join('\n') + '\n', 'utf8')], {
      signal: opts.signal,
      wallMs: opts.wallMs ?? LIMITS.maxWallMs,
    })
    const coreError = driven.outcome.status === 'failed' && driven.outcome.reason === 'core-error'
    const stuck = driven.outcome.status === 'stuck' ? driven.outcome.stuck : null
    const framesRun = driven.samples.length
    const verdict = judgeRun({ samples: driven.samples, presses: opts.presses, framesRun, stuck, coreError })
    return { outcome: driven.outcome, verdict }
  } finally {
    // Windows keeps the game file locked until the program has really exited, so the folder is removed after that,
    // with a few retries.
    if (child && child.exitCode === null && child.signalCode === null) {
      await Promise.race([once(child, 'exit').catch(() => undefined), new Promise((r) => setTimeout(r, 5000).unref())])
    }
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
}

