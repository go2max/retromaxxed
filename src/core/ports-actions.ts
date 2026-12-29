/**
 * Ports: the actions behind the Ports tool. Two things can be done to a port:
 *  - back it up: copy its files to a new folder on this computer, then read every copy back and check it;
 *  - set it aside: move its script and folder files into the card's archive, through changes.ts, so History can
 *    undo it exactly. Nothing is deleted.
 *
 * Plans are built only from what listPorts read now. A port that is "unknown", is missing its folder, has a link
 * inside, or has a file this app won't move is refused, and the reason is said in plain words. A shared folder is
 * never moved: only its script is set aside. Card paths stay in this module; the window only gets ids and names.
 */
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, mkdir, open, readdir, readFile, rename, rmdir, stat, unlink, type FileHandle } from 'node:fs/promises'
import { applyPlan, planFiles } from './changes'
import { isKeptSave, listPorts, type PortRow } from './ports'
import { checkDrive } from './safety'
import { gamesPartitions } from './scan'
import type { ApplyOutcome } from './types'
import type { ChangePlan, Drive } from './types'

/** Ports whose files would make more than this many changes are refused. Same limit as changes.ts. */
export const MAX_PORT_FILES = 2000
/** Instructions from port.json or a text file are cut to this many characters. */
export const INSTRUCTIONS_MAX_CHARS = 2000
const INSTRUCTIONS_FILE_MAX_BYTES = 16 * 1024
const CARD_ROOT_NAME = 'ports'

export interface PortFile {
  /** Path relative to the games partition root, always with "/". */
  path: string
  bytes: number
  sha256?: string
}

export interface PortTarget {
  row: PortRow
  /** Card paths relative to the games partition root, for the script and folder files that will move. */
  paths: string[]
  /** Save files (and game lists) inside the port's folder. They stay on the card and are not moved. */
  keptSaves: string[]
}

export type PortRefusal = { ok: false; reason: string } | { ok: true; target: PortTarget }

/** The ports folder on the games partition, with the name it has on the card. Null when there is none. */
export async function portsFolderOf(root: string): Promise<{ abs: string; rel: string } | null> {
  let entries
  try {
    entries = await readdir(root, { withFileTypes: true })
  } catch {
    return null
  }
  const hit = entries.find((e) => e.name.toLowerCase() === CARD_ROOT_NAME && e.isDirectory() && !e.isSymbolicLink())
  return hit ? { abs: `${root}/${hit.name}`, rel: hit.name } : null
}

/** Lists the ports on the single games partition. Only reads. Refuses when the card has none, or more than one. */
export async function listCardPorts(drive: Drive): Promise<
  | { ok: false; reason: string }
  | { ok: true; rows: PortRow[]; complete: boolean; unreadable: string[]; folderFound: boolean; root: string; portsRel: string; leftoverSaves: number }
> {
  const safety = checkDrive(drive)
  if (!safety.ok) return { ok: false, reason: safety.reason }
  const partitions = gamesPartitions(drive)
  if (partitions.length !== 1 || !partitions[0]!.mountPath) {
    return { ok: false, reason: 'The games partition is not there, or the card has more than one. Ports are only listed for one games partition.' }
  }
  const root = partitions[0]!.mountPath!
  const folder = await portsFolderOf(root)
  if (!folder) return { ok: true, rows: [], complete: true, unreadable: [], folderFound: false, root, portsRel: CARD_ROOT_NAME, leftoverSaves: 0 }
  const list = await listPorts(folder.abs)
  return { ok: true, rows: list.rows, complete: list.complete, unreadable: list.unreadable, folderFound: true, root, portsRel: folder.rel, leftoverSaves: list.leftoverSaves }
}

/** Every file under a folder, as card paths. Refuses (null) when a link or an unreadable part is found. */
async function filesUnder(abs: string, rel: string): Promise<{ path: string; bytes: number }[] | null> {
  const out: { path: string; bytes: number }[] = []
  const stack: { abs: string; rel: string }[] = [{ abs, rel }]
  while (stack.length > 0) {
    const dir = stack.pop()!
    let entries
    try {
      entries = await readdir(dir.abs, { withFileTypes: true })
    } catch {
      return null
    }
    for (const e of entries) {
      const a = `${dir.abs}/${e.name}`
      const r = `${dir.rel}/${e.name}`
      if (e.isSymbolicLink()) return null
      if (e.isDirectory()) stack.push({ abs: a, rel: r })
      else if (e.isFile()) {
        const st = await lstat(a).catch(() => null)
        if (!st) return null
        out.push({ path: r, bytes: st.size })
      }
      if (out.length > MAX_PORT_FILES) return null
    }
  }
  return out
}

/**
 * Works out what setting one port aside would move. Refuses in plain words when that isn't safe. The row must come
 * from a listing made now, so the caller checks the signature first.
 */
export async function targetFor(drive: Drive, row: PortRow): Promise<PortRefusal> {
  const listed = await listCardPorts(drive)
  if (!listed.ok) return { ok: false, reason: listed.reason }
  if (row.status === 'unknown' && row.folder === null) {
    return { ok: false, reason: `${row.name} can't be matched to a folder, so it is shown only and can't be set aside.` }
  }
  if (row.status === 'unknown' && row.script === null) {
    return { ok: false, reason: `${row.name} has no launch script, so it can't be set aside.` }
  }
  if (row.problems.includes('port-json-unreadable')) {
    return { ok: false, reason: `${row.name} has a port.json that can't be read, so it can't be set aside safely.` }
  }
  const paths: string[] = []
  const keptSaves: string[] = []
  const pr = listed.portsRel
  if (row.script) paths.push(`${pr}/${row.script}`)
  if (row.folder && !row.problems.includes('shared-folder')) {
    const files = await filesUnder(`${listed.root}/${pr}/${row.folder}`, `${pr}/${row.folder}`)
    if (files === null) {
      return { ok: false, reason: `${row.name} has a link or a file that can't be read, so it was not set aside.` }
    }
    for (const f of files) (isKeptSave(f.path) ? keptSaves : paths).push(f.path)
  }
  if (paths.length === 0) return { ok: false, reason: `${row.name} has nothing to set aside.` }
  if (paths.length > MAX_PORT_FILES) return { ok: false, reason: `${row.name} has more than ${MAX_PORT_FILES} files, so it can't be set aside at once.` }
  return { ok: true, target: { row, paths, keptSaves } }
}

/**
 * Preview: a plan from changes.ts for the chosen ports. Refuses the whole set when any port is refused, so the
 * person is never left with half a port on the card. The plan's skipped notes are checked too: any file the plan
 * would leave behind refuses that port.
 */
export async function previewSetAside(
  drive: Drive,
  rows: PortRow[],
  reason: string
): Promise<{ ok: true; plan: ChangePlan; names: string[]; keptSaves: { name: string; count: number }[] } | { ok: false; reason: string }> {
  if (rows.length === 0) return { ok: false, reason: 'No ports were chosen.' }
  const paths: string[] = []
  const keptSaves: { name: string; count: number }[] = []
  const seen = new Set<string>()
  for (const row of rows) {
    const t = await targetFor(drive, row)
    if (!t.ok) return { ok: false, reason: t.reason }
    if (t.target.keptSaves.length > 0) keptSaves.push({ name: row.name, count: t.target.keptSaves.length })
    for (const p of t.target.paths) {
      if (seen.has(p.toLowerCase())) continue
      seen.add(p.toLowerCase())
      paths.push(p)
    }
  }
  if (paths.length > MAX_PORT_FILES) return { ok: false, reason: `These ports have more than ${MAX_PORT_FILES} files together. Choose fewer.` }
  const plan = await planFiles(drive, paths, reason)
  if (plan.steps.length !== paths.length) {
    const why = plan.skipped.length > 0 ? plan.skipped.join(' ') : 'Some files would stay behind.'
    return { ok: false, reason: `Not set aside, so nothing was moved. ${why}` }
  }
  return { ok: true, plan, names: rows.map((r) => r.name), keptSaves }
}

/** Carries out a previewed plan. Undo is in History. */
export async function setAsideApply(drive: Drive, plan: ChangePlan): Promise<ApplyOutcome> {
  return applyPlan(drive, plan)
}

export interface BackupResult {
  ok: boolean
  folder: string | null
  files: number
  bytes: number
  reason: string | null
}

/** A plain file name for a backup folder: ASCII letters, digits, dot, dash, underscore. */
export function safeFolderName(name: string): string {
  const s = name.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._-]+/, '').slice(0, 60)
  return s || 'port'
}

async function sha256Of(abs: string): Promise<{ bytes: number; sha256: string } | null> {
  const h = createHash('sha256')
  let bytes = 0
  try {
    for await (const chunk of createReadStream(abs, { highWaterMark: 1024 * 1024 })) {
      const b = chunk as Buffer
      h.update(b)
      bytes += b.length
    }
  } catch {
    return null
  }
  return { bytes, sha256: h.digest('hex') }
}

/**
 * Backs up one port to a new folder on this computer: the script, and every file in its folder, saves included.
 * Each copy is written under a temporary name, moved into place, then read back from the computer and compared by
 * size and SHA-256 with the card. Any mismatch removes what this backup wrote and says so. Never overwrites.
 */
export async function backupPort(drive: Drive, vault: string, row: PortRow, stamp: string, signal?: AbortSignal): Promise<BackupResult> {
  const fail = (reason: string): BackupResult => ({ ok: false, folder: null, files: 0, bytes: 0, reason })
  const listed = await listCardPorts(drive)
  if (!listed.ok) return fail(listed.reason)
  const srcPaths: string[] = []
  if (row.script) srcPaths.push(`${listed.portsRel}/${row.script}`)
  if (row.folder) {
    const files = await filesUnder(`${listed.root}/${listed.portsRel}/${row.folder}`, `${listed.portsRel}/${row.folder}`)
    if (files === null) return fail(`${row.name} has a link or a file that can't be read, so it was not backed up.`)
    for (const f of files) srcPaths.push(f.path)
  }
  if (srcPaths.length === 0) return fail(`${row.name} has nothing to back up.`)
  if (srcPaths.length > MAX_PORT_FILES) return fail(`${row.name} has more than ${MAX_PORT_FILES} files, so it was not backed up.`)

  const folderRel = `${safeFolderName(row.name)}-${stamp}`
  const dest = `${vault}/ports-backups/${folderRel}`
  try {
    await mkdir(`${vault}/ports-backups`, { recursive: true })
    await mkdir(dest) // fails if it exists: never overwrite
  } catch {
    return fail("The backup folder couldn't be made on this computer, so nothing was copied.")
  }

  const written: string[] = []
  let total = 0
  let count = 0
  const cleanup = async (): Promise<void> => {
    for (const abs of written.reverse()) await unlink(abs).catch(() => {})
    // Only folders this backup made: removed deepest first, and only when empty.
    const dirs = [...new Set(written.map((abs) => abs.slice(0, abs.lastIndexOf('/'))))].sort((a, b) => b.length - a.length)
    for (const d of [...dirs, dest]) await rmdir(d).catch(() => {})
  }

  for (const p of srcPaths) {
    if (signal?.aborted) {
      await cleanup()
      return fail('Stopped. The partial backup was removed.')
    }
    const srcAbs = `${listed.root}/${p}`
    const src = await sha256Of(srcAbs)
    if (src === null) {
      await cleanup()
      return fail(`${p.split('/').pop()} couldn't be read from the card, so the backup was removed.`)
    }
    const rel = p.slice(listed.portsRel.length + 1) // inside ports/
    const outAbs = `${dest}/${rel}`
    const outDir = outAbs.slice(0, outAbs.lastIndexOf('/'))
    const tmp = `${outAbs}.rk3326-tmp`
    try {
      await mkdir(outDir, { recursive: true })
      await copyTo(srcAbs, tmp)
      await rename(tmp, outAbs)
      written.push(outAbs)
    } catch {
      await unlink(tmp).catch(() => {})
      await cleanup()
      return fail("The copy to this computer didn't finish, so the backup was removed.")
    }
    // Read the copy back from the computer and compare it with the card.
    const back = await sha256Of(outAbs)
    if (back === null || back.bytes !== src.bytes || back.sha256 !== src.sha256) {
      await cleanup()
      return fail("A copy didn't match the card when it was read back, so the backup was removed. The card was not changed.")
    }
    total += src.bytes
    count++
  }
  return { ok: true, folder: folderRel, files: count, bytes: total, reason: null }
}

async function copyTo(src: string, dst: string): Promise<void> {
  const from: FileHandle = await open(src, 'r')
  const to = await open(dst, 'wx')
  try {
    const buf = Buffer.alloc(1024 * 1024)
    let pos = 0
    for (;;) {
      const { bytesRead } = await from.read(buf, 0, buf.length, pos)
      if (bytesRead === 0) break
      await to.write(buf, 0, bytesRead)
      pos += bytesRead
    }
    await to.sync()
  } finally {
    await from.close()
    await to.close()
  }
}

/** Reads a port's own instructions from port.json (attr.desc) or a small text file in its folder. Plain text only. */
export async function instructionsOf(drive: Drive, row: PortRow): Promise<string | null> {
  const listed = await listCardPorts(drive)
  if (!listed.ok || !row.folder) return null
  const dir = `${listed.root}/${listed.portsRel}/${row.folder}`
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return null
  }
  const pj = entries.find((e) => e.isFile() && e.name.toLowerCase() === 'port.json')
  if (pj) {
    try {
      const text = (await readSmall(`${dir}/${pj.name}`)) ?? ''
      const data = JSON.parse(text) as { attr?: { desc?: unknown } }
      if (typeof data?.attr?.desc === 'string') return plainText(data.attr.desc)
    } catch {
      // A damaged port.json has no instructions; the list already says so.
    }
  }
  const txt = entries.find((e) => e.isFile() && /\.(txt|md)$/i.test(e.name))
  if (txt) {
    const text = await readSmall(`${dir}/${txt.name}`)
    if (text) return plainText(text)
  }
  return null
}

async function readSmall(abs: string): Promise<string | null> {
  try {
    const st = await stat(abs)
    if (!st.isFile() || st.size > INSTRUCTIONS_FILE_MAX_BYTES) return null
    return await readFile(abs, 'utf8')
  } catch {
    return null
  }
}

/** Plain text from a stranger's file: control and bidi characters removed, cut to INSTRUCTIONS_MAX_CHARS. */
export function plainText(raw: string): string {
  const clean = raw
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '')
    .trim()
  const chars = Array.from(clean)
  return chars.length > INSTRUCTIONS_MAX_CHARS ? `${chars.slice(0, INSTRUCTIONS_MAX_CHARS).join('')}…` : clean
}
