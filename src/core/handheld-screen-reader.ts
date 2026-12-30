import { spawn } from 'node:child_process'
import readerSource from '../../handheld/screen-reader.py?raw'
import { checkFrameSpec, framePicture, FRAME_LIMITS, type FrameSpec, type Turn } from './handheld-screen-picture'

/**
 * One picture of the handheld's screen (issue #358, first step). The reader is a short Python script kept in
 * handheld/screen-reader.py. It is sent over the app's own SSH link on standard input, so nothing is written on the
 * handheld. It runs as root through sudo, changes nothing, and prints a header line and then the raw frame.
 * Not tried on a real handheld yet.
 */

/** The command the handheld runs. The script comes in on standard input. */
export const READER_COMMAND = 'sudo -n python3 -I -'
export const READER_TIME_MS = 20_000
export const HEADER_LIMIT_BYTES = 4096
const STDERR_LIMIT = 4096
const NEWLINE = 0x0a

/** What the reader says when it refuses, as its own short code. Each has one plain sentence below. */
const READER_REFUSALS: Record<string, string> = {
  'no-drm': 'The handheld has no display device to read, so no picture was taken. Nothing was changed.',
  'no-kms': 'The handheld would not let the reader ask about its screen, so no picture was taken. Nothing was changed.',
  'no-plane': 'The handheld did not show a screen that the reader could read, so no picture was taken. Nothing was changed.',
  'no-full-plane': 'The screen is drawn in more than one part, and none of them covers the whole screen. No picture was taken.',
  modifier: 'The screen uses a compressed or tiled layout that this app cannot read yet. No picture was taken.',
  format: 'The screen uses a picture format this app does not know yet, so no picture was drawn.',
  'no-handle': 'The handheld would not give the reader the screen buffer. Its user may need full rights. Nothing was changed.',
  reflect: 'The screen is mirrored, which this app cannot turn back yet. No picture was taken.',
  rotation: 'The screen turns in more than one way, which this app cannot read yet. No picture was taken.',
  size: 'The screen buffer has a size this app does not expect. No picture was drawn.',
  'too-big': 'The screen is bigger than a handheld screen, so no picture was taken.',
  timeout: 'The handheld did not finish the picture in time. Nothing was changed. Try again.',
  'read-failed': 'The handheld could not read its screen. Nothing was changed. Try again.'
}

const LINK_MESSAGE = 'The connection to the handheld dropped before the picture came. Nothing was changed. Try again.'
const NO_PYTHON = 'The handheld has no python3, so no picture can be taken. Nothing was changed.'
const SUDO_PASSWORD = 'The handheld asks for a password for sudo, so no picture can be taken. Nothing was changed.'
const BLACK = 'The picture is black. The screen may be off, or nothing is drawn on it yet. Nothing was saved.'

export type RunOutcome =
  | { kind: 'exit'; code: number | null; stdout: Buffer; stderr: string }
  | { kind: 'too-big' }
  | { kind: 'stopped' }
  | { kind: 'timeout' }
  | { kind: 'missing' }

export interface RunInput {
  source: string
  maxBytes: number
  timeoutMs: number
  signal: AbortSignal
}

/** Runs the reader. The real one runs ssh; tests pass a fake. */
export type ReaderRun = (input: RunInput) => Promise<RunOutcome>

export interface Header {
  spec: FrameSpec
  blended: boolean
  notes: string[]
}

export type HeaderResult = { ok: true; header: Header } | { ok: false; reason: string }

const FORMATS = ['rgb565', 'xrgb8888'] as const
const TURNS = [0, 90, 180, 270] as const

/**
 * Reads the header line the reader prints first. Anything that is not exactly the expected shape is refused, with
 * the reason the reader gave when it refused itself.
 */
export function parseHeader(line: string): HeaderResult {
  if (Buffer.byteLength(line, 'utf8') > HEADER_LIMIT_BYTES) return { ok: false, reason: 'bad-header' }
  let value: unknown
  try {
    value = JSON.parse(line)
  } catch {
    return { ok: false, reason: 'bad-header' }
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return { ok: false, reason: 'bad-header' }
  const h = value as Record<string, unknown>
  if (h.ok === false) return { ok: false, reason: typeof h.reason === 'string' && h.reason in READER_REFUSALS ? h.reason : 'bad-header' }
  if (h.ok !== true) return { ok: false, reason: 'bad-header' }
  const int = (v: unknown) => (typeof v === 'number' && Number.isSafeInteger(v) ? v : NaN)
  const width = int(h.width)
  const height = int(h.height)
  const stride = int(h.stride)
  if (!FORMATS.includes(h.format as (typeof FORMATS)[number]) || !TURNS.includes(h.turn as Turn)) return { ok: false, reason: 'bad-header' }
  if (typeof h.blended !== 'boolean' || !Array.isArray(h.notes) || h.notes.length > 5) return { ok: false, reason: 'bad-header' }
  const notes = h.notes.map((n) => (typeof n === 'string' ? n.slice(0, 240) : ''))
  if (notes.some((n) => n === '')) return { ok: false, reason: 'bad-header' }
  const spec: FrameSpec = { width, height, format: h.format as FrameSpec['format'], stride, turn: h.turn as Turn }
  const check = checkFrameSpec(spec)
  if (!check.ok) return { ok: false, reason: 'size' }
  return { ok: true, header: { spec, blended: h.blended, notes } }
}

export function refusalMessage(reason: string): string {
  return READER_REFUSALS[reason] ?? 'No picture was taken. Nothing was changed.'
}

/** True when every drawn colour is black. The unused byte of XRGB8888 is not counted. */
export function isBlackFrame(frame: Buffer, spec: FrameSpec): boolean {
  const bpp = spec.format === 'rgb565' ? 2 : 4
  for (let y = 0; y < spec.height; y++) {
    const row = y * spec.stride
    for (let x = 0; x < spec.width; x++) {
      const at = row + x * bpp
      if (spec.format === 'rgb565') {
        if ((frame[at] ?? 0) !== 0 || (frame[at + 1] ?? 0) !== 0) return false
      } else if ((frame[at] ?? 0) !== 0 || (frame[at + 1] ?? 0) !== 0 || (frame[at + 2] ?? 0) !== 0) return false
    }
  }
  return true
}

export type PictureOutcome =
  | { ok: true; png: Buffer; width: number; height: number; notes: string[]; blended: boolean; turn: Turn }
  | { ok: false; message: string }

/** Turns the reader's output into a picture. `extraTurn` is the Turn button's quarter turns, added to the plane's own turn. */
export function pictureFromOutput(outcome: RunOutcome, extraTurn: Turn): PictureOutcome {
  if (outcome.kind === 'stopped') return { ok: false, message: 'The picture was stopped. Nothing was changed.' }
  if (outcome.kind === 'timeout') return { ok: false, message: READER_REFUSALS.timeout! }
  if (outcome.kind === 'too-big') return { ok: false, message: READER_REFUSALS['too-big']! }
  if (outcome.kind === 'missing') return { ok: false, message: 'ssh is not on this computer, so no picture can be taken. Install OpenSSH, then try again.' }
  if (outcome.stderr.includes('password is required')) return { ok: false, message: SUDO_PASSWORD }
  if (outcome.code === 127 || /python3: (command )?not found/.test(outcome.stderr)) return { ok: false, message: NO_PYTHON }
  if (outcome.code === 255 || outcome.code === null) return { ok: false, message: LINK_MESSAGE }
  const at = outcome.stdout.indexOf(NEWLINE)
  if (at < 0 || at > HEADER_LIMIT_BYTES) return { ok: false, message: 'The picture from the handheld could not be read. Nothing was drawn.' }
  const parsed = parseHeader(outcome.stdout.subarray(0, at).toString('utf8'))
  if (!parsed.ok) {
    return { ok: false, message: parsed.reason === 'bad-header' ? 'The picture from the handheld could not be read. Nothing was drawn.' : refusalMessage(parsed.reason) }
  }
  const { header } = parsed
  const turn = ((header.spec.turn + extraTurn) % 360) as Turn
  const spec: FrameSpec = { ...header.spec, turn }
  const frame = outcome.stdout.subarray(at + 1)
  const picture = framePicture(frame, spec)
  if (!picture.ok) return { ok: false, message: picture.reason }
  if (isBlackFrame(frame, header.spec)) return { ok: false, message: BLACK }
  return { ok: true, png: picture.png, width: picture.width, height: picture.height, notes: header.notes, blended: header.blended, turn }
}

/** Takes one picture through `run`. Reads the screen only: nothing is kept, saved or sent here. */
export async function takePicture(input: { run: ReaderRun; signal: AbortSignal; extraTurn: Turn }): Promise<PictureOutcome> {
  const outcome = await input.run({ source: readerSource, maxBytes: HEADER_LIMIT_BYTES + FRAME_LIMITS.maxBytes + 1, timeoutMs: READER_TIME_MS, signal: input.signal })
  return pictureFromOutput(outcome, input.extraTurn)
}

/** The real reader: ssh with the app's own config file, the script on standard input. Nothing is written on the handheld. */
export function sshReaderRun(configPath: string): ReaderRun {
  return ({ source, maxBytes, timeoutMs, signal }) =>
    new Promise((resolve) => {
      if (signal.aborted) return resolve({ kind: 'stopped' })
      const args = ['-F', configPath, '-o', 'BatchMode=yes', 'handheld', READER_COMMAND]
      const child = spawn('ssh', args, { shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
      const chunks: Buffer[] = []
      const errors: Buffer[] = []
      let size = 0
      let errorSize = 0
      let settled = false
      const kill = () => {
        try {
          child.kill()
        } catch {
          /* already gone */
        }
      }
      const finish = (outcome: RunOutcome) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        signal.removeEventListener('abort', onAbort)
        resolve(outcome)
      }
      const onAbort = () => {
        kill()
        finish({ kind: 'stopped' })
      }
      const timer = setTimeout(() => {
        kill()
        finish({ kind: 'timeout' })
      }, timeoutMs)
      signal.addEventListener('abort', onAbort)
      child.stdout.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > maxBytes) {
          kill()
          finish({ kind: 'too-big' })
        } else chunks.push(chunk)
      })
      child.stderr.on('data', (chunk: Buffer) => {
        errorSize += chunk.length
        if (errorSize <= STDERR_LIMIT) errors.push(chunk)
      })
      child.stdin.on('error', () => {
        /* ssh went away before reading the script: the exit code says so */
      })
      child.stdin.end(source)
      child.on('error', (error: NodeJS.ErrnoException) => finish(error.code === 'ENOENT' ? { kind: 'missing' } : { kind: 'exit', code: 255, stdout: Buffer.alloc(0), stderr: '' }))
      child.on('close', (code) => finish({ kind: 'exit', code, stdout: Buffer.concat(chunks), stderr: Buffer.concat(errors).toString('utf8') }))
    })
}
