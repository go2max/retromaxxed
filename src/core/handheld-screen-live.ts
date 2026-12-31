import { pictureOf, type OpenScreenLink, type ScreenLink } from './handheld-screen-reader'
import type { Turn } from './handheld-screen-picture'

/**
 * The live view of the handheld's screen (issue #358, second step). It runs on the same reader as the single picture,
 * over one open link. The next picture is asked for only when the last one has arrived, and never more than five a
 * second. It stops by itself after ten minutes, on any refusal or failure, when the person presses Stop, and when the
 * window or the app closes (the tool calls stop). Pictures are kept in memory only.
 */

export const LIVE_MAX_MS = 10 * 60 * 1000
export const LIVE_MIN_GAP_MS = 200
export const LIVE_REQUEST_TIMEOUT_MS = 5_000
export const LIVE_PICTURE_SIDE = 480
const RATE_WINDOW_MS = 2_000
export const LIVE_TIMES_UP = 'The 10 minutes are over. Start again to keep looking.'
export const LIVE_STOPPED = 'Live view stopped. Nothing was saved or sent.'

export interface LiveShown {
  seq: number
  png: Buffer
  width: number
  height: number
  notes: string[]
  blended: boolean
  turn: Turn
}

export interface LiveStart {
  open: OpenScreenLink
  configPath: string
  turn: Turn
  now(): number
  /** Called with each picture as it is shown. */
  onShown(shown: LiveShown): void
}

export interface LiveSnapshot {
  running: boolean
  /** Why it stopped, in one sentence, when it is not running. */
  message: string | null
  /** A note for the person while it runs (for example, a black picture), or null. */
  note: string | null
  /** Pictures shown since the start. */
  count: number
  /** Pictures a second over the last two seconds, one decimal. */
  rate: number
  remainingMs: number
  /** The newest picture when it is newer than `since`, else null. */
  shown: LiveShown | null
  seq: number
}

export class LiveView {
  private link: ScreenLink | null = null
  private abort: AbortController | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private times: number[] = []
  private startedAt = 0
  private endsAt = 0
  private count = 0
  private seq = 0
  private latest: LiveShown | null = null
  private message: string | null = null
  private note: string | null = null

  get running(): boolean {
    return this.link !== null
  }

  /** Starts the loop. Returns false when it is already running. */
  start(input: LiveStart): boolean {
    if (this.running) return false
    const abort = new AbortController()
    const link = input.open(input.configPath, abort.signal)
    this.link = link
    this.abort = abort
    this.startedAt = input.now()
    this.endsAt = this.startedAt + LIVE_MAX_MS
    this.count = 0
    this.times = []
    this.latest = null
    this.message = null
    this.note = null
    this.timer = setTimeout(() => this.end(LIVE_TIMES_UP), LIVE_MAX_MS)
    void this.loop(link, input)
    return true
  }

  /** The person pressed Stop, or the window or the app closed. Does nothing when it is not running. */
  stop(): void {
    this.end(LIVE_STOPPED)
  }

  private end(message: string): void {
    if (!this.link) return
    this.message = message
    this.teardown()
  }

  private teardown(): void {
    if (this.timer !== null) clearTimeout(this.timer)
    this.timer = null
    this.abort?.abort()
    this.abort = null
    const link = this.link
    this.link = null
    link?.close()
  }

  private async loop(link: ScreenLink, input: LiveStart): Promise<void> {
    for (;;) {
      const asked = input.now()
      const answer = await link.request(LIVE_REQUEST_TIMEOUT_MS)
      if (this.link !== link) return
      if (answer.kind === 'stop') {
        this.end(answer.message)
        return
      }
      const picture = pictureOf(answer, input.turn, LIVE_PICTURE_SIDE)
      if (picture.ok) {
        this.seq += 1
        this.count += 1
        this.note = picture.notes.length > 0 ? picture.notes.join(' ') : null
        this.latest = { seq: this.seq, png: picture.png, width: picture.width, height: picture.height, notes: picture.notes, blended: picture.blended, turn: picture.turn }
        this.times.push(input.now())
        input.onShown(this.latest)
      } else {
        this.note = picture.message
      }
      const wait = LIVE_MIN_GAP_MS - (input.now() - asked)
      if (wait > 0) await new Promise<void>((resolve) => setTimeout(resolve, wait))
      if (this.link !== link) return
    }
  }

  snapshot(since: number, now: number): LiveSnapshot {
    const recent = this.times.filter((t) => now - t < RATE_WINDOW_MS).length
    const spanMs = Math.min(RATE_WINDOW_MS, Math.max(500, now - this.startedAt))
    const rate = this.running ? Math.round((recent / (spanMs / 1000)) * 10) / 10 : 0
    const shown = this.latest !== null && this.latest.seq > since ? this.latest : null
    return {
      running: this.running,
      message: this.running ? null : this.message,
      note: this.running ? this.note : null,
      count: this.count,
      rate,
      remainingMs: this.running ? Math.max(0, this.endsAt - now) : 0,
      shown,
      seq: this.seq
    }
  }

  /** The newest picture, for "Save the picture shown". Null when there is none. */
  current(): LiveShown | null {
    return this.latest
  }
}

/** The one live view the app has. Its pictures are kept only while it is open. */
export const liveView = new LiveView()
