/**
 * Pure rules for Game Test Run: the recording format, the limits, the game check (SHA-256),
 * checkpoints and the "stuck" rule. No emulator, no files, no Electron. See docs/game-test-run.md.
 */
import { createHash } from 'node:crypto'

/** Bump this when the recording format changes. Old recordings are refused, not guessed at. */
export const RECORDING_VERSION = 1
export const RECORDING_FORMAT = 'rk-test-run-recording'

/** Game time is counted in frames. Game Boy and GBA both run at about 59.7 frames a second. */
export const FRAMES_PER_SECOND = 60

export const LIMITS = {
  /** A recording is a short list of presses. 512 KiB is far more than 10 hours of presses need. */
  maxRecordingBytes: 512 * 1024,
  /** Press events in one recording. */
  maxPresses: 200_000,
  /** Ten hours of game time at 60 frames a second. */
  maxFrames: 10 * 60 * 60 * FRAMES_PER_SECOND,
  /** Size of a game file that a test run will accept. Larger files are refused before they are read. */
  maxGameBytes: 64 * 1024 * 1024,
  /** A checkpoint (a picture checksum) every minute of game time. */
  checkpointEveryFrames: 60 * FRAMES_PER_SECOND,
  /** No change of picture, sound or game state for this long means stuck. */
  stuckAfterFrames: 10 * FRAMES_PER_SECOND,
  /** The engine's own cap on wall-clock time, so a slow machine cannot run for ever. */
  maxWallMs: 30 * 60 * 1000,
  /** Engine output is read in pieces of at most this many samples. */
  samplesPerMessage: 600,
} as const

export const BUTTONS = ['A', 'B', 'SELECT', 'START', 'RIGHT', 'LEFT', 'UP', 'DOWN', 'R', 'L'] as const
export type Button = (typeof BUTTONS)[number]

export type SystemId = 'gb' | 'gba'

export interface Press {
  /** Frame number, counted from the start of the game (0 is the first frame). */
  frame: number
  button: Button
  down: boolean
}

export interface Recording {
  format: typeof RECORDING_FORMAT
  version: typeof RECORDING_VERSION
  game: { sha256: string; system: SystemId; bytes: number }
  emulator: { name: string; version: string }
  /** Last frame to play. The run stops here even if the game has not stuck. */
  frames: number
  presses: Press[]
}

export type ParseResult = { ok: true; recording: Recording } | { ok: false; reason: string }

const HEX64 = /^[0-9a-f]{64}$/
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._+-]{0,63}$/

function isInt(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
}

/**
 * Reads a recording from text. Checks size first, then shape, then values.
 * Anything unexpected is refused with a plain reason; nothing is guessed.
 */
export function parseRecording(text: string): ParseResult {
  if (typeof text !== 'string') return { ok: false, reason: 'not text' }
  if (Buffer.byteLength(text, 'utf8') > LIMITS.maxRecordingBytes) {
    return { ok: false, reason: 'recording too large' }
  }
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return { ok: false, reason: 'not valid JSON' }
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { ok: false, reason: 'wrong shape' }
  const r = data as Record<string, unknown>
  if (r.format !== RECORDING_FORMAT) return { ok: false, reason: 'not a test-run recording' }
  if (r.version !== RECORDING_VERSION) return { ok: false, reason: `unknown recording version ${String(r.version)}` }

  const game = r.game as Record<string, unknown> | undefined
  if (!game || typeof game !== 'object') return { ok: false, reason: 'missing game' }
  if (typeof game.sha256 !== 'string' || !HEX64.test(game.sha256)) return { ok: false, reason: 'bad SHA-256' }
  if (game.system !== 'gb' && game.system !== 'gba') return { ok: false, reason: 'unknown system' }
  if (!isInt(game.bytes, 1, LIMITS.maxGameBytes)) return { ok: false, reason: 'bad game size' }

  const emu = r.emulator as Record<string, unknown> | undefined
  if (!emu || typeof emu.name !== 'string' || typeof emu.version !== 'string') {
    return { ok: false, reason: 'missing emulator' }
  }
  if (!SAFE_NAME.test(emu.name) || !SAFE_NAME.test(emu.version)) return { ok: false, reason: 'bad emulator name' }

  if (!isInt(r.frames, 1, LIMITS.maxFrames)) return { ok: false, reason: 'frames out of range' }
  if (!Array.isArray(r.presses)) return { ok: false, reason: 'presses is not a list' }
  if (r.presses.length > LIMITS.maxPresses) return { ok: false, reason: 'too many presses' }

  const presses: Press[] = []
  let lastFrame = -1
  for (const p of r.presses as unknown[]) {
    if (!p || typeof p !== 'object') return { ok: false, reason: 'bad press' }
    const q = p as Record<string, unknown>
    if (!isInt(q.frame, 0, LIMITS.maxFrames)) return { ok: false, reason: 'press frame out of range' }
    if (q.frame < lastFrame) return { ok: false, reason: 'presses not in frame order' }
    if (q.frame >= (r.frames as number)) return { ok: false, reason: 'press after the last frame' }
    if (typeof q.button !== 'string' || !(BUTTONS as readonly string[]).includes(q.button)) {
      return { ok: false, reason: 'unknown button' }
    }
    if (typeof q.down !== 'boolean') return { ok: false, reason: 'bad press state' }
    lastFrame = q.frame
    presses.push({ frame: q.frame, button: q.button as Button, down: q.down })
  }

  return {
    ok: true,
    recording: {
      format: RECORDING_FORMAT,
      version: RECORDING_VERSION,
      game: { sha256: game.sha256, system: game.system, bytes: game.bytes },
      emulator: { name: emu.name, version: emu.version },
      frames: r.frames,
      presses,
    },
  }
}

/** SHA-256 of the exact bytes, as lowercase hex. */
export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/** Refuses a game whose size or SHA-256 is not the one the recording was made with. */
export function checkGame(
  bytes: Uint8Array,
  recording: Recording,
): { ok: true } | { ok: false; reason: 'too-large' | 'wrong-size' | 'wrong-sha256' } {
  if (bytes.byteLength > LIMITS.maxGameBytes) return { ok: false, reason: 'too-large' }
  if (bytes.byteLength !== recording.game.bytes) return { ok: false, reason: 'wrong-size' }
  if (sha256Hex(bytes) !== recording.game.sha256) return { ok: false, reason: 'wrong-sha256' }
  return { ok: true }
}

/** What the emulator reports for one frame. Hashes are short hex strings; the core computes them. */
export interface FrameSample {
  frame: number
  pictureHash: string
  soundHash: string
  /** Hash of the game's own state (memory and CPU). Changes when the game reacts to a press. */
  stateHash: string
  /** True when at least one press was sent to the game on this frame. */
  pressed: boolean
}

export interface Stuck {
  /** The last frame where picture, sound or game state changed. */
  lastActivityFrame: number
  /** The frame where the rule says it is stuck: last activity plus the limit. */
  stuckAtFrame: number
}

/**
 * Stuck means: no change of picture, no change of sound and no change of game state for
 * LIMITS.stuckAfterFrames. A still menu that reacts to presses is not stuck, because its game state changes.
 * "Unresponsive" is a separate, weaker signal: presses were sent for that long but the game state never changed.
 */
export class StuckWatch {
  private lastPicture = -1
  private lastSound = -1
  private lastState = -1
  private lastFrame = -1
  private lastPressFrame = -1
  private lastPictureHash: string | null = null
  private lastSoundHash: string | null = null
  private lastStateHash: string | null = null
  private stuck: Stuck | null = null
  private unresponsiveAt: number | null = null

  constructor(private readonly limitFrames: number = LIMITS.stuckAfterFrames) {}

  /** Frames must come in order. Throws if they do not: that is a bug in the caller, not a game problem. */
  see(s: FrameSample): void {
    if (s.frame <= this.lastFrame) throw new Error('frames out of order')
    this.lastFrame = s.frame
    if (this.lastPictureHash === null) this.lastPictureHash = s.pictureHash
    if (this.lastSoundHash === null) this.lastSoundHash = s.soundHash
    if (this.lastStateHash === null) this.lastStateHash = s.stateHash
    if (s.pictureHash !== this.lastPictureHash) {
      this.lastPicture = s.frame
      this.lastPictureHash = s.pictureHash
    }
    if (s.soundHash !== this.lastSoundHash) {
      this.lastSound = s.frame
      this.lastSoundHash = s.soundHash
    }
    if (s.stateHash !== this.lastStateHash) {
      this.lastState = s.frame
      this.lastStateHash = s.stateHash
    }
    if (s.pressed) this.lastPressFrame = s.frame

    const lastActivity = Math.max(this.lastPicture, this.lastSound, this.lastState, 0)
    if (!this.stuck && s.frame - lastActivity >= this.limitFrames) {
      this.stuck = { lastActivityFrame: lastActivity, stuckAtFrame: lastActivity + this.limitFrames }
    }
    const lastResponse = Math.max(this.lastState, 0)
    if (this.unresponsiveAt === null && this.lastPressFrame >= 0 && s.frame - lastResponse >= this.limitFrames) {
      this.unresponsiveAt = lastResponse + this.limitFrames
    }
  }

  get result(): { stuck: Stuck | null; unresponsiveAtFrame: number | null } {
    return { stuck: this.stuck, unresponsiveAtFrame: this.unresponsiveAt }
  }
}

export interface Checkpoint {
  frame: number
  pictureHash: string
}

/** Checkpoints are the picture hashes at fixed frames. Same recording, same game: same list. */
export function checkpointsFrom(samples: FrameSample[], every = LIMITS.checkpointEveryFrames): Checkpoint[] {
  const out: Checkpoint[] = []
  for (const s of samples) {
    if (s.frame % every === 0) out.push({ frame: s.frame, pictureHash: s.pictureHash })
  }
  return out
}

/** The first checkpoint where two runs differ, or null when they agree on every shared checkpoint and length. */
export function firstDivergence(a: Checkpoint[], b: Checkpoint[]): Checkpoint | null {
  const n = Math.min(a.length, b.length)
  for (let i = 0; i < n; i++) {
    const x = a[i]
    const y = b[i]
    if (!x || !y || x.frame !== y.frame || x.pictureHash !== y.pictureHash) return x ?? y ?? null
  }
  if (a.length !== b.length) return (a[n] ?? b[n]) ?? null
  return null
}
