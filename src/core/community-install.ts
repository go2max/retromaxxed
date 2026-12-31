/**
 * Installing, updating and removing community tools (issue #162, part 2). No Electron and no network here, so the rules
 * can be tested. The main process does the download (src/main/tools/community-tools.ts) and passes the bytes in.
 *
 * Plain rules:
 * - A download is used only when its size and SHA-256 match the list entry exactly. Otherwise nothing is copied.
 * - One file per tool goes into the tools folder of the games partition, through changes.ts, so History can undo it.
 * - The app remembers what it added in a small file on this computer (per card). Removal and update touch only that
 *   file, and only while the card still holds the same bytes the app wrote. Anything else is left alone and named.
 * - A card that can't be read gives "couldn't read", never "not installed".
 */
import { createHash } from 'node:crypto'
import { lstat, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { inflateRawSync } from 'node:zlib'
import { isNewer, parseVersion } from './app-update'
import { applyCommunityToolFile, applyPlan, planFiles } from './changes'
import { isSafeToolFileName, MAX_TOOL_BYTES, type CommunityTool, type SystemName } from './community-tools'
import { gamesPartitions } from './scan'
import { checkDrive } from './safety'
import type { ApplyOutcome, Drive } from './types'

/** The file in the computer's folder for this card that remembers what the app added. */
export const STATE_NAME = 'community-tools.json'
/** Where the tool files go on the card. Card paths use "/" only. */
export const TOOLS_FOLDER = 'tools'

export interface Installed {
  id: string
  version: string
  file: string
  sha256: string
  bytes: number
}

export interface InstallState {
  format: 1
  installed: Installed[]
}

export type StateRead = { ok: true; state: InstallState } | { ok: false; reason: string }

export const EMPTY_STATE: InstallState = { format: 1, installed: [] }

const HEX64 = /^[0-9a-f]{64}$/
const ID = /^[a-z0-9][a-z0-9-]{1,40}$/
const VERSION = /^\d{1,3}\.\d{1,3}\.\d{1,3}$/

/** Checks the saved record. Anything damaged is refused as a whole: the app won't guess what it added. */
export function readInstallState(raw: unknown): StateRead {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { ok: false, reason: 'the record is not in the right form' }
  const data = raw as Record<string, unknown>
  if (data['format'] !== 1 || !Array.isArray(data['installed'])) return { ok: false, reason: 'the record is not in the right form' }
  const out: Installed[] = []
  const ids = new Set<string>()
  for (const item of data['installed']) {
    if (typeof item !== 'object' || item === null) return { ok: false, reason: 'the record has a damaged entry' }
    const e = item as Record<string, unknown>
    if (typeof e['id'] !== 'string' || !ID.test(e['id']) || ids.has(e['id'])) return { ok: false, reason: 'the record has a damaged entry' }
    if (typeof e['version'] !== 'string' || !VERSION.test(e['version'])) return { ok: false, reason: 'the record has a damaged entry' }
    if (typeof e['file'] !== 'string' || !isSafeToolFileName(e['file'])) return { ok: false, reason: 'the record has a damaged entry' }
    if (typeof e['sha256'] !== 'string' || !HEX64.test(e['sha256'])) return { ok: false, reason: 'the record has a damaged entry' }
    if (typeof e['bytes'] !== 'number' || !Number.isSafeInteger(e['bytes']) || e['bytes'] < 0) return { ok: false, reason: 'the record has a damaged entry' }
    ids.add(e['id'])
    out.push({ id: e['id'], version: e['version'], file: e['file'], sha256: e['sha256'], bytes: e['bytes'] })
  }
  return { ok: true, state: { format: 1, installed: out } }
}

/** Reads the record from this computer's folder for the card. A missing file is an empty record; a damaged one is not. */
export async function loadInstallState(vault: string): Promise<StateRead> {
  let text: string
  try {
    text = await readFile(join2(vault, STATE_NAME), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { ok: true, state: EMPTY_STATE }
    return { ok: false, reason: "the record can't be read" }
  }
  try {
    return readInstallState(JSON.parse(text))
  } catch {
    return { ok: false, reason: 'the record is not in the right form' }
  }
}

/** Writes the record through a temporary file, so a stop in the middle leaves the old one. */
export async function saveInstallState(vault: string, state: InstallState): Promise<void> {
  await mkdir(vault, { recursive: true })
  const path = join2(vault, STATE_NAME)
  const temp = `${path}.tmp`
  await writeFile(temp, JSON.stringify(state, null, 2) + '\n')
  await rename(temp, path)
}

// Computer paths only: a simple join for the folder on this computer.
function join2(folder: string, name: string): string {
  return `${folder.replace(/[\\/]+$/, '')}/${name}`
}

export function sha256Of(data: Uint8Array): string {
  return createHash('sha256').update(data).digest('hex')
}

/** The games partition's mount folder, or a plain reason why the card can't be used for tools. */
export function toolsRoot(drive: Drive): { root: string } | { refused: string } {
  if (!checkDrive(drive).ok) return { refused: 'This card can not be used for this.' }
  const games = gamesPartitions(drive)
  if (games.length !== 1 || !games[0]!.mountPath) return { refused: 'This card needs exactly one games partition. Nothing was changed.' }
  return { root: games[0]!.mountPath! }
}

export type CardState = 'not-installed' | 'installed' | 'missing' | 'changed' | 'other-file' | 'unreadable'

export interface ToolRow {
  id: string
  state: CardState
  /** Version the app installed, or null. */
  installedVersion: string | null
  /** True when the list has a newer version than the one installed. */
  newerListed: boolean
  /** One plain sentence for the person. */
  why: string
}

/** The file's checksum on the card, or 'absent'. Reads at most one tool's worth of bytes. Null when it can't be read. */
async function cardSha(root: string, file: string): Promise<string | 'absent' | null> {
  const path = `${root}/${TOOLS_FOLDER}/${file}`
  const info = await lstat(path).catch((error: NodeJS.ErrnoException) => (error.code === 'ENOENT' ? null : undefined))
  if (info === null) return 'absent'
  if (info === undefined || !info.isFile() || info.isSymbolicLink() || info.size > MAX_TOOL_BYTES) return null
  try {
    return sha256Of(await readFile(path))
  } catch {
    return null
  }
}

/** Looks at each tool on the card and in the record. Writes nothing. */
export async function rowsFor(drive: Drive, vault: string, tools: readonly CommunityTool[]): Promise<{ rows: ToolRow[]; blocked: string | null; state: StateRead }> {
  const where = toolsRoot(drive)
  const state = await loadInstallState(vault)
  if ('refused' in where) return { rows: [], blocked: where.refused, state }
  const rows: ToolRow[] = []
  for (const tool of tools) {
    const known = state.ok ? state.state.installed.find((i) => i.id === tool.id) ?? null : null
    const newest = parseVersion(tool.version)
    const have = known ? parseVersion(known.version) : null
    const newerListed = !!known && !!newest && !!have && isNewer(newest, have)
    if (!state.ok) {
      rows.push({ id: tool.id, state: 'unreadable', installedVersion: null, newerListed: false, why: `The app's record for this card ${state.reason}. Nothing can be changed until it is fixed.` })
      continue
    }
    const sha = await cardSha(where.root, tool.files[0]!)
    if (sha === null) {
      rows.push({ id: tool.id, state: 'unreadable', installedVersion: known?.version ?? null, newerListed, why: "The tool's file on the card can't be read." })
      continue
    }
    if (!known) {
      rows.push(
        sha === 'absent'
          ? { id: tool.id, state: 'not-installed', installedVersion: null, newerListed: false, why: 'Not on this card.' }
          : { id: tool.id, state: 'other-file', installedVersion: null, newerListed: false, why: 'A file with this name is already on the card. This app did not add it, so it is left alone.' }
      )
      continue
    }
    if (sha === 'absent') {
      rows.push({ id: tool.id, state: 'missing', installedVersion: known.version, newerListed, why: 'The app added it, but it is no longer on the card (perhaps Undo was used).' })
    } else if (sha !== known.sha256) {
      rows.push({ id: tool.id, state: 'changed', installedVersion: known.version, newerListed, why: 'The file on the card has changed since the app added it. It is left alone.' })
    } else {
      rows.push({
        id: tool.id,
        state: 'installed',
        installedVersion: known.version,
        newerListed,
        why: newerListed ? `Installed, version ${known.version}. A newer version is listed.` : `Installed, version ${known.version}.`
      })
    }
  }
  return { rows, blocked: null, state }
}

/**
 * Whether the card's system is one the entry is marked for. The app can't read ArkOS or dArkOS from a card yet, so the
 * answer is usually "can't tell", and that is said plainly. Returns the warning line, or null when the entry is marked
 * for the system the card is known to run.
 */
export function systemNote(tool: CommunityTool, detected: SystemName | null): string | null {
  if (detected === null) {
    return `This app can't tell which system this card runs. The tool is marked for ${tool.systems.join(' and ')} only. Check that before you copy it.`
  }
  if (!tool.systems.includes(detected)) {
    return `This card does not look like ${tool.systems.join(' or ')}. The tool is not marked for it, so it may not work there.`
  }
  return null
}

/** Checks the downloaded bytes against the list entry: exact size and SHA-256. Returns a plain reason, or null when they match. */
export function checkDownload(tool: CommunityTool, data: Uint8Array): string | null {
  if (data.byteLength !== tool.bytes) {
    return `The download is ${data.byteLength} bytes, but the list says ${tool.bytes}. It may be changed or not the listed version. Nothing was copied.`
  }
  if (sha256Of(data) !== tool.sha256) {
    return "The download's checksum doesn't match the list. It may be changed or not the listed version. Nothing was copied."
  }
  return null
}

/** Installs one tool file. Refuses a name that is already on the card unless the record says the app wrote it. */
export async function installToolFile(
  drive: Drive,
  tool: CommunityTool,
  data: Buffer,
  expectBefore: string | null,
  reason: string,
  onProgress?: (done: number, total: number) => void,
  signal?: AbortSignal
): Promise<ApplyOutcome> {
  const file = tool.files[0]!
  return applyCommunityToolFile(drive, { name: file, sha256: sha256Of(data), data, expectBefore }, tool.files, reason, (p) => onProgress?.(p.done, p.total), signal)
}

/** Removes the tool file the app added, through planFiles, so Undo puts it back. Nothing is deleted. */
export async function removeToolFile(drive: Drive, tool: CommunityTool): Promise<{ status: 'done' } | { status: 'failed' }> {
  const games = gamesPartitions(drive)
  if (games.length !== 1 || !checkDrive(drive).ok) return { status: 'failed' }
  const single: Drive = { ...drive, partitions: [games[0]!] }
  const file = tool.files[0]!
  if (!isSafeToolFileName(file)) return { status: 'failed' }
  const plan = await planFiles(single, [`${TOOLS_FOLDER}/${file}`], `Removed community tool ${tool.name}`)
  if (plan.steps.length === 0) return { status: 'failed' }
  const outcome = await applyPlan(single, plan)
  return outcome.status === 'done' ? { status: 'done' } : { status: 'failed' }
}

/** Puts a record entry for an installed tool in place of any older one for the same tool. */
export function withInstalled(state: InstallState, entry: Installed | null, id: string): InstallState {
  const rest = state.installed.filter((i) => i.id !== id)
  return { format: 1, installed: entry ? [...rest, entry] : rest }
}

/** Builds the record entry for a file the app has just written. */
export function installedEntry(tool: CommunityTool, data: Uint8Array): Installed {
  return { id: tool.id, version: tool.version, file: tool.files[0]!, sha256: sha256Of(data), bytes: data.byteLength }
}

// ---- Reading a downloaded zip, so its scripts can be read before copying. Text only; nothing is run. ----

export interface ZipEntryView {
  name: string
  bytes: number
  /** The text, when the entry is text and small enough to show. Null otherwise. */
  text: string | null
}

export const MAX_TEXT_BYTES = 256 * 1024
const MAX_ZIP_OUT = 16 * 1024 * 1024

/**
 * Lists a zip's entries from its central directory and reads the text ones. Stored and deflated entries only. Any
 * damage is an error, never a partial list shown as complete.
 */
export function readZipEntries(zip: Uint8Array): { ok: true; entries: ZipEntryView[] } | { ok: false; reason: string } {
  const buf = Buffer.from(zip.buffer, zip.byteOffset, zip.byteLength)
  let eocd = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i
      break
    }
  }
  if (eocd < 0) return { ok: false, reason: 'the file is not a zip' }
  const count = buf.readUInt16LE(eocd + 10)
  let at = buf.readUInt32LE(eocd + 16)
  const entries: ZipEntryView[] = []
  let total = 0
  for (let n = 0; n < count; n++) {
    if (at + 46 > buf.length || buf.readUInt32LE(at) !== 0x02014b50) return { ok: false, reason: 'the zip list is damaged' }
    const method = buf.readUInt16LE(at + 10)
    const packedSize = buf.readUInt32LE(at + 20)
    const size = buf.readUInt32LE(at + 24)
    const nameLen = buf.readUInt16LE(at + 28)
    const extraLen = buf.readUInt16LE(at + 30)
    const commentLen = buf.readUInt16LE(at + 32)
    const local = buf.readUInt32LE(at + 42)
    const name = buf.toString('utf8', at + 46, at + 46 + nameLen)
    at += 46 + nameLen + extraLen + commentLen
    if (name.endsWith('/')) continue
    if (name.includes('..') || name.startsWith('/') || /^[A-Za-z]:/.test(name)) return { ok: false, reason: `an entry has an unsafe name: ${name.slice(0, 80)}` }
    if (local + 30 > buf.length || buf.readUInt32LE(local) !== 0x04034b50) return { ok: false, reason: 'the zip list is damaged' }
    const lNameLen = buf.readUInt16LE(local + 26)
    const lExtraLen = buf.readUInt16LE(local + 28)
    const start = local + 30 + lNameLen + lExtraLen
    if (start + packedSize > buf.length) return { ok: false, reason: 'the zip list is damaged' }
    const packed = buf.subarray(start, start + packedSize)
    total += size
    if (total > MAX_ZIP_OUT || size > MAX_ZIP_OUT) return { ok: false, reason: 'the zip is too large to read here' }
    let data: Buffer
    try {
      data = method === 0 ? Buffer.from(packed) : method === 8 ? inflateRawSync(packed, { maxOutputLength: MAX_ZIP_OUT }) : Buffer.alloc(0)
    } catch {
      return { ok: false, reason: `an entry (${name.slice(0, 80)}) can't be read` }
    }
    if (method !== 0 && method !== 8) return { ok: false, reason: `an entry (${name.slice(0, 80)}) uses a method this app can't read` }
    const isText = data.length <= MAX_TEXT_BYTES && !data.includes(0) && isUtf8(data)
    entries.push({ name, bytes: data.length, text: isText ? data.toString('utf8') : null })
  }
  return { ok: true, entries }
}

function isUtf8(data: Buffer): boolean {
  return Buffer.from(data.toString('utf8'), 'utf8').equals(data)
}
