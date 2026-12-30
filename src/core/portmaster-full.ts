/**
 * "Full offline PortMaster". The person downloads Install.Full.PortMaster.sh from the PortMaster releases page
 * themselves. This file reads it (never runs it), takes PortMaster.zip and runtimes.zip out, and plans the swap
 * on the card: the old tools/PortMaster folder and tools/PortMaster.sh are set aside, the new files are written.
 *
 * Two changes go through changes.ts, so History can undo them: first the set-aside, then the new files. If the
 * new files can't all be written, the set-aside is put back at once. Nothing is deleted. Nothing goes online.
 *
 * Card paths are plain strings with "/". The computer's paths stay in this file and the tool's session.
 */
import { lstat, mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as yauzl from 'yauzl'
import { freeBytesOf } from './archives'
import { applyPlan, applyStreamedFiles, bootPartitions, undoChange, type StreamedFile } from './changes'
import { CardGone, checkPortMaster, parseVersion, type PortMasterReport } from './portmaster-check'
import { checkPayload, cleanArchiveName, headBytes, readMakeselfHeader, readTarGz, type PayloadCheck, type Refusal } from './makeself'
import { identifySystem } from './identify'
import { gamesPartitions } from './scan'
import { checkDrive } from './safety'
import type { ApplyOutcome, ChangePlan, Drive, Partition } from './types'

/** The official releases page. The app never downloads from it; the window only shows the address. */
export const RELEASES_PAGE = 'https://github.com/PortsMaster/PortMaster-New/releases'
/** Where the copy goes on the card, and the one the menu runs. */
export const CARD_COPY = 'tools/PortMaster'
export const CARD_LOOSE = 'tools/PortMaster.sh'
export const CARD_AUTOINSTALL = 'tools/PortMaster/autoinstall'
export const CARD_LIBS = 'tools/PortMaster/libs'
/** Free space kept on top of the copy. */
const SPARE_BYTES = 16 * 1024 * 1024
/** Plenty for the install: about 700 MB of files. Bigger zips are refused. */
export const MAX_PM_ZIP_BYTES = 300 * 1024 * 1024
export const MAX_RUNTIMES_BYTES = 1536 * 1024 * 1024
const MAX_ZIP_ENTRIES = 2000
const MAX_SET_ASIDE = 2000
const VERSION_HEAD = 4 * 1024
/** Shown back to the person: sample names per list. */
export const NAMES_SHOWN = 200

export interface ZipItem {
  name: string
  bytes: number
  crc32: number
  kind: 'file' | 'dir'
}

export type ZipListing = { ok: true; items: ZipItem[] } | Refusal

/** Lists a zip's entries. Refuses encryption, links, and names that could escape their folder. Reads only the directory. */
export function listZip(abs: string, maxTotal: number): Promise<ZipListing> {
  return new Promise((resolve) => {
    yauzl.open(abs, { lazyEntries: true, autoClose: true }, (openError, zip) => {
      if (openError || !zip) return resolve({ ok: false, reason: 'The zip inside could not be opened. It may be damaged.' })
      const items: ZipItem[] = []
      let total = 0
      const fail = (reason: string) => {
        zip.close()
        resolve({ ok: false, reason })
      }
      zip.on('error', () => fail('The zip inside could not be read. It may be damaged.'))
      zip.on('entry', (entry: yauzl.Entry) => {
        if (items.length >= MAX_ZIP_ENTRIES) return fail('The zip inside has too many files for this app.')
        if (entry.generalPurposeBitFlag & 0x1) return fail('The zip inside is encrypted, so it was not read.')
        const mode = (entry.externalFileAttributes >>> 16) & 0o170000
        if (mode === 0o120000) return fail('The zip inside holds a link. PortMaster files never do, so it was not read.')
        const isDir = /\/$/.test(entry.fileName)
        const name = cleanArchiveName(entry.fileName)
        if (name === null) return fail('The zip inside has a file name that could escape its folder. It was not read.')
        if (!isDir && mode !== 0 && mode !== 0o100000) return fail('The zip inside holds a special file. It was not read.')
        if (!isDir) {
          total += entry.uncompressedSize
          if (total > maxTotal) return fail('The zip inside is bigger than this app will unpack.')
        }
        items.push({ name, bytes: entry.uncompressedSize, crc32: entry.crc32 >>> 0, kind: isDir ? 'dir' : 'file' })
        zip.readEntry()
      })
      zip.on('end', () => {
        zip.close()
        resolve({ ok: true, items })
      })
      zip.readEntry()
    })
  })
}

/** Opens one entry of a zip as a stream of bytes. The zip file is closed when the stream ends. */
export function openZipEntry(abs: string, name: string): Promise<AsyncIterable<Uint8Array>> {
  return new Promise((resolve, reject) => {
    yauzl.open(abs, { lazyEntries: true, autoClose: true }, (openError, zip) => {
      if (openError || !zip) return reject(openError ?? new Error('zip'))
      zip.on('error', reject)
      zip.on('entry', (entry: yauzl.Entry) => {
        // Compared by the same clean name listZip gives, so a "./" prefix in the zip is the same entry.
        if (cleanArchiveName(entry.fileName) !== name) return zip.readEntry()
        zip.openReadStream(entry, (streamError, stream) => {
          if (streamError || !stream) return reject(streamError ?? new Error('stream'))
          resolve(stream as AsyncIterable<Uint8Array>)
        })
      })
      zip.on('end', () => reject(new Error('entry not found')))
      zip.readEntry()
    })
  })
}

/** Reads the version a PortMaster.zip carries in PortMaster/version. Null when missing or not a short version. */
export async function versionInZip(abs: string): Promise<string | null> {
  const chunks: Buffer[] = []
  let size = 0
  try {
    for await (const chunk of await openZipEntry(abs, 'PortMaster/version')) {
      size += chunk.length
      if (size > VERSION_HEAD) return null
      chunks.push(Buffer.from(chunk))
    }
  } catch {
    return null
  }
  const bytes = Buffer.concat(chunks)
  return parseVersion(bytes, bytes.length)
}

/** One file the swap writes. `source` names which archive it comes from. */
export interface AddItem {
  path: string
  source: 'pm' | 'runtimes'
  entry: string
  bytes: number
  crc32: number
}

export type MapResult = { ok: true; adds: AddItem[] } | Refusal

/**
 * Where each zip entry goes on the card. PortMaster.zip unpacks into tools/ (its PortMaster/ folder), and its
 * PortMaster/PortMaster.sh is also copied up to tools/PortMaster.sh. runtimes.zip unpacks into tools/PortMaster/libs.
 * Pure: reads nothing. Refuses anything that would land outside those folders, inside autoinstall, or twice.
 */
export function mapArchive(pm: ZipItem[], runtimes: ZipItem[]): MapResult {
  const adds: AddItem[] = []
  const seen = new Set<string>()
  const push = (item: AddItem) => {
    const key = item.path.toLowerCase()
    if (seen.has(key)) return false
    seen.add(key)
    adds.push(item)
    return true
  }
  let launcher = false
  for (const item of pm) {
    if (item.kind === 'dir') continue
    if (!item.name.startsWith('PortMaster/') || item.name.startsWith('PortMaster/autoinstall/')) {
      return { ok: false, reason: 'PortMaster.zip holds a file outside PortMaster, or in its autoinstall folder. It was not used.' }
    }
    if (!push({ path: `tools/${item.name}`, source: 'pm', entry: item.name, bytes: item.bytes, crc32: item.crc32 })) {
      return { ok: false, reason: 'PortMaster.zip holds two files with one name. It was not used.' }
    }
    if (item.name === 'PortMaster/PortMaster.sh') {
      launcher = true
      push({ path: CARD_LOOSE, source: 'pm', entry: item.name, bytes: item.bytes, crc32: item.crc32 })
    }
  }
  if (!launcher) return { ok: false, reason: 'PortMaster.zip has no PortMaster/PortMaster.sh. It was not used.' }
  for (const item of runtimes) {
    if (item.kind === 'dir') continue
    if (item.name.includes('/')) return { ok: false, reason: 'runtimes.zip holds a file in a folder. It was not used.' }
    if (!push({ path: `${CARD_LIBS}/${item.name}`, source: 'runtimes', entry: item.name, bytes: item.bytes, crc32: item.crc32 })) {
      return { ok: false, reason: 'runtimes.zip holds two files with one name. It was not used.' }
    }
  }
  if (adds.length > MAX_SET_ASIDE) return { ok: false, reason: 'The archive holds too many files for this app.' }
  return { ok: true, adds }
}

/** What the archive holds, as the window shows it. Computer paths stay in the session. */
export interface ReadArchive {
  checks: PayloadCheck
  fileName: string
  fileBytes: number
  version: string | null
  adds: AddItem[]
  pmZip: string
  runtimesZip: string
  scratch: string
  runtimeCount: number
  runtimeBytes: number
  pmCount: number
  pmBytes: number
}

/**
 * Reads the installer on the computer: header, payload checksums, then the two zips into `scratch`, a folder this
 * function made in the system temp folder. Nothing runs and nothing goes on the card. The caller removes `scratch`.
 */
export async function readInstaller(abs: string, fileName: string, signal?: AbortSignal): Promise<ReadArchive | (Refusal & { scratch?: string })> {
  const scratch = await mkdtemp(join(tmpdir(), 'pm-full-'))
  const fail = (reason: string) => ({ ok: false as const, reason, scratch })
  try {
    const head = await headBytes(abs, 64 * 1024)
    const header = readMakeselfHeader(head)
    if (!header.ok) return fail(header.reason)
    const checks = await checkPayload(abs, header.header, signal)
    if (checks.md5 === 'mismatch' || checks.cksum === 'mismatch') {
      return fail("The file's checksum doesn't match what the file says it should be. It may be damaged or changed, so nothing was read.")
    }
    const wanted = (name: string) => (name === 'PortMaster.zip' || name === 'runtimes.zip' ? name : null)
    const tar = await readTarGz(abs, header.header.payloadOffset, wanted, scratch, signal)
    if (!tar.ok) return fail(tar.reason)
    const pm = tar.written.get('PortMaster.zip')
    const rt = tar.written.get('runtimes.zip')
    if (!pm || !rt) return fail('The installer does not hold both PortMaster.zip and runtimes.zip. It may not be the full offline PortMaster.')
    if (pm.bytes > MAX_PM_ZIP_BYTES || rt.bytes > MAX_RUNTIMES_BYTES) return fail('One of the zips inside is bigger than this app will use.')
    const pmList = await listZip(pm.path, MAX_PM_ZIP_BYTES)
    if (!pmList.ok) return fail(pmList.reason)
    const rtList = await listZip(rt.path, MAX_RUNTIMES_BYTES)
    if (!rtList.ok) return fail(rtList.reason)
    const mapped = mapArchive(pmList.items, rtList.items)
    if (!mapped.ok) return fail(mapped.reason)
    const version = await versionInZip(pm.path)
    const runtimes = rtList.items.filter((i) => i.kind === 'file')
    return {
      checks,
      fileName,
      fileBytes: (await lstat(abs)).size,
      version,
      adds: mapped.adds,
      pmZip: pm.path,
      runtimesZip: rt.path,
      scratch,
      runtimeCount: runtimes.length,
      runtimeBytes: runtimes.reduce((s, r) => s + r.bytes, 0),
      pmCount: pmList.items.filter((i) => i.kind === 'file').length,
      pmBytes: pmList.items.reduce((s, r) => s + (r.kind === 'file' ? r.bytes : 0), 0)
    }
  } catch {
    return fail('The installer could not be read. Nothing was unpacked onto the card.')
  }
}

/** Removes the scratch folder this app made for one installer read. Only that exact folder. */
export async function discardScratch(scratch: string): Promise<void> {
  if (!/pm-full-[A-Za-z0-9]{6}$/.test(scratch)) return
  await rm(scratch, { recursive: true, force: true }).catch(() => {})
}

/** Every file below a card folder, relative, with "/". Links and unreadable entries are refusals. */
async function walkFiles(root: string, rel: string, out: string[], skip: string[]): Promise<Refusal | null> {
  if (out.length > MAX_SET_ASIDE) return { ok: false, reason: 'The old PortMaster has more files than this app will set aside at once.' }
  let names: string[]
  try {
    names = await readdir(`${root}/${rel}`)
  } catch {
    return { ok: false, reason: `${rel} couldn't be read, so nothing was changed.` }
  }
  for (const name of names) {
    const child = `${rel}/${name}`
    if (skip.includes(child.toLowerCase())) continue
    const info = await lstat(`${root}/${child}`).catch(() => null)
    if (info === null) return { ok: false, reason: `${child} couldn't be read, so nothing was changed.` }
    if (info.isSymbolicLink()) return { ok: false, reason: `${child} is a link. Links are never followed, so nothing was changed.` }
    if (info.isDirectory()) {
      const refused = await walkFiles(root, child, out, skip)
      if (refused) return refused
    } else if (info.isFile()) out.push(child)
    else return { ok: false, reason: `${child} is not a plain file or folder, so nothing was changed.` }
  }
  return null
}

export interface FullPlanRow {
  path: string
  bytes: number
}

export interface FullPlan {
  blocked: string | null
  /** The version on the card now: from tools/PortMaster/version. Null when unknown. */
  cardVersion: string | null
  /** True when the menu's copy is tools/PortMaster and the card is ArkOS-family. */
  menuOk: boolean
  menuNote: string
  setAside: FullPlanRow[]
  /** Every card path to set aside, in full. The window gets `setAside` only. */
  setAsidePaths: string[]
  setAsideBytes: number
  adds: FullPlanRow[]
  addBytes: number
  /** Old files set aside that the new zips don't have (names not in PortMaster.zip or runtimes.zip). Names shown, at most NAMES_SHOWN. */
  notInNew: string[]
  notInNewCount: number
  /** Autoinstall zips and other files kept where they are. Their names, at most NAMES_SHOWN. */
  kept: string[]
  keptCount: number
  freeBytes: number | null
  neededBytes: number
  signature: string
  partition: Partition | null
  report: PortMasterReport | null
}

/** Plans the swap on the card. Reads only. */
export async function planFullUpgrade(drive: Drive, archive: ReadArchive): Promise<FullPlan> {
  const empty = (blocked: string, partition: Partition | null = null, extra: Partial<FullPlan> = {}): FullPlan => ({
    blocked,
    cardVersion: null,
    menuOk: false,
    menuNote: '',
    setAside: [],
    setAsidePaths: [],
    setAsideBytes: 0,
    adds: [],
    addBytes: 0,
    notInNew: [],
    notInNewCount: 0,
    kept: [],
    keptCount: 0,
    freeBytes: null,
    neededBytes: 0,
    signature: '',
    partition,
    report: null,
    ...extra
  })
  if (!checkDrive(drive).ok) return empty('This card can not be used for this.')
  const partitions = gamesPartitions(drive)
  if (partitions.length !== 1) return empty('Needs exactly one games partition on this card. Nothing was changed.')
  const partition = partitions[0]!
  const root = partition.mountPath!

  const boot = bootPartitions(drive)[0]
  const bootIni = boot ? (await lstat(`${boot.mountPath}/boot.ini`).catch(() => null))?.isFile() === true : false
  const family = identifySystem(drive.partitions, bootIni).family
  let check: Awaited<ReturnType<typeof checkPortMaster>>
  try {
    check = await checkPortMaster(drive)
  } catch (error) {
    if (error instanceof CardGone) return empty('The games partition is no longer there. Nothing was changed.', partition)
    throw error
  }
  const report = check.status === 'checked' ? check.report : null
  const games = report?.partitions[0] ?? null
  const menuCopy = games?.menuCopy ?? null
  const copy = games?.copies.find((c) => c.path === 'tools/PortMaster') ?? null
  const cardVersion = copy?.version ?? null
  const menuOk = menuCopy === 'tools/PortMaster' && family === 'arkos-family'
  const menuNote = menuOk
    ? 'The menu runs the tools copy on an ArkOS-family card.'
    : menuCopy !== 'tools/PortMaster'
      ? `The menu does not run tools/PortMaster (it runs ${menuCopy ?? 'no copy we can name'}). Nothing was changed.`
      : 'This card does not look like ArkOS, so the full install is not offered. Nothing was changed.'
  if (!menuOk) return empty(menuNote, partition, { cardVersion, menuNote, report })

  // Set aside: everything in tools/PortMaster except autoinstall, and tools/PortMaster.sh.
  const setAsidePaths: string[] = []
  const walked = await walkFiles(root, CARD_COPY, setAsidePaths, [CARD_AUTOINSTALL.toLowerCase()])
  if (walked) return empty(walked.reason, partition, { menuNote, cardVersion, report })
  const loose = await lstat(`${root}/${CARD_LOOSE}`).catch(() => null)
  if (loose !== null) {
    if (!loose.isFile() || loose.isSymbolicLink()) return empty('tools/PortMaster.sh is not a plain file, so nothing was changed.', partition, { menuNote, cardVersion, report })
    setAsidePaths.push(CARD_LOOSE)
  }
  const setAsideSet = new Set(setAsidePaths.map((p) => p.toLowerCase()))
  const kept: string[] = []
  const autoinstall = await readdir(`${root}/${CARD_AUTOINSTALL}`).catch(() => [] as string[])
  for (const name of autoinstall) kept.push(`${CARD_AUTOINSTALL}/${name}`)

  // New files: none may already be on the card, unless it is being set aside first.
  for (const add of archive.adds) {
    const info = await lstat(`${root}/${add.path}`).catch(() => null)
    if (info !== null && !setAsideSet.has(add.path.toLowerCase())) {
      return empty(`${add.path} is already on the card and is not part of the old PortMaster, so nothing was changed.`, partition, { menuNote, cardVersion, report })
    }
  }

  const addSet = new Set(archive.adds.map((a) => a.path.toLowerCase()))
  const notInNew = setAsidePaths.filter((p) => !addSet.has(p.toLowerCase()))

  const free = await freeBytesOf(root)
  const addBytes = archive.adds.reduce((s, a) => s + a.bytes, 0)
  const setAsideRows: FullPlanRow[] = []
  let setAsideBytes = 0
  for (const p of setAsidePaths) {
    const info = await lstat(`${root}/${p}`)
    setAsideRows.push({ path: p, bytes: info.size })
    setAsideBytes += info.size
  }
  let blocked: string | null = null
  if (free === null) blocked = "The free space on the card couldn't be measured. Nothing was changed."
  else if (free < addBytes + SPARE_BYTES) {
    blocked = `The card needs about ${mb(addBytes + SPARE_BYTES)} free for the new files, but has ${mb(free)}. Nothing was changed.`
  }
  const signature = JSON.stringify({
    setAside: setAsideRows.map((r) => [r.path, r.bytes]),
    adds: archive.adds.map((a) => [a.path, a.bytes, a.crc32]),
    kept: kept.length
  })
  return {
    blocked,
    cardVersion,
    menuOk,
    menuNote,
    setAside: setAsideRows.slice(0, NAMES_SHOWN),
    setAsidePaths,
    setAsideBytes,
    adds: archive.adds.slice(0, NAMES_SHOWN).map((a) => ({ path: a.path, bytes: a.bytes })),
    addBytes,
    notInNew: notInNew.slice(0, NAMES_SHOWN),
    notInNewCount: notInNew.length,
    kept: kept.slice(0, NAMES_SHOWN),
    keptCount: kept.length,
    freeBytes: free,
    neededBytes: addBytes,
    signature,
    partition,
    report
  }
}

function mb(bytes: number): string {
  return `${Math.round(bytes / (1024 * 1024))} MB`
}

/** Sources for the new files: each opened on the computer, never from the card. */
export function streamsFor(archive: ReadArchive, adds: AddItem[]): StreamedFile[] {
  return adds.map((a) => ({
    path: a.path,
    bytes: a.bytes,
    crc32: a.crc32,
    open: () => openZipEntry(a.source === 'pm' ? archive.pmZip : archive.runtimesZip, a.entry)
  }))
}

export interface FullApplyResult {
  status: 'done' | 'failed' | 'cancelled' | 'interrupted'
  reason: string
  setAsideId: string | null
  addId: string | null
  undone: boolean
}

/**
 * Applies the swap as two changes. If the new files can't all be written (a damaged runtime, a full card, a
 * cancel), the set-aside is put back at once, so the card is as it was. Caller holds the app's busy flag.
 */
export async function applyFullUpgrade(
  drive: Drive,
  setAsideSteps: ChangePlan | null,
  archive: ReadArchive,
  onProgress: (done: number, total: number) => void,
  signal: AbortSignal
): Promise<FullApplyResult> {
  let setAsideId: string | null = null
  if (setAsideSteps && setAsideSteps.steps.length > 0) {
    const outcome: ApplyOutcome = await applyPlan(drive, setAsideSteps, (p) => onProgress(p.done, p.total))
    if (outcome.status !== 'done') {
      return { status: 'failed', reason: 'The old PortMaster could not be set aside. Nothing was added.', setAsideId: null, addId: null, undone: false }
    }
    setAsideId = outcome.changeId
  }
  const putBack = async (reason: string, status: FullApplyResult['status']): Promise<FullApplyResult> => {
    if (setAsideId === null) return { status, reason, setAsideId, addId: null, undone: true }
    const undo = await undoChange(drive, setAsideId)
    return { status, reason, setAsideId, addId: null, undone: undo.status === 'done' }
  }
  if (signal.aborted) return putBack('Stopped before anything was written. The old PortMaster is back in place.', 'cancelled')

  const title = 'Installed full offline PortMaster'
  const outcome = await applyStreamedFiles(drive, streamsFor(archive, archive.adds), title, (p) => onProgress(p.done, p.total), signal)
  if (outcome.status !== 'done') {
    const cancelled = signal.aborted
    return putBack(
      cancelled
        ? 'Stopped. The new files were removed and the old PortMaster is back in place.'
        : 'A new file did not match its checksum or could not be written. The new files were removed and the old PortMaster is back in place.',
      cancelled ? 'cancelled' : 'failed'
    )
  }
  return { status: 'done', reason: 'Done.', setAsideId, addId: outcome.changeId, undone: false }
}

/** Whether a file on the card is at its place with its size. Used after the change. */
export async function fileAt(root: string, rel: string, bytes: number): Promise<boolean> {
  const info = await lstat(`${root}/${rel}`).catch(() => null)
  return info !== null && info.isFile() && info.size === bytes
}

