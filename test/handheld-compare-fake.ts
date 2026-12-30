/**
 * An in-memory handheld for the Compare saves tests (issue #127). It holds saves as files under "<root>/<rel>" and
 * answers the same calls as the real ssh links. A test can drop one call, before it runs or after it ran (so the
 * handheld changed but the answer never came back), and it can set the game check to running, unknown or idle.
 * Not a test file itself (no .test in its name).
 */
import { createHash } from 'node:crypto'
import { parseListing, storeDirs, versionId, writeWhole, loadIndex, saveIndex, type ListingParse, type HashResult, type ListResult, type ReadResult, type Link } from '../src/core/handheld-wifi-saves'
import type { Busy, MoveResult, PutResult, WriteLink } from '../src/core/handheld-wifi-compare'

export const sha = (data: Buffer | string): string => createHash('sha256').update(data).digest('hex')

const TEMP = /^\.[^/]+\.[0-9a-f]{8}\.tmp$/

export type Op = 'busy' | 'hash' | 'read' | 'put' | 'move' | 'drop' | 'sha256' | 'list'

export interface Drop {
  op: Op
  /** The nth call of that op (1 is the first). */
  at: number
  /** "before": the call never reaches the handheld. "after": it ran, and the answer is lost. */
  when: 'before' | 'after'
}

export class FakeHandheld implements Link, WriteLink {
  private files = new Map<string, { data: Buffer; mtimeSec: number }>()
  private counts = new Map<Op, number>()
  /** What the game check says: a process list with an emulator, one without, or no answer. */
  game: 'idle' | 'running' | 'unknown' = 'idle'
  private dropPlan: Drop | null = null
  /** Runs just before the nth call of an operation, to change the handheld in the middle of a run. */
  beforeCall = new Map<string, () => void>()
  /** Every call, in order, so a test can see the steps. */
  log: string[] = []

  /** Drops one call. The count starts again from here, so "the first call" means the first call after this. */
  injectDrop(d: Drop | null): void {
    this.dropPlan = d
    this.counts.clear()
  }

  set(root: string, rel: string, data: Buffer, mtimeSec = 1_700_000_000): void {
    this.files.set(`${root}\u0000${rel}`, { data, mtimeSec })
  }

  get(root: string, rel: string): Buffer | undefined {
    return this.files.get(`${root}\u0000${rel}`)?.data
  }

  names(): string[] {
    return [...this.files.keys()].map((k) => k.replace('\u0000', '/')).sort()
  }

  private tick(op: Op): { at: number; dropNow: boolean; when: 'before' | 'after' | null } {
    const at = (this.counts.get(op) ?? 0) + 1
    this.counts.set(op, at)
    this.log.push(`${op}#${at}`)
    const hook = this.beforeCall.get(`${op}#${at}`)
    if (hook) hook()
    if (this.dropPlan && this.dropPlan.op === op && this.dropPlan.at === at) return { at, dropNow: true, when: this.dropPlan.when }
    return { at, dropNow: false, when: null }
  }

  /** Not used by these tests: the host key is checked before a look, and the fake starts paired. */
  keyscan(): Promise<never> {
    return Promise.reject(new Error('keyscan is not part of the fake'))
  }

  async busy(signal: AbortSignal): Promise<Busy> {
    if (signal.aborted) return 'stopped'
    const t = this.tick('busy')
    if (t.dropNow && t.when === 'before') return 'link'
    return this.game === 'idle' ? 'idle' : this.game === 'running' ? 'running' : 'unknown'
  }

  async hash(root: string, path: string, signal: AbortSignal): Promise<HashResult> {
    if (signal.aborted) return { ok: false, reason: 'stopped' }
    const t = this.tick('hash')
    if (t.dropNow && t.when === 'before') return { ok: false, reason: 'link' }
    const file = this.files.get(`${root}\u0000${path}`)
    if (t.dropNow && t.when === 'after') return { ok: false, reason: 'link' }
    if (!file) return { ok: false, reason: 'gone' }
    return { ok: true, sha256: sha(file.data) }
  }

  async sha256(rel: string, root: string, signal: AbortSignal): Promise<HashResult> {
    if (signal.aborted) return { ok: false, reason: 'stopped' }
    const t = this.tick('sha256')
    if (t.dropNow && t.when === 'before') return { ok: false, reason: 'link' }
    const file = this.files.get(`${root}\u0000${rel}`)
    if (t.dropNow && t.when === 'after') return { ok: false, reason: 'link' }
    if (!file) return { ok: false, reason: 'gone' }
    return { ok: true, sha256: sha(file.data) }
  }

  async read(rel: string, root: string, maxBytes: number, signal: AbortSignal): Promise<ReadResult> {
    if (signal.aborted) return { ok: false, reason: 'stopped' }
    const t = this.tick('read')
    if (t.dropNow && t.when === 'before') return { ok: false, reason: 'link' }
    const file = this.files.get(`${root}\u0000${rel}`)
    if (!file) return { ok: false, reason: 'gone' }
    if (file.data.length > maxBytes) return { ok: false, reason: 'too-big' }
    if (t.dropNow && t.when === 'after') return { ok: false, reason: 'link' }
    return { ok: true, data: Buffer.from(file.data) }
  }

  /** The listing as the real link gives it: "size TAB mtime TAB path NUL", the path with its folder. */
  async list(root: string, signal: AbortSignal): Promise<ListResult> {
    if (signal.aborted) return { ok: false, reason: 'stopped' }
    const t = this.tick('list')
    if (t.dropNow && t.when === 'before') return { ok: false, reason: 'link' }
    const parts: string[] = []
    for (const [k, v] of this.files) {
      const [r, rel] = k.split('\u0000') as [string, string]
      if (r !== root) continue
      parts.push(`${v.data.length}\t${v.mtimeSec}\t${root}/${rel}\u0000`)
    }
    return { ok: true, data: Buffer.from(parts.join('')), partial: false }
  }

  async put(root: string, path: string, data: Buffer, signal: AbortSignal): Promise<PutResult> {
    if (signal.aborted) return 'stopped'
    const t = this.tick('put')
    if (t.dropNow && t.when === 'before') return 'link'
    const key = `${root}\u0000${path}`
    if (this.files.has(key)) return 'exists'
    this.files.set(key, { data: Buffer.from(data), mtimeSec: 1_700_000_000 })
    if (t.dropNow && t.when === 'after') return 'link'
    return 'ok'
  }

  async move(root: string, from: string, to: string, signal: AbortSignal): Promise<MoveResult> {
    if (signal.aborted) return 'stopped'
    const t = this.tick('move')
    if (t.dropNow && t.when === 'before') return 'link'
    const a = this.files.get(`${root}\u0000${from}`)
    if (!a || !TEMP.test(from.split('/').pop() ?? '')) return 'failed'
    this.files.set(`${root}\u0000${to}`, a)
    this.files.delete(`${root}\u0000${from}`)
    if (t.dropNow && t.when === 'after') return 'link'
    return 'ok'
  }

  async drop(root: string, temp: string, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return
    const t = this.tick('drop')
    if (t.dropNow && t.when === 'before') return
    if (TEMP.test(temp.split('/').pop() ?? '')) this.files.delete(`${root}\u0000${temp}`)
    if (t.dropNow && t.when === 'after') return
  }
}

/** The listings a look would read, from the fake handheld's own files (no link drop). */
export async function listingsOf(hh: FakeHandheld, roots: string[]): Promise<ListingParse[]> {
  const out: ListingParse[] = []
  for (const root of roots) {
    const listed = await hh.list(root, new AbortController().signal)
    if (!listed.ok) throw new Error('list failed in the fake')
    out.push(parseListing(listed.data, root))
  }
  return out
}

/**
 * The computer changed its own copy of a save, as a put-back or a restore would: a new version in the vault, and the
 * computer's current checksum moved to it. Returns the checksum.
 */
export async function computerChanged(vault: string, key: string, root: string, rel: string, data: Buffer): Promise<string> {
  const dirs = await storeDirs(vault)
  if (dirs === null) throw new Error('no vault')
  const digest = sha(data)
  await writeWhole(dirs.objects, digest, data)
  const id = versionId(new Date())
  const version = { id, seen: new Date().toISOString(), bytes: data.length, sha256: digest }
  await writeWhole(dirs.versions, `${id}.json`, Buffer.from(`${JSON.stringify({ key, ...version })}\n`))
  const index = await loadIndex(dirs.root, [root])
  if (index === null) throw new Error('index damaged')
  const save = index.saves[key] ?? { key, root, rel, listed: null, versions: [] }
  save.versions.push(version)
  save.current = digest
  index.saves[key] = save
  await saveIndex(dirs.root, index)
  return digest
}

/** Reads the vault's index after a run. */
export async function indexOf(vault: string, roots: string[]) {
  const dirs = await storeDirs(vault)
  if (dirs === null) throw new Error('no vault')
  return loadIndex(dirs.root, roots)
}
