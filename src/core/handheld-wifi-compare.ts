/*
 * Compare saves (issue #127, the last step): keep the handheld's saves and this computer's copies in step over Wi-Fi.
 *
 * Each save gets one of four answers, decided by checksums only, never by a clock (these handhelds often have a wrong one):
 *   same              the handheld's save and the computer's are the same bytes.
 *   handheld-newer    the handheld changed since the last common state (or the computer has no copy yet). Copied to the
 *                     computer, the same way as a copy from the handheld.
 *   computer-newer    the computer changed since the last common state. Put on the handheld, only after a preview and one Yes.
 *   both              both changed, or there is no common state. The person chooses per save. Nothing is preselected.
 *
 * "The last common state" is the checksum both sides had at the last successful copy or put (StoredSave.common). The
 * computer's own checksum is StoredSave.current.
 *
 * Putting a save on the handheld (replaceOne), in this order, each step checked:
 *   1. The game must not be running: a read-only `ps` on the handheld. Anything but a clear "idle" refuses the put.
 *   2. The handheld's save is still the one in the preview (its checksum, and the bytes read).
 *   3. The handheld's save is kept first as a version on the computer, read back and checked.
 *   4. A record of the put is written on the computer (state "pending") before the handheld changes.
 *   5. The new bytes go to a hidden temporary name in the same folder, are checked there, and the save is checked again
 *      (still the old checksum, no game running).
 *   6. The temporary name is renamed over the save (mv, never a hard link: cards are exFAT or FAT32).
 *   7. The save is checked once more. Only then is the common state moved on and the record marked "written".
 * A dropped link or a Stop before step 6 leaves the old save; after it, the save is either the old or the new one, and
 * whatever is there is said so. Nothing is deleted except this run's own temporary files.
 *
 * Undo puts the kept version back, with the same steps. Nothing runs by itself: every change starts from a button.
 */
import { createHash, randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdir, readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  HANDHELD_ROOTS,
  LIMITS,
  STORE_FOLDER,
  keyFor,
  listingRefusal,
  loadIndex,
  locked,
  runCopy,
  saveIndex,
  sshStream,
  storeDirs,
  versionId,
  writeWhole,
  type CopyOutcome,
  type CopyPlan,
  type HashResult,
  type Link,
  type ListingParse,
  type RemoteFile,
  type StoredIndex,
  type StoredSave,
  type StoredVersion
} from './handheld-wifi-saves'
import { quotePosix } from './ssh-switch'

export type Answer = 'same' | 'handheld-newer' | 'computer-newer' | 'both'

/** The answer for one save. `computer` is the computer's own checksum (null when it has no copy yet). */
export function answerOf(handheld: string, computer: string | null, common: string | undefined): Answer {
  if (computer === null) return 'handheld-newer'
  if (handheld === computer) return 'same'
  if (common !== undefined && computer === common) return 'handheld-newer'
  if (common !== undefined && handheld === common) return 'computer-newer'
  return 'both'
}

/** The computer's side: its own checksum when it has one, otherwise the last version it kept. */
export function computerSideOf(stored: StoredSave | undefined): string | null {
  if (!stored) return null
  if (stored.current !== undefined) return stored.current
  return stored.versions[stored.versions.length - 1]?.sha256 ?? null
}

/** Save states are left out unless the person ticks them. Any name with ".state" in it is a save state. */
export function isSaveState(rel: string): boolean {
  return /\.state/i.test(rel.split('/').pop() ?? '')
}

/* ---- Is a game running on the handheld? ---- */

export const EMULATOR_PROCESSES: readonly string[] = [
  'retroarch',
  'ppsspp',
  'pcsx_rearmed',
  'mupen64plus',
  'drastic',
  'flycast',
  'mgba',
  'snes9x',
  'mednafen',
  'melonds',
  'scummvm',
  'dosbox',
  'fceux',
  'gpsp',
  'picodrive',
  'duckstation'
]

/**
 * Lists every process of the handheld, one /proc/<id>/stat line each. Not `ps`: without extra options it only names the
 * processes of the connection itself, and the options differ between systems. A process that ends meanwhile is left out.
 */
export const PROCESS_LIST = 'for p in /proc/[0-9]*; do IFS= read -r s 2>/dev/null < "$p/stat" && printf \'%s\\n\' "$s"; done; true'

/**
 * Is a game running? Reads the lines of PROCESS_LIST. "Running" when a process has the name of an emulator (names are cut
 * to 15 characters, and builds add endings such as retroarch32), or when the menu has started a program of its own: it
 * starts every game that way, also from an emulator not named here. "Idle" only for a whole list, one with process 1.
 */
export function runningFrom(text: string): 'idle' | 'running' | 'unknown' {
  const all: { id: number; parent: number; name: string }[] = []
  for (const line of text.split('\n')) {
    const m = /^(\d+) \((.*)\) (\S) (\d+) /.exec(line)
    if (m && m[3] !== 'Z') all.push({ id: Number(m[1]), parent: Number(m[4]), name: m[2]!.toLowerCase() })
  }
  if (all.some((p) => EMULATOR_PROCESSES.some((e) => p.name.startsWith(e)))) return 'running'
  // The menu is started by a script of the same name, so a menu below a menu is not a game.
  const isMenu = (name: string) => name.startsWith('emulationstat')
  const menus = new Set(all.filter((p) => isMenu(p.name)).map((p) => p.id))
  if (all.some((p) => menus.has(p.parent) && !isMenu(p.name))) return 'running'
  return all.some((p) => p.id === 1) ? 'idle' : 'unknown'
}

/* ---- The handheld side of a put: everything a put needs, and nothing else ---- */

export type Busy = 'idle' | 'running' | 'unknown' | 'stopped' | 'link'
export type PutResult = 'ok' | 'exists' | 'link' | 'stopped' | 'failed'
export type MoveResult = 'ok' | 'link' | 'stopped' | 'failed'

/** What a put needs from the handheld. The real one runs ssh; the tests pass an in-memory handheld. */
export interface WriteLink {
  busy(signal: AbortSignal): Promise<Busy>
  /** A save, or one of our temporary names. Path is relative to the games folder. */
  hash(root: string, path: string, signal: AbortSignal): Promise<HashResult>
  /** Creates a new file only (set -C). Never replaces. */
  put(root: string, path: string, data: Buffer, signal: AbortSignal): Promise<PutResult>
  /** Renames one of our temporary names over a save. Refuses a folder or a link at the target. */
  move(root: string, from: string, to: string, signal: AbortSignal): Promise<MoveResult>
  /** Removes one of our temporary names. Nothing else. */
  drop(root: string, temp: string, signal: AbortSignal): Promise<void>
}

const TEMP_BASE = /^\.[^/]+\.[0-9a-f]{8}\.tmp$/
const CMD_TIMEOUT_MS = 60_000
const UPLOAD_KEEPALIVE = ['-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3']

/** A temporary name in the same folder as the save: hidden, and of one shape only. */
export function tempPathFor(rel: string): string {
  const slash = rel.lastIndexOf('/')
  const dir = slash >= 0 ? rel.slice(0, slash + 1) : ''
  const name = rel.slice(slash + 1)
  return `${dir}.${name}.${randomBytes(4).toString('hex')}.tmp`
}

function pathOk(path: string): boolean {
  if (path.length === 0 || path.length > LIMITS.nameChars + 40) return false
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\\:]/.test(path) || path.startsWith('/')) return false
  return !path.split('/').some((p) => p === '' || p === '.' || p === '..')
}

function isOwnTemp(path: string): boolean {
  return TEMP_BASE.test(path.split('/').pop() ?? '')
}

/** Only a save's own path, or one of our temporary names, ever reaches the handheld. */
function writableIn(allowed: readonly string[], root: string, path: string): boolean {
  if (!allowed.includes(root)) return false
  if (!pathOk(path)) return false
  return isOwnTemp(path) || listingRefusal(path) === null
}

/** The path, quoted for the handheld's shell. */
function remote(root: string, path: string): string {
  return quotePosix(`${root}/${path}`)
}

/** Parses the "ps" answer, then decides. Anything the command could not say is "unknown", never "idle". */
export function busyOfPs(code: number | null, text: string): Busy {
  if (code !== 0) return 'unknown'
  return runningFrom(text)
}

/** The real link to the handheld: ssh with the app's own config (see ssh-switch.ts). Fixed commands only. */
export function sshWriteLink(configPath: string, roots: readonly string[] = HANDHELD_ROOTS): WriteLink {
  const writable = (root: string, path: string) => writableIn(roots, root, path)
  const base = (command: string, extra: string[] = []) => ['-F', configPath, '-o', 'BatchMode=yes', ...extra, 'handheld', command]
  return {
    async busy(signal) {
      const out = await sshStream(base(PROCESS_LIST), 256 * 1024, signal, CMD_TIMEOUT_MS)
      if (out.kind === 'stopped') return 'stopped'
      if (out.kind !== 'exit' || out.code === 255 || out.code === null) return 'link'
      return busyOfPs(out.code, out.data.toString('utf8'))
    },
    async hash(root, path, signal) {
      if (!writable(root, path)) return { ok: false, reason: 'gone' }
      const p = remote(root, path)
      const out = await sshStream(base(`test -f ${p} && test ! -L ${p} && sha256sum -- ${p}`), 4096, signal, CMD_TIMEOUT_MS)
      if (out.kind === 'stopped') return { ok: false, reason: 'stopped' }
      if (out.kind !== 'exit' || out.code === 255 || out.code === null) return { ok: false, reason: 'link' }
      if (out.code !== 0) return { ok: false, reason: 'gone' }
      const text = out.data.toString('utf8')
      if (!/^[0-9a-f]{64}$/.test(text.slice(0, 64)) || text.charAt(64) !== ' ') return { ok: false, reason: 'bad' }
      return { ok: true, sha256: text.slice(0, 64) }
    },
    put(root, path, data, signal) {
      if (!writable(root, path) || !isOwnTemp(path)) return Promise.resolve('failed')
      return sshPut(base(`set -C; cat > ${remote(root, path)}`, UPLOAD_KEEPALIVE), data, signal)
    },
    async move(root, from, to, signal) {
      if (!writable(root, from) || !isOwnTemp(from) || !writable(root, to) || isOwnTemp(to)) return 'failed'
      const a = remote(root, from)
      const b = remote(root, to)
      // A folder or a link at the target is refused, never replaced. mv -f replaces only a plain file.
      // The new bytes reach the card before the swap, and the swap before we say so: a handheld is often just switched off.
      const command = `if test -d ${b} || test -L ${b}; then exit 18; fi; sync -- ${a} 2>/dev/null || sync; mv -f -- ${a} ${b} || exit 1; sync -- ${b} 2>/dev/null || sync`
      const out = await sshStream(base(command), 4096, signal, CMD_TIMEOUT_MS)
      if (out.kind === 'stopped') return 'stopped'
      if (out.kind !== 'exit' || out.code === 255 || out.code === null) return 'link'
      return out.code === 0 ? 'ok' : 'failed'
    },
    async drop(root, temp, signal) {
      if (!writable(root, temp) || !isOwnTemp(temp)) return
      await sshStream(base(`rm -f -- ${remote(root, temp)}`), 4096, signal, CMD_TIMEOUT_MS)
    }
  }
}

/** Streams the bytes into a new remote file. Exit 1 means the name was taken or the shell refused it. */
function sshPut(args: string[], data: Buffer, signal: AbortSignal): Promise<PutResult> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve('stopped')
    const child = spawn('ssh', args, { shell: false, windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] })
    let settled = false
    const finish = (result: PutResult) => {
      if (settled) return
      settled = true
      signal.removeEventListener('abort', onAbort)
      resolve(result)
    }
    const onAbort = () => {
      child.kill()
      finish('stopped')
    }
    signal.addEventListener('abort', onAbort)
    child.stdin.on('error', () => {
      /* the close handler decides the outcome */
    })
    child.on('error', () => finish('link'))
    child.on('close', (code) => {
      if (code === 0) return finish('ok')
      if (code === 255 || code === null) return finish('link')
      if (code === 1) return finish('exists')
      finish('failed')
    })
    child.stdin.end(data)
  })
}

/* ---- One put, with its record ---- */

export type WriteOutcome = 'written' | 'unconfirmed' | 'changed' | 'running' | 'link-lost' | 'stopped' | 'failed'

export interface WriteRecord {
  id: string
  key: string
  root: string
  rel: string
  /** The checksum on the handheld before the put: kept on the computer first, and what Undo puts back. */
  kept: string
  /** The checksum that was put, or was meant to be. */
  written: string
  at: string
  state: 'pending' | 'written' | 'not-replaced' | 'undone'
}

export interface WriteCtx {
  dirs: { root: string; objects: string; versions: string }
  index: StoredIndex
  link: Link
  wl: WriteLink
  signal: AbortSignal
  now(): Date
}

export interface ReplaceItem {
  key: string
  root: string
  rel: string
  /** The checksum the preview saw on the handheld. */
  kept: string
  /** The checksum to put. Its bytes are in the computer's object store. */
  write: string
}

const sha = (data: Buffer): string => createHash('sha256').update(data).digest('hex')

function writesDir(root: string): string {
  return join(root, 'writes')
}

async function ensureWrites(root: string): Promise<string> {
  const dir = writesDir(root)
  await mkdir(dir, { recursive: true })
  return dir
}

async function objectBytes(dir: string, checksum: string): Promise<Buffer | null> {
  const data = await readFile(join(dir, checksum)).catch(() => null)
  return data !== null && sha(data) === checksum ? data : null
}

function gateOf(busy: Busy): WriteOutcome | 'ok' {
  if (busy === 'idle') return 'ok'
  if (busy === 'stopped') return 'stopped'
  if (busy === 'link') return 'link-lost'
  return 'running'
}

function hashOutcome(reason: 'gone' | 'link' | 'stopped' | 'bad'): WriteOutcome {
  if (reason === 'link') return 'link-lost'
  if (reason === 'stopped') return 'stopped'
  if (reason === 'gone') return 'changed'
  return 'failed'
}

function moveOutcome(result: MoveResult): WriteOutcome {
  if (result === 'stopped') return 'stopped'
  if (result === 'link') return 'link-lost'
  return 'failed'
}

function putOutcome(result: PutResult): WriteOutcome {
  if (result === 'stopped') return 'stopped'
  if (result === 'link') return 'link-lost'
  return 'failed'
}

/** Keeps the handheld's bytes as a version on the computer. Read back and checked before anything is replaced. */
async function keepVersion(ctx: WriteCtx, key: string, root: string, rel: string, data: Buffer, checksum: string): Promise<boolean> {
  const stored: StoredSave = ctx.index.saves[key] ?? { key, root, rel, listed: null, versions: [] }
  if ((await objectBytes(ctx.dirs.objects, checksum)) === null) await writeWhole(ctx.dirs.objects, checksum, data)
  if ((await objectBytes(ctx.dirs.objects, checksum)) === null) return false
  const last = stored.versions[stored.versions.length - 1]
  if (!last || last.sha256 !== checksum) {
    const id = versionId(ctx.now())
    const version: StoredVersion = { id, seen: ctx.now().toISOString(), bytes: data.length, sha256: checksum }
    await writeWhole(ctx.dirs.versions, `${id}.json`, Buffer.from(`${JSON.stringify({ key, ...version })}\n`))
    stored.versions.push(version)
  }
  ctx.index.saves[key] = stored
  await saveIndex(ctx.dirs.root, ctx.index)
  return true
}

async function writeRecord(root: string, record: WriteRecord): Promise<void> {
  const dir = await ensureWrites(root)
  await writeWhole(dir, `${record.id}.json`, Buffer.from(`${JSON.stringify(record, null, 2)}\n`))
}

/** Puts one save on the handheld. Returns the outcome and the id of its record (null when nothing was put). */
export async function replaceOne(ctx: WriteCtx, item: ReplaceItem): Promise<{ outcome: WriteOutcome; id: string | null }> {
  const quiet = new AbortController().signal // cleanup and the final check still run after a Stop
  const gate = gateOf(await ctx.wl.busy(ctx.signal))
  if (gate !== 'ok') return { outcome: gate, id: null }
  const before = await ctx.wl.hash(item.root, item.rel, ctx.signal)
  if (!before.ok) return { outcome: hashOutcome(before.reason), id: null }
  if (before.sha256 !== item.kept) return { outcome: 'changed', id: null }
  const read = await ctx.link.read(item.rel, item.root, LIMITS.fileBytes, ctx.signal)
  if (!read.ok) return { outcome: read.reason === 'stopped' ? 'stopped' : read.reason === 'link' ? 'link-lost' : 'changed', id: null }
  if (sha(read.data) !== item.kept) return { outcome: 'changed', id: null }
  // Step 3: the handheld's save is kept first, read back and checked.
  if (!(await keepVersion(ctx, item.key, item.root, item.rel, read.data, item.kept))) return { outcome: 'failed', id: null }
  const bytes = await objectBytes(ctx.dirs.objects, item.write)
  if (bytes === null) return { outcome: 'failed', id: null }

  // Step 4: the record comes before any change on the handheld.
  const record: WriteRecord = { id: versionId(ctx.now()), key: item.key, root: item.root, rel: item.rel, kept: item.kept, written: item.write, at: ctx.now().toISOString(), state: 'pending' }
  await writeRecord(ctx.dirs.root, record)
  const finish = async (state: WriteRecord['state']) => {
    record.state = state
    await writeRecord(ctx.dirs.root, record).catch(() => {})
  }
  const temp = tempPathFor(item.rel)
  const dropTemp = () => ctx.wl.drop(item.root, temp, quiet)

  // Step 5: the new bytes under a temporary name, checked there.
  const put = await ctx.wl.put(item.root, temp, bytes, ctx.signal)
  if (put !== 'ok') {
    await dropTemp()
    await finish('not-replaced')
    return { outcome: putOutcome(put), id: record.id }
  }
  const check = await ctx.wl.hash(item.root, temp, ctx.signal)
  if (!check.ok || check.sha256 !== item.write) {
    await dropTemp()
    await finish('not-replaced')
    return { outcome: check.ok ? 'failed' : hashOutcome(check.reason), id: record.id }
  }
  const gate2 = gateOf(await ctx.wl.busy(ctx.signal))
  if (gate2 !== 'ok') {
    await dropTemp()
    await finish('not-replaced')
    return { outcome: gate2, id: record.id }
  }
  const again = await ctx.wl.hash(item.root, item.rel, ctx.signal)
  if (!again.ok || again.sha256 !== item.kept) {
    await dropTemp()
    await finish('not-replaced')
    return { outcome: again.ok ? 'changed' : hashOutcome(again.reason), id: record.id }
  }

  // Step 6: the rename. Then step 7: the save is checked where it is now.
  const moved = await ctx.wl.move(item.root, temp, item.rel, ctx.signal)
  const after = await ctx.wl.hash(item.root, item.rel, quiet)
  if (after.ok && after.sha256 === item.write) {
    const stored = ctx.index.saves[item.key]
    if (stored) {
      stored.common = item.write
      stored.current = item.write
      await saveIndex(ctx.dirs.root, ctx.index)
    }
    await finish('written')
    return { outcome: 'written', id: record.id }
  }
  if (after.ok && after.sha256 === item.kept) {
    await dropTemp()
    await finish('not-replaced')
    return { outcome: moved === 'ok' ? 'failed' : moveOutcome(moved), id: record.id }
  }
  // Neither checksum: the save is not the one we expected. Said plainly; the record stays pending for Undo.
  return { outcome: 'unconfirmed', id: record.id }
}

/* ---- Undo: the kept version goes back, by the same steps ---- */

export async function undoRecord(ctx: WriteCtx, record: WriteRecord): Promise<{ outcome: WriteOutcome | 'undone-already'; id: string | null }> {
  if (record.state !== 'written' && record.state !== 'pending') return { outcome: 'undone-already', id: null }
  const result = await replaceOne(ctx, { key: record.key, root: record.root, rel: record.rel, kept: record.written, write: record.kept })
  if (result.outcome === 'written') {
    record.state = 'undone'
    await writeRecord(ctx.dirs.root, record).catch(() => {})
  }
  return result
}

/* ---- Listing the puts, for Undo ---- */

export interface WriteSummary {
  id: string
  name: string
  root: string
  rel: string
  at: string
  state: WriteRecord['state']
  canUndo: boolean
}

const RECORD_ID = /^\d{8}-\d{6}-[0-9a-f]{6}$/

function recordOf(data: unknown, roots: readonly string[]): WriteRecord | null {
  if (typeof data !== 'object' || data === null) return null
  const r = data as Record<string, unknown>
  if (typeof r.id !== 'string' || !RECORD_ID.test(r.id)) return null
  if (typeof r.root !== 'string' || !roots.includes(r.root)) return null
  if (typeof r.rel !== 'string' || listingRefusal(r.rel) !== null || typeof r.key !== 'string' || r.key !== keyFor(r.root, r.rel)) return null
  if (typeof r.kept !== 'string' || !/^[0-9a-f]{64}$/.test(r.kept) || typeof r.written !== 'string' || !/^[0-9a-f]{64}$/.test(r.written)) return null
  if (typeof r.at !== 'string' || Number.isNaN(Date.parse(r.at))) return null
  if (!['pending', 'written', 'not-replaced', 'undone'].includes(String(r.state))) return null
  return r as unknown as WriteRecord
}

export async function readRecord(vault: string, id: string, roots: readonly string[] = HANDHELD_ROOTS): Promise<WriteRecord | null> {
  if (!RECORD_ID.test(id)) return null
  const path = join(vault, STORE_FOLDER, 'writes', `${id}.json`)
  const info = await stat(path).catch(() => null)
  if (!info?.isFile() || info.size > 64 * 1024) return null
  try {
    return recordOf(JSON.parse(await readFile(path, 'utf8')), roots)
  } catch {
    return null
  }
}

/** The most recent puts, newest first. A damaged record is left out, never shown as fine. */
export async function listWrites(vault: string, limit = 20, roots: readonly string[] = HANDHELD_ROOTS): Promise<WriteSummary[]> {
  const names = await readdir(join(vault, STORE_FOLDER, 'writes')).catch(() => [] as string[])
  const ids = names.filter((n) => n.endsWith('.json')).map((n) => n.slice(0, -5)).filter((id) => RECORD_ID.test(id)).sort().reverse()
  const out: WriteSummary[] = []
  for (const id of ids) {
    if (out.length >= limit) break
    const record = await readRecord(vault, id, roots)
    if (record === null) continue
    const name = record.rel.split('/').pop() ?? record.rel
    out.push({ id, name, root: record.root, rel: record.rel, at: record.at, state: record.state, canUndo: record.state === 'written' || record.state === 'pending' })
  }
  return out
}

/* ---- Looking: one answer per save, nothing written ---- */

export interface CompareRow {
  id: string
  key: string
  root: string
  rel: string
  bytes: number
  mtimeSec: number
  answer: Answer | 'not-checked'
  /** The handheld's checksum, when it was read. */
  handheld: string | null
  /** The computer's checksum, when it has a copy. */
  computer: string | null
  common: string | null
}

export type LookResult =
  | { ok: true; rows: CompareRow[]; leftOut: number; computerOnly: number; notes: string[] }
  | { ok: false; reason: 'stopped' | 'link' }

/**
 * Answers for every save on the handheld. A save with a computer copy is checksummed on the handheld (up to the copy
 * limit per look); the rest are left "not-checked" with a reason, and nothing is guessed.
 */
export async function compareLook(input: { link: Link; listings: ListingParse[]; index: StoredIndex; includeStates: boolean; signal: AbortSignal }): Promise<LookResult> {
  const seen = new Map<string, RemoteFile>()
  for (const listing of input.listings) {
    for (const file of listing.files) {
      const key = keyFor(file.root, file.rel)
      if (!seen.has(key)) seen.set(key, file)
    }
  }
  const rows: CompareRow[] = []
  const notes: string[] = []
  let leftOut = 0
  let hashed = 0
  for (const [key, file] of [...seen.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (!input.includeStates && isSaveState(file.rel)) {
      leftOut += 1
      continue
    }
    const stored = input.index.saves[key]
    const computer = computerSideOf(stored)
    const common = stored?.common ?? null
    const row: CompareRow = { id: String(rows.length + 1), key, root: file.root, rel: file.rel, bytes: file.bytes, mtimeSec: file.mtimeSec, answer: 'handheld-newer', handheld: null, computer, common }
    if (computer === null) {
      rows.push(row)
      continue
    }
    if (hashed >= LIMITS.copyFiles) {
      row.answer = 'not-checked'
      rows.push(row)
      continue
    }
    hashed += 1
    const h = await input.link.sha256(file.rel, file.root, input.signal)
    if (!h.ok) {
      if (h.reason === 'stopped') return { ok: false, reason: 'stopped' }
      if (h.reason === 'link') return { ok: false, reason: 'link' }
      row.answer = 'not-checked'
      rows.push(row)
      continue
    }
    row.handheld = h.sha256
    row.answer = answerOf(h.sha256, computer, stored?.common)
    rows.push(row)
  }
  const computerOnly = [...Object.keys(input.index.saves)].filter((k) => !seen.has(k)).length
  if (hashed >= LIMITS.copyFiles) notes.push(`Only the first ${LIMITS.copyFiles} saves with a copy on this computer were checked. Look again after copying these.`)
  rows.forEach((row, i) => {
    row.id = String(i + 1)
  })
  return { ok: true, rows, leftOut, computerOnly, notes }
}

/* ---- Going: the copies, then the puts, each with its own check ---- */

export type RowResult = 'copied' | 'written' | 'unconfirmed' | 'changed' | 'running' | 'link-lost' | 'stopped' | 'failed' | 'not-chosen' | 'not-done'

export interface GoOutcome {
  status: 'done' | 'stopped' | 'link-lost' | 'refused'
  results: Record<string, RowResult>
  /** The put records, for Undo, by row id. */
  recordIds: Record<string, string>
  copy: CopyOutcome | null
  refused?: string
}

/** Which rows are copied and which are put. A both-changed save needs a choice; without one it is left alone. */
export function choicesFor(rows: CompareRow[], choices: Record<string, string>): { handheld: CompareRow[]; computer: CompareRow[]; notChosen: CompareRow[] } {
  const handheld: CompareRow[] = []
  const computer: CompareRow[] = []
  const notChosen: CompareRow[] = []
  for (const row of rows) {
    if (row.answer === 'handheld-newer') handheld.push(row)
    else if (row.answer === 'computer-newer') computer.push(row)
    else if (row.answer === 'both') {
      if (choices[row.id] === 'handheld') handheld.push(row)
      else if (choices[row.id] === 'computer') computer.push(row)
      else notChosen.push(row)
    }
  }
  return { handheld, computer, notChosen }
}

export async function compareGo(input: {
  vault: string
  rows: CompareRow[]
  choices: Record<string, string>
  link: Link
  wl: WriteLink
  signal: AbortSignal
  progress(done: number, total: number): void
  now?: () => Date
  roots?: readonly string[]
}): Promise<GoOutcome> {
  const results: Record<string, RowResult> = {}
  const recordIds: Record<string, string> = {}
  const dirs = await storeDirs(input.vault)
  if (dirs === null) return { status: 'refused', results, recordIds, copy: null, refused: 'The copy folder on this computer could not be made. Nothing was changed.' }
  const { handheld, computer, notChosen } = choicesFor(input.rows, input.choices)
  for (const row of notChosen) results[row.id] = 'not-chosen'

  // Copies first. runCopy takes its own lock, so it runs outside the put locks below.
  let copy: CopyOutcome | null = null
  if (handheld.length > 0) {
    const plan: CopyPlan = {
      items: handheld.map((row) => ({ key: row.key, root: row.root, rel: row.rel, bytes: row.bytes, mtimeSec: row.mtimeSec, action: 'copy' as const })),
      counts: { copy: handheld.length, unchanged: 0, later: 0, 'too-big': 0 },
      bytesToCopy: handheld.reduce((sum, row) => sum + row.bytes, 0),
      skipped: {},
      notes: []
    }
    const out = await runCopy({ vault: input.vault, plan, link: input.link, signal: input.signal, progress: input.progress, now: input.now, roots: input.roots })
    if ('refused' in out) {
      for (const row of [...handheld, ...computer]) results[row.id] = 'not-done'
      return { status: 'refused', results, recordIds, copy: null, refused: out.refused }
    }
    copy = out
    if (out.status === 'disk') {
      for (const row of [...handheld, ...computer]) results[row.id] = 'not-done'
      return { status: 'refused', results, recordIds, copy, refused: 'The copy folder on this computer could not be written. Nothing else was changed.' }
    }
    for (const row of handheld) results[row.id] = out.status === 'done' ? 'copied' : out.status === 'stopped' ? 'stopped' : 'link-lost'
    if (out.status !== 'done') {
      for (const row of computer) results[row.id] = 'not-done'
      return { status: out.status === 'stopped' ? 'stopped' : 'link-lost', results, recordIds, copy }
    }
  }

  // Puts: one game check first, then each save under its own lock with its own steps.
  const now = input.now ?? (() => new Date())
  const gate = gateOf(await input.wl.busy(input.signal))
  if (gate !== 'ok') {
    for (const row of computer) results[row.id] = gate === 'running' ? 'running' : gate
    return { status: gate === 'stopped' ? 'stopped' : gate === 'link-lost' ? 'link-lost' : 'done', results, recordIds, copy }
  }
  let stopped: 'stopped' | 'link-lost' | null = null
  let done = 0
  for (const row of computer) {
    if (stopped !== null || input.signal.aborted || row.handheld === null || row.computer === null) {
      results[row.id] = stopped ?? (input.signal.aborted ? 'stopped' : 'changed')
      if (input.signal.aborted && stopped === null) stopped = 'stopped'
      continue
    }
    const kept = row.handheld
    const write = row.computer
    const outcome = await locked(dirs.root, async () => {
      const index = await loadIndex(dirs.root, input.roots ?? HANDHELD_ROOTS)
      if (index === null) return { outcome: 'failed' as WriteOutcome, id: null }
      return replaceOne({ dirs, index, link: input.link, wl: input.wl, signal: input.signal, now }, { key: row.key, root: row.root, rel: row.rel, kept, write })
    })
    done += 1
    input.progress(done, computer.length)
    results[row.id] = outcome.outcome === 'written' ? 'written' : outcome.outcome
    if (outcome.id !== null) recordIds[row.id] = outcome.id
    if (outcome.outcome === 'stopped' || outcome.outcome === 'link-lost') stopped = outcome.outcome
  }
  const values = Object.values(results)
  const status = values.includes('stopped') ? 'stopped' : values.includes('link-lost') ? 'link-lost' : 'done'
  return { status, results, recordIds, copy }
}

/** One calm sentence for the window. It only counts what happened. */
export function goMessage(out: GoOutcome): string {
  if (out.status === 'refused') return out.refused ?? 'Nothing was changed.'
  const count = (r: RowResult) => Object.values(out.results).filter((x) => x === r).length
  const parts: string[] = []
  if (count('copied') > 0) parts.push(`${count('copied')} copied to this computer`)
  if (out.copy && out.copy.failed > 0) parts.push(`${out.copy.failed} could not be checked and were not copied`)
  if (count('written') > 0) parts.push(`${count('written')} put on the handheld`)
  if (count('unconfirmed') > 0) parts.push(`${count('unconfirmed')} could not be checked on the handheld. Look at them again before anything else`)
  if (count('changed') > 0) parts.push(`${count('changed')} changed on the handheld since the preview, so not replaced`)
  if (count('running') > 0) parts.push(`${count('running')} not put: a game is running on the handheld, or it could not be told`)
  if (count('not-chosen') > 0) parts.push(`${count('not-chosen')} left alone: no choice was made`)
  if (count('link-lost') > 0 || count('stopped') > 0 || count('not-done') > 0) parts.push('the rest were not finished. Each save is either the old one or the new one')
  if (parts.length === 0) return 'Nothing needed a change.'
  return `${parts.join('. ')}.`
}
