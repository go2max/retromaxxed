/*
 * Send games from this computer to the paired handheld over Wi-Fi (issue #127, the games step).
 *
 * Rules that hold here:
 * - Writing happens only below /roms or /roms2, in one console folder, and only new files are made. Nothing is ever
 *   replaced: a file is placed with `mv -n`, which refuses to overwrite, after a check that its name is free.
 * - Each file is first sent to a hidden temporary name in the same folder (".send-<8 hex>.tmp"), checked on the
 *   handheld with sha256sum against the computer's own SHA-256, and only then placed under its real name.
 * - A set of files (a game sheet and the files it lists) is placed only when every file of the set was sent and
 *   checked. The sheet is placed last. If placing fails part way, every file this run placed is removed again (they
 *   were made a moment ago by this run), so no half game is left visible.
 * - A dropped connection or Stop leaves only temporary names. The next run removes temporary names of that one shape.
 * - gamelist.xml is never touched. The handheld's menu finds new games when it next starts.
 *
 * Every command sent to the handheld is built here from quoted parts. Names from the handheld are only compared; the
 * only names used in a command are ones this module made, or ones the import plan accepted.
 */
import { createHash, randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { createReadStream } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { quotePosix } from './ssh-switch'
import { HANDHELD_ROOTS, sshStream, storeDirs, type HashResult, type StreamOutcome } from './handheld-wifi-saves'

export const SEND_LIMITS = {
  /** Most bytes of a folder listing read from the handheld. */
  listBytes: 16 * 1024 * 1024,
  /** Most bytes of the free-space answer read from the handheld. */
  spaceBytes: 4096,
  /** Longest file name sent. Keeps the hidden temporary name well under the usual 255 characters. */
  nameChars: 200
} as const

/** Our temporary names: one shape only. Anything else in a games folder is never touched. */
const TEMP_NAME = /^\.send-[0-9a-f]{8}\.tmp$/
const FOLDER = /^[a-z0-9_.-]{1,64}$/
const SHA256 = /^[0-9a-f]{64}$/
const CMD_TIMEOUT_MS = 60_000
const LIST_TIMEOUT_MS = 120_000
const UPLOAD_KEEPALIVE = ['-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3']

/* ---- Names ---- */

/** Why a file name can't be sent to the handheld, or null. A name is one part only: no folder, never hidden. */
export function sendNameRefusal(name: string): string | null {
  if (name.length === 0 || name.length > SEND_LIMITS.nameChars) return 'has a name too long to send'
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\\/:]/.test(name)) return 'has a character this app does not send'
  if (name.startsWith('.')) return 'has a hidden or dotted name'
  return null
}

/** A new hidden temporary name, made here. Never taken from the handheld. */
export function tempNameFor(): string {
  return `.send-${randomBytes(4).toString('hex')}.tmp`
}

/** True for a name this module made (tempNameFor). */
export function isOurTempName(name: string): boolean {
  return TEMP_NAME.test(name)
}

/** The games folder's plain label. Only the two folders the handheld has. */
export function rootLabel(root: string): string {
  return root === '/roms2' ? 'Games folder 2' : 'Games folder 1'
}

/** The remote path of one file, or null when the parts are not ones this module sends. */
function remoteFile(allowed: readonly string[], root: string, folder: string, name: string): string | null {
  if (!allowed.includes(root)) return null
  if (!FOLDER.test(folder)) return null
  if (sendNameRefusal(name) !== null && !isOurTempName(name)) return null
  return quotePosix(`${root}/${folder}/${name}`)
}

/* ---- Reading the handheld's answers ---- */

/** The free space from `df -Pk`, in bytes. Null when the answer is not in the shape expected: never guessed. */
export function parseSpace(text: string): number | null {
  const lines = text.split('\n').map((l) => l.trim()).filter((l) => l !== '')
  if (lines.length < 2) return null
  const fields = (lines[lines.length - 1] ?? '').split(/\s+/)
  if (fields.length < 6) return null
  const kilobytes = Number(fields[3])
  if (!Number.isSafeInteger(kilobytes) || kilobytes < 0) return null
  return kilobytes * 1024
}

export interface GameFile {
  folder: string
  fileName: string
}

/** "folder/name" records, one folder down, with the shape only. Names are not judged here. */
function splitRecords(text: Buffer): GameFile[] {
  const files: GameFile[] = []
  for (const record of text.toString('utf8').split('\u0000')) {
    const slash = record.indexOf('/')
    if (slash <= 0 || record.indexOf('/', slash + 1) >= 0 || slash === record.length - 1) continue
    files.push({ folder: record.slice(0, slash), fileName: record.slice(slash + 1) })
  }
  return files
}

/** Files one folder down, from a NUL-separated "folder/name" list. Anything not in that shape is counted, not kept. */
export function parseGameListing(text: Buffer): { files: GameFile[]; skipped: number } {
  const files: GameFile[] = []
  let skipped = 0
  for (const record of text.toString('utf8').split('\u0000')) {
    if (record === '') continue
    const slash = record.indexOf('/')
    if (slash <= 0 || record.indexOf('/', slash + 1) >= 0) {
      skipped += 1
      continue
    }
    const folder = record.slice(0, slash)
    const fileName = record.slice(slash + 1)
    if (sendNameRefusal(folder) !== null || sendNameRefusal(fileName) !== null) {
      skipped += 1
      continue
    }
    files.push({ folder, fileName })
  }
  return { files, skipped }
}

/** The lower-case "folder/name" keys the import plan uses for "already there". */
export function existingKeys(files: GameFile[]): Set<string> {
  return new Set(files.map((f) => `${f.folder}/${f.fileName}`.toLowerCase()))
}

/* ---- The link ---- */

export type SpaceResult = { ok: true; freeBytes: number } | { ok: false; reason: 'link' | 'stopped' | 'missing' | 'bad' }
export type ListingResult = { ok: true; files: GameFile[]; skipped: number } | { ok: false; reason: 'link' | 'stopped' | 'too-big' | 'missing' }
export type UploadResult = { ok: true; sha256: string } | { ok: false; reason: 'link' | 'stopped' | 'local-changed' | 'exists' | 'refused' | 'failed' }
export type StepResult = 'ok' | 'link' | 'stopped' | 'exists' | 'refused' | 'failed'

/** What a send needs from the handheld. The real one runs ssh; the tests pass a fake. */
export interface GameLink {
  space(root: string, signal: AbortSignal): Promise<SpaceResult>
  listing(root: string, signal: AbortSignal): Promise<ListingResult>
  makeFolder(root: string, folder: string, signal: AbortSignal): Promise<StepResult>
  upload(root: string, folder: string, temp: string, localPath: string, bytes: number, signal: AbortSignal): Promise<UploadResult>
  hash(root: string, folder: string, temp: string, signal: AbortSignal): Promise<HashResult>
  place(root: string, folder: string, temp: string, name: string, signal: AbortSignal): Promise<StepResult>
  remove(root: string, files: GameFile[], signal: AbortSignal): Promise<StepResult>
  temps(root: string, signal: AbortSignal): Promise<{ ok: true; files: GameFile[] } | { ok: false; reason: 'link' | 'stopped' | 'too-big' }>
}

function stepOf(out: StreamOutcome): StepResult {
  if (out.kind === 'stopped') return 'stopped'
  if (out.kind !== 'exit' || out.code === 255 || out.code === null) return 'link'
  if (out.code === 17) return 'exists'
  return out.code === 0 ? 'ok' : 'failed'
}

/**
 * The real link: ssh with the app's own config file, so the host key check is ssh's own. Only the games folders in
 * `roots` are ever read or written: the handheld's two, unless a test passes its own folder.
 */
export function sshGames(configPath: string, roots: readonly string[] = HANDHELD_ROOTS): GameLink {
  const allowed = roots
  const base = (command: string, extra: string[] = []) => ['-F', configPath, '-o', 'BatchMode=yes', ...extra, 'handheld', command]
  return {
    async space(root, signal) {
      if (!allowed.includes(root)) return { ok: false, reason: 'bad' }
      const out = await sshStream(base(`df -Pk ${quotePosix(root)}`), SEND_LIMITS.spaceBytes, signal, CMD_TIMEOUT_MS)
      if (out.kind === 'stopped') return { ok: false, reason: 'stopped' }
      if (out.kind !== 'exit' || out.code === 255 || out.code === null) return { ok: false, reason: 'link' }
      if (out.code !== 0) return { ok: false, reason: 'missing' }
      const bytes = parseSpace(out.data.toString('utf8'))
      return bytes === null ? { ok: false, reason: 'bad' } : { ok: true, freeBytes: bytes }
    },
    async listing(root, signal) {
      if (!allowed.includes(root)) return { ok: false, reason: 'missing' }
      const command = `find -P ${quotePosix(root)} -mindepth 2 -maxdepth 2 -type f -printf '%P\\0'`
      const out = await sshStream(base(command), SEND_LIMITS.listBytes, signal, LIST_TIMEOUT_MS)
      if (out.kind === 'stopped') return { ok: false, reason: 'stopped' }
      if (out.kind === 'too-big') return { ok: false, reason: 'too-big' }
      if (out.kind !== 'exit' || out.code === 255 || out.code === null) return { ok: false, reason: 'link' }
      if (out.code !== 0 && out.data.length === 0) return { ok: false, reason: 'missing' }
      return { ok: true, ...parseGameListing(out.data) }
    },
    async makeFolder(root, folder, signal) {
      if (!allowed.includes(root) || !FOLDER.test(folder)) return 'refused'
      const dir = quotePosix(`${root}/${folder}`)
      // Makes one folder, and only when the name is free. A link in its place is refused, never followed.
      const command = `if test -L ${dir}; then exit 18; fi; if test -d ${dir}; then exit 0; fi; mkdir -- ${dir}`
      const out = await sshStream(base(command), 4096, signal, CMD_TIMEOUT_MS)
      if (out.kind === 'stopped') return 'stopped'
      if (out.kind !== 'exit' || out.code === 255 || out.code === null) return 'link'
      return out.code === 0 ? 'ok' : 'refused'
    },
    async upload(root, folder, temp, localPath, bytes, signal) {
      const path = remoteFile(allowed, root, folder, temp)
      if (path === null || !isOurTempName(temp)) return { ok: false, reason: 'refused' }
      // set -C: the shell refuses to write over a file that already exists, so the temporary name is always new.
      return sshUpload(base(`set -C; cat > ${path}`, UPLOAD_KEEPALIVE), localPath, bytes, signal)
    },
    async hash(root, folder, temp, signal) {
      const path = remoteFile(allowed, root, folder, temp)
      if (path === null || !isOurTempName(temp)) return { ok: false, reason: 'gone' }
      const command = `test -f ${path} && test ! -L ${path} && sha256sum -- ${path}`
      const out = await sshStream(base(command), 4096, signal, CMD_TIMEOUT_MS)
      if (out.kind === 'stopped') return { ok: false, reason: 'stopped' }
      if (out.kind !== 'exit' || out.code === 255 || out.code === null) return { ok: false, reason: 'link' }
      if (out.code !== 0) return { ok: false, reason: 'gone' }
      const text = out.data.toString('utf8')
      const hex = text.slice(0, 64)
      if (!SHA256.test(hex) || text.charAt(64) !== ' ') return { ok: false, reason: 'bad' }
      return { ok: true, sha256: hex }
    },
    async place(root, folder, temp, name, signal) {
      const from = remoteFile(allowed, root, folder, temp)
      const to = remoteFile(allowed, root, folder, name)
      if (from === null || to === null || !isOurTempName(temp)) return 'refused'
      // Exit 17 when the name is taken. mv -n never replaces a file. Not ln: games cards are usually exFAT or FAT32,
      // which have no hard links. mv -n may end with 0 without moving, so what is there afterwards decides.
      const taken = `if test -e ${to} || test -L ${to}; then exit 17; fi`
      const command = `${taken}; mv -n -- ${from} ${to}; if test -e ${from}; then ${taken}; exit 1; fi; test -f ${to}`
      return stepOf(await sshStream(base(command), 4096, signal, CMD_TIMEOUT_MS))
    },
    async remove(root, files, signal) {
      const paths: string[] = []
      for (const f of files) {
        const path = remoteFile(allowed, root, f.folder, f.fileName)
        if (path === null) return 'refused'
        paths.push(path)
      }
      if (paths.length === 0) return 'ok'
      // Only names this run made: its hidden temporary names, or files it placed a moment ago. rm -f never takes a folder.
      return stepOf(await sshStream(base(`rm -f -- ${paths.join(' ')}`), 4096, signal, CMD_TIMEOUT_MS))
    },
    async temps(root, signal) {
      if (!allowed.includes(root)) return { ok: false, reason: 'link' }
      const command = `find -P ${quotePosix(root)} -mindepth 2 -maxdepth 2 -type f -name '.send-????????.tmp' -printf '%P\\0'`
      const out = await sshStream(base(command), SEND_LIMITS.listBytes, signal, LIST_TIMEOUT_MS)
      if (out.kind === 'stopped') return { ok: false, reason: 'stopped' }
      if (out.kind === 'too-big') return { ok: false, reason: 'too-big' }
      if (out.kind !== 'exit' || out.code === 255 || out.code === null) return { ok: false, reason: 'link' }
      return { ok: true, files: splitRecords(out.data).filter((f) => isOurTempName(f.fileName)) }
    }
  }
}

/** Streams one local file into a remote command's input, counting and hashing the bytes as they go. */
function sshUpload(args: string[], localPath: string, bytes: number, signal: AbortSignal): Promise<UploadResult> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve({ ok: false, reason: 'stopped' })
    const child = spawn('ssh', args, { shell: false, windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] })
    const source = createReadStream(localPath)
    const sha = createHash('sha256')
    let seen = 0
    let settled = false
    const finish = (result: UploadResult) => {
      if (settled) return
      settled = true
      signal.removeEventListener('abort', onAbort)
      resolve(result)
    }
    const onAbort = () => {
      source.destroy()
      child.kill()
      finish({ ok: false, reason: 'stopped' })
    }
    signal.addEventListener('abort', onAbort)
    source.on('data', (chunk: string | Buffer) => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
      seen += buf.length
      if (seen > bytes) {
        source.destroy()
        child.kill()
        finish({ ok: false, reason: 'local-changed' })
        return
      }
      sha.update(buf)
    })
    source.on('error', () => {
      child.kill()
      finish({ ok: false, reason: 'failed' })
    })
    child.stdin.on('error', () => {
      /* the close handler decides the outcome */
    })
    child.on('error', () => finish({ ok: false, reason: 'link' }))
    child.on('close', (code) => {
      if (code === 0 && seen === bytes) return finish({ ok: true, sha256: sha.digest('hex') })
      if (code === 0) return finish({ ok: false, reason: 'local-changed' })
      if (code === 255 || code === null) return finish({ ok: false, reason: 'link' })
      if (code === 1) return finish({ ok: false, reason: 'exists' })
      finish({ ok: false, reason: 'failed' })
    })
    source.pipe(child.stdin)
  })
}

/* ---- The record of what was sent ---- */

export interface SendRecord {
  when: string
  root: string
  status: 'done' | 'stopped' | 'link-lost' | 'failed'
  placed: { folder: string; name: string; bytes: number; sha256: string; group: string | null }[]
  notPlaced: { folder: string; name: string; reason: string }[]
}

/** Writes one record per run in the vault's own folder. Each name is new, so nothing is overwritten. */
export async function writeSendRecord(vault: string, record: SendRecord, now: Date): Promise<boolean> {
  const dirs = await storeDirs(vault)
  if (dirs === null) return false
  const sends = join(dirs.root, 'sends')
  await mkdir(sends, { recursive: true })
  const name = `${now.toISOString().replace(/[:.]/g, '-')}-${randomBytes(3).toString('hex')}.json`
  await writeFile(join(sends, name), `${JSON.stringify(record, null, 2)}\n`, { flag: 'wx' })
  return true
}

/* ---- The send itself ---- */

export interface StagedFile {
  folder: string
  name: string
  temp: string
  bytes: number
  /** The set this file belongs to (its game sheet's name), or null for a single file. */
  group: string | null
  /** True for the game sheet of its set: placed last. */
  sheet: boolean
  /** Computer's own file, as a path. Used only by the send, never sent to the window. */
  localPath: string
  /** The checksum the handheld gave for the staged copy, once it matched. */
  sha256?: string
}

export interface SendRunOutcome {
  status: 'done' | 'stopped' | 'link-lost' | 'failed'
  placed: StagedFile[]
  notPlaced: { file: StagedFile; reason: string }[]
  message: string
}

/**
 * Sends the files of a plan: stage each to a temporary name and check it, then place the sets whole. Stops at a dropped
 * link or Stop. Nothing is placed after a stop, and every placed file of a run that fails part way is removed again.
 */
export async function sendFiles(input: { root: string; link: GameLink; files: StagedFile[]; signal: AbortSignal; progress(done: number, total: number): void }): Promise<SendRunOutcome> {
  const { link, root, signal } = input
  const fresh = new AbortController().signal
  const staged: StagedFile[] = []
  const notPlaced: { file: StagedFile; reason: string }[] = []
  const badSets = new Set<string>()
  const total = input.files.reduce((sum, f) => sum + f.bytes, 0)
  let done = 0
  let stopped: 'stopped' | 'link-lost' | null = null
  input.progress(0, total)

  // Phase 1: stage every file under its temporary name and check it. Nothing visible changes in this phase.
  for (const file of input.files) {
    if (signal.aborted) {
      stopped = 'stopped'
      break
    }
    const up = await link.upload(root, file.folder, file.temp, file.localPath, file.bytes, signal)
    let reason: string | null = null
    let end = false
    if (!up.ok) {
      if (up.reason === 'stopped') {
        stopped = 'stopped'
        end = true
      } else if (up.reason === 'link') {
        stopped = 'link-lost'
        end = true
      } else reason = up.reason === 'local-changed' ? 'changed while it was being sent' : 'could not be sent'
    } else {
      const check = await link.hash(root, file.folder, file.temp, signal)
      if (!check.ok) {
        if (check.reason === 'stopped') stopped = 'stopped'
        else if (check.reason === 'link') stopped = 'link-lost'
        else reason = 'could not be checked on the handheld'
        end = stopped !== null
      } else if (check.sha256 !== up.sha256) reason = 'did not match on the handheld, so it was not placed'
      else {
        file.sha256 = up.sha256
        staged.push(file)
      }
    }
    if (reason !== null) {
      notPlaced.push({ file, reason })
      if (file.group) badSets.add(file.group)
    }
    done += file.bytes
    input.progress(done, total)
    if (end) break
  }
  // A set with one file missing is not placed at all.
  const placeable: StagedFile[] = []
  for (const file of staged) {
    if (file.group !== null && badSets.has(file.group)) notPlaced.push({ file, reason: 'its set has a file that could not be sent' })
    else placeable.push(file)
  }

  // Phase 2: place. Single files and a set's files first, the game sheet last. A single file that cannot be placed is
  // left out and the rest go on. A set with a file that cannot be placed is taken back whole, so no part of it shows.
  const placed: StagedFile[] = []
  if (stopped === null) {
    const order = [...placeable.filter((f) => !f.sheet), ...placeable.filter((f) => f.sheet)]
    const lostSets = new Set<string>()
    for (let i = 0; i < order.length; i += 1) {
      const file = order[i]!
      if (file.group !== null && lostSets.has(file.group)) {
        notPlaced.push({ file, reason: 'its set could not be placed, so it was left out' })
        continue
      }
      const step = signal.aborted ? 'stopped' : await link.place(root, file.folder, file.temp, file.name, signal)
      if (step === 'ok') {
        placed.push(file)
        continue
      }
      if (step === 'stopped' || step === 'link') {
        // Nothing more is placed. What this run placed is taken back below.
        stopped = step === 'stopped' ? 'stopped' : 'link-lost'
        notPlaced.push({ file, reason: 'stopped before it was placed' })
        for (const rest of order.slice(i + 1)) notPlaced.push({ file: rest, reason: 'not reached because the run stopped' })
        break
      }
      const why = step === 'exists' ? 'a file with this name is already there, so it was not replaced' : 'could not be placed'
      notPlaced.push({ file, reason: why })
      if (file.group === null) continue
      // Its set can't be whole: take back the files of the set this run placed, and leave the rest of the set out.
      lostSets.add(file.group)
      const mine = placed.filter((p) => p.group === file.group)
      if (mine.length > 0) {
        const undo = await link.remove(root, mine.map((p) => ({ folder: p.folder, fileName: p.name })), fresh)
        for (const p of mine) {
          placed.splice(placed.indexOf(p), 1)
          notPlaced.push({ file: p, reason: undo === 'ok' ? 'removed again, because its set could not be placed' : 'left in place, because it could not be removed again' })
        }
      }
    }
    if (stopped !== null && placed.length > 0) {
      const undo = await link.remove(root, placed.map((p) => ({ folder: p.folder, fileName: p.name })), fresh)
      for (const p of placed.splice(0)) notPlaced.push({ file: p, reason: undo === 'ok' ? 'removed again, because the run stopped' : 'left in place, because it could not be removed again' })
    }
  } else {
    for (const file of placeable) notPlaced.push({ file, reason: 'not placed, because the run stopped' })
  }

  // Phase 3: the temporary names are removed. A failure leaves only hidden names, which the next run removes.
  await link.remove(root, input.files.map((f) => ({ folder: f.folder, fileName: f.temp })), fresh)

  const status: SendRunOutcome['status'] = stopped === 'stopped' ? 'stopped' : stopped === 'link-lost' ? 'link-lost' : notPlaced.length > 0 ? 'failed' : 'done'
  return { status, placed, notPlaced, message: sendMessage(status, placed.length, notPlaced.length) }
}

/** One calm sentence for the window. Counts only what is true. */
export function sendMessage(status: SendRunOutcome['status'], placed: number, notPlaced: number): string {
  const parts: string[] = []
  if (status === 'stopped') parts.push('Stopped. Nothing from the rest of this run was put in the games folder.')
  if (status === 'link-lost') parts.push('The connection to the handheld dropped. Nothing from the rest of this run was put in the games folder. Send again when the handheld is back on the network.')
  if (status === 'failed' && placed === 0) parts.push('Nothing was put in the games folder.')
  if (placed > 0) parts.push(`Sent ${placed} ${placed === 1 ? 'file' : 'files'}.`)
  if (notPlaced > 0) parts.push(`${notPlaced} ${notPlaced === 1 ? 'file was' : 'files were'} not sent. The rest of the games are unchanged.`)
  if (parts.length === 0) parts.push('Nothing was sent.')
  if (placed > 0 && status === 'done') parts.push('The handheld’s menu finds new games when it next starts. gamelist.xml was not changed.')
  return parts.join(' ')
}

/** Removes the hidden temporary names an earlier, stopped run made, and nothing else. */
export async function clearOldTemps(root: string, link: GameLink, signal: AbortSignal): Promise<{ removed: number; ok: boolean }> {
  const found = await link.temps(root, signal)
  if (!found.ok) return { removed: 0, ok: false }
  if (found.files.length === 0) return { removed: 0, ok: true }
  const step = await link.remove(root, found.files, signal)
  return { removed: step === 'ok' ? found.files.length : 0, ok: step === 'ok' }
}
