import { spawn } from 'node:child_process'
import readerSource from '../../handheld/screen-reader.py?raw'
import { checkFrameSpec, framePicture, type FrameSpec, type Turn } from './handheld-screen-picture'

/**
 * One reader link to the handheld's screen (issue #358). The reader is a short Python script kept in
 * handheld/screen-reader.py. It is sent over the app's own SSH link on standard input, so nothing is written on the
 * handheld. The link stays open: each request (one newline) gets one picture, or one refusal that ends the link.
 * The single picture and the live view both use this link. Not tried on a real handheld yet.
 */

/** The bootstrap the handheld runs: it reads the script's byte count, then the script, which then reads the requests. */
export const READER_COMMAND = `sudo -n python3 -I -c 'import sys;n=int(sys.stdin.buffer.readline());exec(compile(sys.stdin.buffer.read(n),"screen-reader.py","exec"))'`
export const READER_TIME_MS = 20_000
export const HEADER_LIMIT_BYTES = 4096
const STDERR_LIMIT = 4096
const NEWLINE = 0x0a

/** What the reader says when it refuses, as its own short code. Each has one plain sentence below. */
const READER_REFUSALS: Record<string, string> = {
  'no-permission': 'The computer may not see the screen yet. On the handheld, open RetroMaxxed, choose "Let the computer see this screen" and say yes. Then start again here. Nothing was changed.',
  'permission-expired': 'The 10 minutes on the handheld are over. On the handheld, choose "Let the computer see this screen" again, then start again here. Nothing was changed.',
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
  'bad-request': 'The handheld did not understand the request. Nothing was changed.',
  timeout: 'The handheld did not finish the picture in time. Nothing was changed. Try again.',
  'read-failed': 'The handheld could not read its screen. Nothing was changed. Try again.'
}

const LINK_MESSAGE = 'The connection to the handheld dropped before the picture came. Nothing was changed. Try again.'
const NO_PYTHON = 'The handheld has no python3, so no picture can be taken. Nothing was changed.'
const SUDO_PASSWORD = 'The handheld asks for a password for sudo, so no picture can be taken. Nothing was changed.'
const BLACK = 'The picture is black. The screen may be off, or nothing is drawn on it yet. Nothing was saved.'
const MISSING_SSH = 'ssh is not on this computer, so no picture can be taken. Install OpenSSH, then try again.'
const BAD_PICTURE = 'The picture from the handheld could not be read. Nothing was drawn.'

/** The bytes the link sends first: the script's length on a line, then the script. */
export function bootstrapBytes(source: string): Buffer {
  const body = Buffer.from(source, 'utf8')
  return Buffer.concat([Buffer.from(`${body.length}\n`, 'ascii'), body])
}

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

/** One answer from the reader: a picture, or a stop with one plain sentence (a refusal, a failure, or the person's stop). */
export type LinkAnswer = { kind: 'picture'; header: Header; frame: Buffer } | { kind: 'stop'; message: string }

/**
 * One open link to the reader. `request` asks for one picture and waits for its answer. A stop ends the link.
 * `close` ends the link cleanly: the reader sees the end of its input and exits.
 */
export interface ScreenLink {
  request(timeoutMs: number): Promise<LinkAnswer>
  close(): void
}

/** Opens a link. The real one runs ssh; tests pass a fake. */
export type OpenScreenLink = (configPath: string, signal: AbortSignal) => ScreenLink

/** The picture for one answer: the Turn button's quarter turns are added to the plane's own turn. Black is refused. */
export function pictureOf(answer: { header: Header; frame: Buffer }, extraTurn: Turn, maxSide?: number): PictureOutcome {
  const turn = ((answer.header.spec.turn + extraTurn) % 360) as Turn
  const spec: FrameSpec = { ...answer.header.spec, turn }
  const picture = framePicture(answer.frame, spec, maxSide === undefined ? undefined : { maxSide })
  if (!picture.ok) return { ok: false, message: picture.reason }
  if (isBlackFrame(answer.frame, answer.header.spec)) return { ok: false, message: BLACK }
  return { ok: true, png: picture.png, width: picture.width, height: picture.height, notes: answer.header.notes, blended: answer.header.blended, turn }
}

/** Takes one picture over `link` and closes it. Reads the screen only: nothing is kept, saved or sent here. */
export async function takePicture(input: { link: ScreenLink; extraTurn: Turn }): Promise<PictureOutcome> {
  const answer = await input.link.request(READER_TIME_MS)
  input.link.close()
  if (answer.kind === 'stop') return { ok: false, message: answer.message }
  return pictureOf(answer, input.extraTurn)
}

/** A buffer that a stream fills. Reads a line or an exact number of bytes, and says so when the stream has ended. */
class ByteQueue {
  private buf: Buffer = Buffer.alloc(0)
  private ended = false
  private wake: (() => void) | null = null

  constructor(stream: NodeJS.ReadableStream) {
    stream.on('data', (chunk: Buffer) => {
      this.buf = Buffer.concat([this.buf, chunk])
      this.poke()
    })
    stream.on('end', () => this.finish())
    stream.on('error', () => this.finish())
  }

  get isEnded(): boolean {
    return this.ended
  }

  finish(): void {
    this.ended = true
    this.poke()
  }

  private poke(): void {
    const w = this.wake
    this.wake = null
    if (w) w()
  }

  private async until(test: () => boolean): Promise<void> {
    while (!test() && !this.ended) await new Promise<void>((resolve) => (this.wake = resolve))
  }

  /** One line without its newline, or null when the stream ends first or the line is longer than `limit`. */
  async line(limit: number): Promise<string | null> {
    await this.until(() => this.buf.indexOf(NEWLINE) >= 0 || this.buf.length > limit)
    const at = this.buf.indexOf(NEWLINE)
    if (at < 0 || at > limit) return null
    const text = this.buf.subarray(0, at).toString('utf8')
    this.buf = this.buf.subarray(at + 1)
    return text
  }

  /** Exactly `count` bytes, or null when the stream ends first. */
  async take(count: number): Promise<Buffer | null> {
    await this.until(() => this.buf.length >= count)
    if (this.buf.length < count) return null
    const out = this.buf.subarray(0, count)
    this.buf = this.buf.subarray(count)
    return out
  }
}

/**
 * The real link: ssh with the app's own config file, the bootstrap and the script on standard input. Each request is
 * one newline. Nothing is written on the handheld. Stop (abort) kills ssh; a request that gets no answer in time does too.
 */
export function sshScreenLink(configPath: string, signal: AbortSignal): ScreenLink {
  const args = ['-F', configPath, '-o', 'BatchMode=yes', 'handheld', READER_COMMAND]
  const child = spawn('ssh', args, { shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
  const bytes = new ByteQueue(child.stdout)
  let stderr = ''
  let exitCode: number | null = null
  let missing = false
  let closed = false
  let timedOut = false
  child.stderr.on('data', (chunk: Buffer) => {
    if (stderr.length < STDERR_LIMIT) stderr += chunk.toString('utf8')
  })
  child.stdin.on('error', () => {
    /* ssh went away: the end of its output says so */
  })
  child.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') missing = true
    bytes.finish()
  })
  const closed_ = new Promise<void>((resolve) =>
    child.on('close', (code) => {
      exitCode = code
      bytes.finish()
      resolve()
    })
  )
  const kill = () => {
    try {
      child.kill()
    } catch {
      /* already gone */
    }
  }
  signal.addEventListener('abort', kill, { once: true })
  child.stdin.write(bootstrapBytes(readerSource))
  const failure = (): string => {
    if (missing) return MISSING_SSH
    if (stderr.includes('password is required')) return SUDO_PASSWORD
    if (exitCode === 127 || /python3: (command )?not found/.test(stderr)) return NO_PYTHON
    return LINK_MESSAGE
  }
  const stopped = 'The picture was stopped. Nothing was changed.'
  return {
    async request(timeoutMs: number): Promise<LinkAnswer> {
      if (closed || signal.aborted) return { kind: 'stop', message: stopped }
      const timer = setTimeout(() => {
        timedOut = true
        kill()
      }, timeoutMs)
      try {
        child.stdin.write('\n')
        const line = await bytes.line(HEADER_LIMIT_BYTES)
        if (line === null) {
          await closed_
          if (timedOut) return { kind: 'stop', message: READER_REFUSALS.timeout! }
          if (signal.aborted) return { kind: 'stop', message: stopped }
          return { kind: 'stop', message: failure() }
        }
        const parsed = parseHeader(line)
        if (!parsed.ok) return { kind: 'stop', message: parsed.reason === 'bad-header' ? BAD_PICTURE : refusalMessage(parsed.reason) }
        const frame = await bytes.take(parsed.header.spec.stride * parsed.header.spec.height)
        if (frame === null) {
          if (timedOut) return { kind: 'stop', message: READER_REFUSALS.timeout! }
          return { kind: 'stop', message: signal.aborted ? stopped : BAD_PICTURE }
        }
        return { kind: 'picture', header: parsed.header, frame }
      } finally {
        clearTimeout(timer)
      }
    },
    close(): void {
      if (closed) return
      closed = true
      try {
        child.stdin.end()
      } catch {
        /* already closed */
      }
      const later = setTimeout(kill, 1000)
      later.unref()
    }
  }
}
