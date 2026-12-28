/**
 * "Check PortMaster". Reads the games partition and says what it can see about PortMaster: which copies are
 * there, which one the menu most likely runs, whether that launcher seems to need a network connection, and where
 * port zips and Mac leftover files sit that autoinstall may never read. Only reads. Nothing is written, run,
 * unpacked or moved, and nothing goes online.
 *
 * The rules come from issue #210 and are not confirmed on a handheld. Every answer says how sure it is. Paths in
 * the report are card paths (relative to the games partition, with "/"), never computer paths.
 */
import { createHash } from 'node:crypto'
import { constants, type Dirent, type Stats } from 'node:fs'
import { lstat, open, readdir, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import { checkDrive } from './safety'
import { gamesPartitions } from './scan'
import type { Drive } from './types'

/** The launcher is read as text up to this size. Anything bigger is only partly seen. */
export const SCRIPT_MAX_BYTES = 256 * 1024
/** A version file bigger than this is not a short version string. */
export const VERSION_MAX_BYTES = 4 * 1024
/** Names listed per autoinstall folder. The count is always the full count. */
export const NAMES_SHOWN = 200

/** A short version such as "6.51", "8.7.1" or "v2024.1". Anything else is "version unknown". */
const VERSION_SHAPE = /^v?\d{1,4}(?:\.\d{1,4}){1,3}[A-Za-z0-9._-]{0,12}$/
const VERSION_MAX_CHARS = 24
/** A line that calls ip route. Only a line that also says "default" is taken as a default-route check. */
const ROUTE_CALL = /\bip\s+(?:-[46]\s+)?route\b/
const DEFAULT_WORD = /\bdefault\b/
const AUTOINSTALL_WORD = /autoinstall/i

export type CheckResult = { status: 'refused'; reason: string } | { status: 'checked'; report: PortMasterReport }

/** "needs-wifi": a default-route check was found in the text. "couldnt-tell": not clear either way. */
export type NetworkAnswer = 'needs-wifi' | 'no-check-found' | 'couldnt-tell'
/** "yes": the launcher mentions autoinstall. "no": it doesn't. "couldnt-tell": it wasn't read in full. */
export type AutoinstallStep = 'yes' | 'no' | 'couldnt-tell'

export interface LauncherReport {
  /** Card path of the launcher file, or where it would be if missing. */
  file: string
  /** "in-copy": inside the PortMaster folder. "loose": tools/PortMaster.sh, next to that folder. */
  kind: 'in-copy' | 'loose'
  present: boolean
  network: NetworkAnswer
  /** A plain sentence saying how the answer was reached, or why it couldn't be. */
  networkNote: string
  autoinstall: AutoinstallStep
}

export interface CopyReport {
  /** Card path with the real folder name, such as "ports/PortMaster". */
  path: string
  /** From its version file. Null means "version unknown". */
  version: string | null
  launcher: LauncherReport
}

export interface AutoinstallFolder {
  /** Card path with real folder names, such as "ports/PortMaster/autoinstall". */
  path: string
  /** False when the folder or a file in it couldn't be read. Its counts are then not complete. */
  readable: boolean
  /** Whether the launcher the menu most likely runs reads this folder. */
  read: AutoinstallStep
  zipCount: number
  /** At most NAMES_SHOWN names, sorted. Names are untrusted text. */
  zips: string[]
  macFiles: number
  /** The folder the zips would need to be in for the menu to install them. Null when not needed or not known. */
  neededIn: string | null
}

export interface PartitionReport {
  /** "Games partition", or "Games partition 1" and so on when the card has more than one. */
  name: string
  state: 'none' | 'fine' | 'look'
  copies: CopyReport[]
  /** Card path of the copy the menu most likely runs. Null when unknown or none. */
  menuCopy: string | null
  menuReason: string
  /** tools/PortMaster.sh when present. */
  looseLauncher: LauncherReport | null
  autoinstall: AutoinstallFolder[]
  /** Plain sentences, the things to look at. */
  findings: string[]
  summary: string
  next: string | null
}

export interface PortMasterReport {
  partitions: PartitionReport[]
  notes: string[]
}

interface Walk {
  signal?: AbortSignal
  /** Card paths that couldn't be read. "" is the games partition itself. */
  unreadable: string[]
  /** Card paths that are links, which are never followed. */
  links: string[]
}

interface Found {
  name: string
  abs: string
  rel: string
}

interface Copy {
  place: 'tools' | 'ports'
  found: Found
  autoinstall: Found[]
  version: string | null
  launcher: LauncherReport
  digest: string | null
}

/** Looks at the card and describes PortMaster on it. Only reads. */
export async function checkPortMaster(drive: Drive, options: { signal?: AbortSignal } = {}): Promise<CheckResult> {
  const safety = checkDrive(drive)
  if (!safety.ok) return { status: 'refused', reason: safety.reason }
  const partitions = gamesPartitions(drive)
  if (partitions.length === 0) {
    return { status: 'checked', report: { partitions: [], notes: ['No games partition is mounted, so nothing was checked.'] } }
  }
  const multiple = partitions.length > 1
  const notes = multiple
    ? [
        `This card has ${partitions.length} games partitions. Each is checked on its own. This check can't say which one the menu uses.`
      ]
    : []
  const reports: PartitionReport[] = []
  for (const [index, partition] of partitions.entries()) {
    const name = multiple ? `Games partition ${index + 1}` : 'Games partition'
    reports.push(await inspectPartition(partition.mountPath!, name, multiple, options.signal))
  }
  return { status: 'checked', report: { partitions: reports, notes } }
}

/**
 * Reads the launcher text the way the rules in issue #210 describe. Comment lines are ignored. Text with a NUL byte
 * is not treated as a script. Exported for tests.
 */
export function analyseLauncher(
  bytes: Buffer,
  truncated: boolean
): { network: NetworkAnswer; networkNote: string; autoinstall: AutoinstallStep } {
  if (bytes.includes(0)) {
    return { network: 'couldnt-tell', networkNote: "It isn't a text file, so it couldn't be checked.", autoinstall: 'couldnt-tell' }
  }
  const lines = bytes.toString('utf8').split(/\r?\n/).map(liveText)
  let routeLine = -1
  let unclearLine = -1
  let mentionsAutoinstall = false
  lines.forEach((line, index) => {
    if (ROUTE_CALL.test(line)) {
      if (DEFAULT_WORD.test(line)) {
        if (routeLine < 0) routeLine = index
      } else if (unclearLine < 0) unclearLine = index
    }
    if (AUTOINSTALL_WORD.test(line)) mentionsAutoinstall = true
  })
  const autoinstall: AutoinstallStep = mentionsAutoinstall ? 'yes' : truncated ? 'couldnt-tell' : 'no'
  if (routeLine >= 0) {
    return { network: 'needs-wifi', networkNote: `Line ${routeLine + 1} checks for a default network route.`, autoinstall }
  }
  if (truncated) {
    return {
      network: 'couldnt-tell',
      networkNote: 'The file is too big to read in full, so every check in it could not be seen.',
      autoinstall
    }
  }
  if (unclearLine >= 0) {
    return {
      network: 'couldnt-tell',
      networkNote: `Line ${unclearLine + 1} uses ip route, but it isn't clearly a default-route check.`,
      autoinstall
    }
  }
  return {
    network: 'no-check-found',
    networkNote: 'No default-route check was found in the text. The text was searched, not run.',
    autoinstall
  }
}

/** The line without its comment. A line that starts with # is empty. */
function liveText(line: string): string {
  if (line.trimStart().startsWith('#')) return ''
  return line.replace(/(^|\s)#.*$/, '')
}

/** Reads the version text. Only a short plausible version counts. */
export function parseVersion(bytes: Buffer, size: number): string | null {
  if (size > VERSION_MAX_BYTES || bytes.includes(0)) return null
  const text = bytes.toString('utf8').trim()
  if (text.length > VERSION_MAX_CHARS || !VERSION_SHAPE.test(text)) return null
  return text
}

async function inspectPartition(root: string, name: string, multiple: boolean, signal?: AbortSignal): Promise<PartitionReport> {
  const walk: Walk = { signal, unreadable: [], links: [] }
  const rootEntries = await entriesOf(root, '', walk)
  const toolsDirs = findNamed(rootEntries, root, '', 'tools', 'dir', walk)
  const portsDirs = findNamed(rootEntries, root, '', 'ports', 'dir', walk)

  const copies: Copy[] = []
  const looseFound: Found[] = []
  for (const tools of toolsDirs) {
    const entries = await entriesOf(tools.abs, tools.rel, walk)
    for (const pm of findNamed(entries, tools.abs, tools.rel, 'portmaster', 'dir', walk)) {
      copies.push(await loadCopy('tools', pm, walk))
    }
    looseFound.push(...findNamed(entries, tools.abs, tools.rel, 'portmaster.sh', 'file', walk))
  }
  const portsAutoinstall: Found[] = []
  for (const ports of portsDirs) {
    const entries = await entriesOf(ports.abs, ports.rel, walk)
    for (const pm of findNamed(entries, ports.abs, ports.rel, 'portmaster', 'dir', walk)) {
      copies.push(await loadCopy('ports', pm, walk))
    }
    portsAutoinstall.push(...findNamed(entries, ports.abs, ports.rel, 'autoinstall', 'dir', walk))
  }

  const looseResult = looseFound[0] ? await readLauncher(looseFound[0], 'loose', null, walk) : null
  const looseLauncherReport = looseResult?.report ?? null
  const problems = [
    ...walk.unreadable.map((p) => `${p === '' ? 'The games partition' : p} couldn't be read.`),
    ...walk.links.map((p) => `${p} is a link, so it wasn't checked.`)
  ]

  if (copies.length === 0) {
    const findings = [...problems]
    if (looseLauncherReport) {
      findings.unshift(`${looseLauncherReport.file} is here, but there is no PortMaster folder next to it.`)
    }
    const state: PartitionReport['state'] = findings.length > 0 ? 'look' : 'none'
    return {
      name,
      state,
      copies: [],
      menuCopy: null,
      menuReason: 'No PortMaster copy was found.',
      looseLauncher: looseLauncherReport,
      autoinstall: [],
      findings,
      summary:
        state === 'none'
          ? 'No PortMaster was found in the tools or ports folder on this games partition.'
          : "Part of this games partition couldn't be read, so this check can't say whether PortMaster is here.",
      next: state === 'look' ? NEXT_STEP : null
    }
  }

  // Which copy the menu most likely runs (issue #210): tools/PortMaster when that folder exists, else ports/PortMaster.
  const toolsCopy = copies.find((c) => c.place === 'tools')
  const portsCopy = copies.find((c) => c.place === 'ports')
  let menu: Copy | null = null
  let menuReason: string
  if (multiple) {
    menuReason = "This card has more than one games partition, so it can't say which one the menu uses."
  } else if (toolsCopy) {
    menu = toolsCopy
    menuReason =
      'Most likely this one. Launchers use /opt/system/Tools/PortMaster when that folder exists, and on ArkOS that is the tools folder on the games partition. The Linux partition is not read, so this is a best guess.'
  } else if (portsCopy) {
    menu = portsCopy
    menuReason =
      'Most likely this one. Launchers fall back to ports/PortMaster when there is no copy in the tools folder. The Linux partition is not read, so this is a best guess.'
  } else {
    menuReason = 'No PortMaster copy was found.'
  }

  // Every autoinstall folder, with whether the menu's launcher reads it. Null owner = ports/autoinstall.
  const folders: AutoinstallFolder[] = []
  const owned: { found: Found; owner: Copy | null }[] = [
    ...copies.flatMap((copy) => copy.autoinstall.map((found) => ({ found, owner: copy }))),
    ...portsAutoinstall.map((found) => ({ found, owner: null }))
  ]
  for (const { found, owner } of owned) {
    const read = readStepFor(owner, menu, multiple)
    const neededIn = neededFor(menu, read, owner !== null && owner === menu)
    folders.push(await describeFolder(found, read, neededIn, walk))
  }
  folders.sort((a, b) => byCodeUnit(a.path, b.path))

  const findings: string[] = []
  if (looseResult && looseLauncherReport && menu?.digest && looseResult.digest && looseResult.digest !== menu.digest) {
    findings.push(
      `${looseLauncherReport.file} is not the same file as ${menu.launcher.file}. The menu may open either one, and the card alone does not show which.`
    )
  }
  findings.push(...findingsFor(copies, menu, folders, multiple))
  findings.push(...problems)
  const state: PartitionReport['state'] = findings.length > 0 ? 'look' : 'fine'

  return {
    name,
    state,
    copies: copies.map(copyReport),
    menuCopy: menu ? menu.found.rel : null,
    menuReason,
    looseLauncher: looseLauncherReport,
    autoinstall: folders,
    findings,
    summary:
      state === 'fine'
        ? 'One copy was found, and nothing wrong was found in what this check can read. That does not show that PortMaster works.'
        : 'Some things need a look. Each is listed below.',
    next: state === 'look' ? NEXT_STEP : null
  }
}

const NEXT_STEP =
  "This app can't repair PortMaster yet. Putting it back needs PortMaster's full offline installer from the PortMaster project. Nothing has been changed."

/**
 * Whether the menu's launcher reads a folder. A folder under another copy is never read by the menu's copy.
 * ports/autoinstall (owner null) is read as the menu's launcher reads it. Two games partitions: unknown.
 */
function readStepFor(owner: Copy | null, menu: Copy | null, multiple: boolean): AutoinstallStep {
  if (multiple) return 'couldnt-tell'
  if (!menu) return 'no'
  if (owner === null || owner === menu) return menu.launcher.autoinstall
  return 'no'
}

/**
 * Where zips would need to be: the menu copy's own autoinstall folder. That is only useful once the menu's launcher
 * has an autoinstall step, which the message says when it doesn't. Null for the menu's own folder and when unknown.
 */
function neededFor(menu: Copy | null, read: AutoinstallStep, own: boolean): string | null {
  if (!menu || read !== 'no' || own) return null
  return `${menu.found.rel}/autoinstall`
}

async function loadCopy(place: 'tools' | 'ports', found: Found, walk: Walk): Promise<Copy> {
  const entries = await entriesOf(found.abs, found.rel, walk)
  const versionFile = findNamed(entries, found.abs, found.rel, 'version', 'file', walk)[0]
  const launcherFile = findNamed(entries, found.abs, found.rel, 'portmaster.sh', 'file', walk)[0]
  const autoinstall = findNamed(entries, found.abs, found.rel, 'autoinstall', 'dir', walk)
  let version: string | null = null
  if (versionFile) {
    const read = await readBounded(versionFile.abs, versionFile.rel, VERSION_MAX_BYTES, walk)
    if (read) version = parseVersion(read.bytes, read.size)
  }
  const launcher = await readLauncher(launcherFile ?? null, 'in-copy', join(found.rel, 'PortMaster.sh'), walk, version)
  return { place, found, autoinstall, version, launcher: launcher.report, digest: launcher.digest }
}

async function readLauncher(
  file: Found | null,
  kind: LauncherReport['kind'],
  fallbackPath: string | null,
  walk: Walk,
  version: string | null = null
): Promise<{ report: LauncherReport; digest: string | null }> {
  const path = file?.rel ?? fallbackPath ?? 'tools/PortMaster.sh'
  if (!file) {
    return {
      report: {
        file: path,
        kind,
        present: false,
        network: 'couldnt-tell',
        networkNote: 'There is no PortMaster.sh here, or it is a link, so it could not be checked.',
        autoinstall: 'couldnt-tell'
      },
      digest: null
    }
  }
  const read = await readBounded(file.abs, file.rel, SCRIPT_MAX_BYTES, walk)
  if (!read) {
    return {
      report: {
        file: path,
        kind,
        present: true,
        network: 'couldnt-tell',
        networkNote: `${file.rel} couldn't be read, so it could not be checked.`,
        autoinstall: 'couldnt-tell'
      },
      digest: null
    }
  }
  const analysis = analyseLauncher(read.bytes, read.size > SCRIPT_MAX_BYTES)
  let networkNote = analysis.networkNote
  if (analysis.network === 'couldnt-tell' && version) {
    networkNote += ` The copy is version ${version}, but the version number alone does not show whether it checks the network.`
  }
  return {
    report: { file: path, kind, present: true, network: analysis.network, networkNote, autoinstall: analysis.autoinstall },
    digest: createHash('sha256').update(read.bytes).digest('hex')
  }
}

async function describeFolder(found: Found, read: AutoinstallStep, neededIn: string | null, walk: Walk): Promise<AutoinstallFolder> {
  const unreadableBefore = walk.unreadable.length
  const entries = await entriesOf(found.abs, found.rel, walk)
  let macFiles = 0
  const zips: string[] = []
  for (const entry of entries) {
    throwIfStopped(walk.signal)
    const rel = `${found.rel}/${entry.name}`
    if (entry.isSymbolicLink()) {
      walk.links.push(rel)
      continue
    }
    if (!entry.isFile()) continue
    if (entry.name.startsWith('._')) macFiles++
    else if (entry.name.toLowerCase().endsWith('.zip')) zips.push(entry.name)
  }
  zips.sort(byCodeUnit)
  return {
    path: found.rel,
    readable: walk.unreadable.length === unreadableBefore,
    read,
    zipCount: zips.length,
    zips: zips.slice(0, NAMES_SHOWN),
    macFiles,
    neededIn
  }
}

function findingsFor(copies: Copy[], menu: Copy | null, folders: AutoinstallFolder[], multiple: boolean): string[] {
  const findings: string[] = []
  if (copies.length > 1) {
    findings.push(`More than one PortMaster copy is on this card: ${copies.map((c) => c.found.rel).join(', ')}.`)
  }
  for (const copy of copies) {
    const launcher = copy.launcher
    const who = menu === copy ? ' The menu most likely runs this one.' : ''
    if (launcher.network === 'needs-wifi') {
      findings.push(`${launcher.file} checks for a default network route, so this launcher needs Wi-Fi.${who}`)
    } else if (launcher.network === 'couldnt-tell') {
      findings.push(`Couldn't tell whether ${launcher.file} needs Wi-Fi. ${launcher.networkNote}${who}`)
    }
  }
  if (menu && menu.launcher.autoinstall === 'couldnt-tell' && !multiple) {
    findings.push(`Couldn't tell whether ${menu.launcher.file} has an autoinstall step.`)
  }
  for (const folder of folders) {
    if (folder.zipCount > 0) {
      const count = `${folder.zipCount} port zip${folder.zipCount === 1 ? '' : 's'}`
      const notRead = folder.zipCount === 1 ? "isn't read" : "aren't read"
      const noStep = menu !== null && menu.launcher.autoinstall === 'no'
      if (folder.read === 'no' && folder.neededIn) {
        const launcherNote = noStep ? ` The menu's launcher (${menu?.launcher.file}) has no autoinstall step, so it installs none of them yet.` : ''
        findings.push(`${count} in ${folder.path} ${notRead} by the menu's launcher. They would need to be in ${folder.neededIn}.${launcherNote}`)
      } else if (folder.read === 'no') {
        const reason = noStep
          ? `the menu's launcher (${menu?.launcher.file}) has no autoinstall step, so it installs none of them`
          : 'the menu copy does not read this folder'
        findings.push(`${count} in ${folder.path} ${notRead}: ${reason}.`)
      } else if (folder.read === 'couldnt-tell') {
        findings.push(`${count} in ${folder.path}. Couldn't tell whether the menu's launcher reads this folder.`)
      }
    }
    if (folder.macFiles > 0) {
      findings.push(
        `${folder.macFiles} Mac leftover file${folder.macFiles === 1 ? '' : 's'} in ${folder.path}. Autoinstall can pick them up as zips and fail on them. The "Mac leftover files" tool on the Tools tab sets them aside.`
      )
    }
  }
  return findings
}

function copyReport(copy: Copy): CopyReport {
  return { path: copy.found.rel, version: copy.version, launcher: copy.launcher }
}

interface Bounded {
  bytes: Buffer
  size: number
}

/**
 * Reads at most `cap` bytes of a regular file. A link, or anything that isn't a plain file, is never opened.
 * A file that can't be read is recorded as unreadable.
 */
async function readBounded(abs: string, rel: string, cap: number, walk: Walk): Promise<Bounded | null> {
  throwIfStopped(walk.signal)
  let handle: FileHandle | undefined
  try {
    const before: Stats = await lstat(abs)
    if (before.isSymbolicLink() || !before.isFile()) return null
    handle = await open(abs, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    const info = await handle.stat()
    if (!info.isFile()) return null
    const length = Math.min(info.size, cap)
    const bytes = Buffer.alloc(length)
    let filled = 0
    while (filled < length) {
      const { bytesRead } = await handle.read(bytes, filled, length - filled, filled)
      if (bytesRead === 0) break
      filled += bytesRead
    }
    return { bytes: bytes.subarray(0, filled), size: info.size }
  } catch {
    walk.unreadable.push(rel)
    return null
  } finally {
    await handle?.close().catch(() => undefined)
  }
}

/** The entries of a folder. A folder that can't be read is recorded, and treated as empty. */
async function entriesOf(dir: string, rel: string, walk: Walk): Promise<Dirent[]> {
  throwIfStopped(walk.signal)
  try {
    return await readdir(dir, { withFileTypes: true })
  } catch {
    walk.unreadable.push(rel)
    return []
  }
}

/**
 * Entries whose name matches `lower` without regard to case, keeping the real name. Links are recorded and skipped,
 * never followed. Only folders (kind "dir") or plain files (kind "file") are returned.
 */
function findNamed(entries: Dirent[], dir: string, relDir: string, lower: string, kind: 'dir' | 'file', walk: Walk): Found[] {
  const found: Found[] = []
  for (const entry of entries) {
    if (entry.name.toLowerCase() !== lower) continue
    const rel = relDir === '' ? entry.name : `${relDir}/${entry.name}`
    if (entry.isSymbolicLink()) {
      walk.links.push(rel)
      continue
    }
    if (kind === 'dir' ? entry.isDirectory() : entry.isFile()) {
      found.push({ name: entry.name, abs: join(dir, entry.name), rel })
    }
  }
  return found
}

function throwIfStopped(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error('Stopped.')
}

/** Plain code-unit order, so the list is the same on every computer. */
function byCodeUnit(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}
