/**
 * Safe Files service (main process). Sends only a SHA-256 to one fixed host, with GET.
 * Never sends the file, its name or the card. The person's own key is kept by the system's
 * safe storage and is never logged, saved in reports, or put in an error message.
 */
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  type FileKind,
  type RateState,
  type Verdict,
  copyDecision,
  emptyRate,
  gate,
  isSha256,
  readAnswer,
  record,
  type CopyDecision,
} from '../core/safe-files'

/** The only host we ever talk to. Fixed. Tests may pass another base to reach a local test server. */
export const VT_HOST = 'www.virustotal.com'
export const VT_PATH = '/api/v3/files/'
const TIMEOUT_MS = 15_000
const MAX_BYTES = 256 * 1024

/** Injected so tests can use fakes; the app passes Electron's safeStorage. */
export interface KeyStore {
  isEncryptionAvailable(): boolean
  encryptString(s: string): Buffer
  decryptString(b: Buffer): string
}

export interface QueueEntry {
  sha256: string
  verdict?: Verdict
  /** Local date-time the answer was got, ISO. Answers are remembered with their date. */
  checkedAt?: string
  /** Requested but not answered yet. */
  pending: boolean
}

export interface QueueFile {
  rate: RateState
  entries: Record<string, QueueEntry>
  /** Yes given by the person before any network use. */
  consent: boolean
  /** Encrypted key, base64. Only ever decrypted in memory. */
  keyBase64?: string
}

export interface ServiceOptions {
  file: string
  keyStore: KeyStore
  base?: string // e.g. http://127.0.0.1:9999 in tests
  fetchImpl?: typeof fetch
  now?: () => number
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>
}

export class SafeFilesService {
  private stopCtl: AbortController | null = null
  private state: QueueFile | null = null
  private readonly now: () => number
  private readonly fetchImpl: typeof fetch
  private readonly base: string
  private readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>

  constructor(private readonly opts: ServiceOptions) {
    this.now = opts.now ?? (() => Date.now())
    this.fetchImpl = opts.fetchImpl ?? fetch
    this.base = opts.base ?? `https://${VT_HOST}`
    this.sleep =
      opts.sleep ??
      ((ms, signal) =>
        new Promise<void>((resolve, reject) => {
          const t = setTimeout(resolve, ms)
          signal.addEventListener('abort', () => {
            clearTimeout(t)
            reject(new Error('stopped'))
          })
        }))
  }

  /** Set when the queue file was damaged and moved aside: its new name, for the page. */
  private setAside: string | null = null
  /** Set when the queue file exists but cannot be read or moved. Nothing is written over it while this is set. */
  private unreadable = false

  /** The page's line about a damaged queue file that was moved aside, or null. */
  async setAsideNote(): Promise<string | null> {
    await this.load()
    if (!this.setAside) return null
    return `The saved check settings were in a damaged file. It was kept as ${this.setAside}, and the settings start again. Save your key again if you need it.`
  }

  /** True when the queue file exists but could not be read: the page says so and nothing is saved. */
  async isUnreadable(): Promise<boolean> {
    await this.load()
    return this.unreadable
  }

  /**
   * Loads the queue. Only a missing file starts a fresh queue. A damaged file (not JSON) is moved aside under a new name,
   * with its bytes, and the queue starts fresh. A file that cannot be read is never written over: the queue is empty in
   * memory only, and saving refuses.
   */
  async load(): Promise<QueueFile> {
    if (this.state) return this.state
    let text: string | null = null
    try {
      text = await readFile(this.opts.file, 'utf8')
    } catch (error: any) {
      if (error?.code !== 'ENOENT') this.unreadable = true
    }
    let parsed: any = null
    if (text !== null) {
      try {
        parsed = JSON.parse(text)
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('not an object')
      } catch {
        parsed = null
        const stamp = new Date(this.now()).toISOString().replace(/[:.]/g, '-')
        const name = `${this.opts.file.split(/[\\/]/).pop()}.damaged-${stamp}`
        try {
          await rename(this.opts.file, join(dirname(this.opts.file), name))
          this.setAside = name
        } catch {
          this.unreadable = true
        }
      }
    }
    const entries: Record<string, QueueEntry> = {}
    if (parsed && typeof parsed.entries === 'object') {
      for (const [k, v] of Object.entries(parsed.entries as Record<string, any>)) {
        if (isSha256(k) && v && typeof v === 'object') entries[k] = { sha256: k, verdict: v.verdict, checkedAt: v.checkedAt, pending: v.pending === true }
      }
    }
    this.state = {
      rate: parsed?.rate && typeof parsed.rate.dayKey === 'string' ? parsed.rate : emptyRate(this.now()),
      entries,
      consent: parsed?.consent === true,
      keyBase64: typeof parsed?.keyBase64 === 'string' ? parsed.keyBase64 : undefined,
    }
    return this.state
  }

  /** Saves the queue. Saves run one after another: two at once would share one temporary file and fail. */
  private save(): Promise<void> {
    if (this.unreadable) return Promise.resolve()
    const run = this.saving.then(() => this.writeNow())
    this.saving = run.catch(() => undefined)
    return run
  }
  private saving: Promise<void> = Promise.resolve()

  private async writeNow(): Promise<void> {
    const s = await this.load()
    await mkdir(dirname(this.opts.file), { recursive: true })
    const tmp = `${this.opts.file}.tmp`
    await writeFile(tmp, JSON.stringify(s, null, 2), 'utf8')
    await rename(tmp, this.opts.file)
  }

  /** The one yes, before any network use. Explains what is sent and what is not. */
  static consentText(): string[] {
    return [
      'What is sent: a checksum (SHA-256) of each file, one at a time.',
      'What is not sent: the file itself, its name, or the card.',
      'Who gets it: VirusTotal, a free public service.',
    ]
  }

  async giveConsent(): Promise<void> {
    const s = await this.load()
    s.consent = true
    await this.save()
  }

  /** Stores the person's key (encrypted). Refused when the system cannot protect it. */
  async saveKey(key: string): Promise<{ ok: true } | { ok: false; reason: 'no-protection' | 'empty' | 'unreadable' }> {
    if (!this.opts.keyStore.isEncryptionAvailable()) return { ok: false, reason: 'no-protection' }
    const trimmed = key.trim()
    if (!trimmed) return { ok: false, reason: 'empty' }
    const s = await this.load()
    if (this.unreadable) return { ok: false, reason: 'unreadable' }
    s.keyBase64 = this.opts.keyStore.encryptString(trimmed).toString('base64')
    await this.save()
    return { ok: true }
  }

  /** Whether a key is stored. Never returns the key itself. */
  async hasKey(): Promise<boolean> {
    return !!(await this.load()).keyBase64
  }

  /** Removes the stored key. The yes given before is kept; the person asked to remove only the key. */
  async removeKey(): Promise<void> {
    const s = await this.load()
    delete s.keyBase64
    await this.save()
  }

  /** Whether the system can protect a key right now. Asked before any key is typed in. */
  canProtectKey(): boolean {
    return this.opts.keyStore.isEncryptionAvailable()
  }

  private readKey(s: QueueFile): string | null {
    if (!s.keyBase64) return null
    try {
      return this.opts.keyStore.decryptString(Buffer.from(s.keyBase64, 'base64'))
    } catch {
      return null
    }
  }

  /** Without a key: the person opens the page in the browser after a click. */
  static lookupLink(sha256: string): string | null {
    return isSha256(sha256) ? `https://www.virustotal.com/gui/file/${sha256}` : null
  }

  /** The checksum of a file, read in pieces. */
  static sha256Of(path: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const h = createHash('sha256')
      const s = createReadStream(path)
      s.on('data', (c) => h.update(c))
      s.on('error', reject)
      s.on('end', () => resolve(h.digest('hex')))
    })
  }

  /** Stop button: ends the wait or the current request. Queue entries stay queued. */
  stop(): void {
    this.stopCtl?.abort()
  }

  /** Returns the remembered answer, if any. */
  async answerFor(sha256: string): Promise<QueueEntry | null> {
    const s = await this.load()
    return s.entries[sha256] ?? null
  }

  /**
   * Asks for one checksum. Remembers the answer with its date. No duplicates: a checksum already
   * answered is not asked again.
   */
  async check(
    sha256: string,
    kind: FileKind,
    options: { waitAtLimit?: boolean } = {}
  ): Promise<{ decision: CopyDecision; verdict: Verdict; resumeAt?: number }> {
    // Made before any await, so the Stop button works from the first moment.
    const ctl = new AbortController()
    this.stopCtl = ctl
    try {
      return await this.checkOne(sha256, kind, ctl.signal, options.waitAtLimit ?? true)
    } finally {
      if (this.stopCtl === ctl) this.stopCtl = null
    }
  }

  private async checkOne(
    sha256: string,
    kind: FileKind,
    signal: AbortSignal,
    waitAtLimit: boolean
  ): Promise<{ decision: CopyDecision; verdict: Verdict; resumeAt?: number }> {
    if (!isSha256(sha256)) return { decision: 'stop', verdict: { kind: 'couldnt-ask', reason: 'odd-answer' } }
    const s = await this.load()
    const known = s.entries[sha256]
    // Only a real answer is final. "No internet", "limit reached" or a wrong key is asked again next time.
    if (known?.verdict && known.verdict.kind !== 'couldnt-ask' && !known.pending) return { decision: copyDecision(kind, known.verdict), verdict: known.verdict }
    if (!s.consent) return { decision: copyDecision(kind, { kind: 'not-checked' }), verdict: { kind: 'not-checked' } }
    const key = this.readKey(s)
    if (!key) return { decision: copyDecision(kind, { kind: 'not-checked' }), verdict: { kind: 'not-checked' } }

    s.entries[sha256] = { sha256, pending: true }
    await this.save()

    // One request at a time: two checks at once must not both pass the limit gate before either is counted.
    return this.turn(async () => {
      // Asked again inside the turn: another check may have answered this checksum while we waited.
      const now = s.entries[sha256]
      if (now?.verdict && now.verdict.kind !== 'couldnt-ask' && !now.pending) return { decision: copyDecision(kind, now.verdict), verdict: now.verdict }
      for (;;) {
        if (signal.aborted) return this.finish(s, sha256, kind, { kind: 'couldnt-ask', reason: 'stopped' })
        const g = gate(s.rate, this.now())
        if (g.ok) break
        // A caller that shows its own pause (the check-up page) gets the time back now, and asks again later.
        if (!waitAtLimit) {
          const limited: Verdict = { kind: 'couldnt-ask', reason: 'limit' }
          await this.save()
          return { decision: copyDecision(kind, limited), verdict: limited, resumeAt: g.resumeAt }
        }
        try {
          await this.sleep(Math.max(0, g.resumeAt - this.now()), signal)
        } catch {
          return this.finish(s, sha256, kind, { kind: 'couldnt-ask', reason: 'stopped' })
        }
      }
      // The slot is counted before the request, so a request that fails or hangs still uses it.
      s.rate = record(s.rate, this.now())
      await this.save()
      const verdict = await this.request(sha256, key, signal)
      const out = await this.finish(s, sha256, kind, verdict)
      if (verdict.kind === 'couldnt-ask' && verdict.reason === 'limit' && !waitAtLimit) {
        // The service said the limit is reached: say when to ask again (the minute or day gate, else a minute).
        const g = gate(s.rate, this.now())
        return { ...out, resumeAt: g.ok ? this.now() + 60_000 : g.resumeAt }
      }
      return out
    })
  }

  /** Runs one network turn after the one before it. A failed turn does not block the next. */
  private turn<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task)
    this.queue = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }
  private queue: Promise<void> = Promise.resolve()

  private async finish(s: QueueFile, sha256: string, kind: FileKind, verdict: Verdict) {
    if (verdict.kind === 'couldnt-ask') {
      s.entries[sha256] = { sha256, pending: true }
    } else {
      s.entries[sha256] = { sha256, pending: false, verdict, checkedAt: new Date(this.now()).toISOString() }
    }
    await this.save()
    return { decision: copyDecision(kind, verdict), verdict }
  }

  private async request(sha256: string, key: string, signal: AbortSignal): Promise<Verdict> {
    const url = `${this.base}${VT_PATH}${sha256}`
    const timer = AbortSignal.timeout(TIMEOUT_MS)
    const both = AbortSignal.any([signal, timer])
    let res: Response
    try {
      res = await this.fetchImpl(url, {
        method: 'GET',
        redirect: 'manual',
        headers: { 'x-apikey': key, accept: 'application/json' },
        signal: both,
      })
    } catch (e: any) {
      if (signal.aborted) return { kind: 'couldnt-ask', reason: 'stopped' }
      if (timer.aborted) return { kind: 'couldnt-ask', reason: 'too-slow' }
      return { kind: 'couldnt-ask', reason: 'no-internet' }
    }
    // Redirects are refused: we never follow to another host.
    if (res.status >= 300 && res.status < 400) return { kind: 'couldnt-ask', reason: 'odd-answer' }
    let text: string
    try {
      text = await readLimited(res, MAX_BYTES)
    } catch (e: any) {
      if (signal.aborted) return { kind: 'couldnt-ask', reason: 'stopped' }
      if (timer.aborted) return { kind: 'couldnt-ask', reason: 'too-slow' }
      return { kind: 'couldnt-ask', reason: 'odd-answer' }
    }
    const parsed = readAnswer(res.status, text)
    return parsed.ok ? parsed.verdict : { kind: 'couldnt-ask', reason: 'odd-answer' }
  }
}

async function readLimited(res: Response, max: number): Promise<string> {
  const declared = Number(res.headers.get('content-length') ?? '0')
  if (declared > max) throw new Error('too big')
  if (!res.body) return ''
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > max) {
      await reader.cancel()
      throw new Error('too big')
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks).toString('utf8')
}
