/**
 * "Check PortMaster". Reads the games partition and says what it can see about PortMaster: which copies are
 * there, which one the menu most likely runs, whether its launcher seems to need a network connection, and where
 * port zips, runtime files (.squashfs) and Mac leftover files sit that autoinstall may never read. Only reads.
 * Nothing is written, run, unpacked or moved, and nothing goes online.
 *
 * The rules come from issue #210 and PortMaster's public files, and are not confirmed on a handheld. Every answer
 * says how sure it is, and names the file (and line) it came from. Paths in the report are card paths (relative to
 * the games partition, always with "/"), never computer paths.
 */
import { createHash } from 'node:crypto'
import { constants, type Dirent, type Stats } from 'node:fs'
import { lstat, open, readdir, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import { checkDrive } from './safety'
import { gamesPartitions } from './scan'
import type { Drive } from './types'

/** A launcher or helper file is read as text up to this size. Anything bigger is only partly seen. */
export const SCRIPT_MAX_BYTES = 256 * 1024
/** A version file bigger than this is not a short version string. */
export const VERSION_MAX_BYTES = 4 * 1024
/** Names listed per list (zips, runtimes). The counts are always the full counts. */
export const NAMES_SHOWN = 200
const AUTOINSTALL = 'autoinstall'

/** A short version such as "6.51", "8.7.1" or "2024.1". Anything else is "version unknown". */
const VERSION_SHAPE = /^v?\d{1,4}(?:\.\d{1,4}){1,3}[A-Za-z0-9._-]{0,12}$/
const VERSION_MAX_CHARS = 24
/** A line that calls ip route. Only a line that also says "default" is taken as a default-route check. */
const ROUTE_CALL = /\bip\s+(?:-[46]\s+)?route\b/
const DEFAULT_WORD = /\bdefault\b/
const AUTOINSTALL_WORD = /autoinstall/i
/** A launcher that loads the shared helper. The helper holds the real autoinstall step in the newer launcher. */
const LOADS_HELPER = /pm_launch\.txt/

export type CheckResult = { status: 'refused'; reason: string } | { status: 'checked'; report: PortMasterReport }

/** "needs-wifi": a default-route check was found in the text. "couldnt-tell": not clear either way. */
export type NetworkAnswer = 'needs-wifi' | 'no-check-found' | 'couldnt-tell'
/** "yes": the text mentions autoinstall. "no": it doesn't. "couldnt-tell": not read in full, or the texts disagree. */
export type AutoinstallStep = 'yes' | 'no' | 'couldnt-tell'

export interface LauncherReport {
  /** Card path of the launcher file that was read first, or where it would be if missing. */
  file: string
  /** "in-copy": inside the PortMaster folder. "loose": tools/PortMaster.sh, next to that folder. */
  kind: 'in-copy' | 'loose'
  present: boolean
  network: NetworkAnswer
  /** A plain sentence naming the file and line the answer came from, or why it couldn't be told. */
  networkNote: string
  autoinstall: AutoinstallStep
  /** A plain sentence naming the file and line the answer came from, or why it couldn't be told. */
  autoinstallNote: string
  /** True when the launcher loads utils/pm_launch.txt and that file is missing or can't be read. */
  incomplete: boolean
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
  /** .squashfs runtime files. Counted apart from port zips. */
  runtimeCount: number
  runtimes: string[]
  macFiles: number
  /** The folder the zips and runtimes would need to be in for the menu to read them. Null when not useful. */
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

/** The games partition went away while it was being read. The tool framework reports this as a failure. */
export class CardGone extends Error {
  constructor() {
    super('The games partition is no longer there.')
    this.name = 'CardGone'
  }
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

/** What one text says, judged on its own. `file` is the card path, so notes can name it. */
export interface TextReport {
  file: string
  network: NetworkAnswer
  networkNote: string
  autoinstall: AutoinstallStep
  autoinstallNote: string
  loadsHelper: boolean
  /** True for a helper the launcher loads that is missing or unreadable. */
  incomplete: boolean
}

interface Verdict {
  network: NetworkAnswer
  networkNote: string
  autoinstall: AutoinstallStep
  autoinstallNote: string
  incomplete: boolean
}

interface Source {
  file: string
  digest: string | null
  texts: TextReport[]
}

interface Copy {
  place: 'tools' | 'ports'
  found: Found
  autoinstall: Found[]
  version: string | null
  launcher: LauncherReport
  inCopyDigest: string | null
  looseDigest: string | null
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
 * Reads one launcher or helper text. Comment lines are ignored. Text with a NUL byte is not treated as a script.
 * Exported for tests.
 */
export function analyseText(bytes: Buffer, truncated: boolean, file: string): TextReport {
  if (bytes.includes(0)) {
    return {
      file,
      network: 'couldnt-tell',
      networkNote: `${file} isn't a text file, so it couldn't be checked.`,
      autoinstall: 'couldnt-tell',
      autoinstallNote: `${file} isn't a text file, so it couldn't be checked for autoinstall.`,
      loadsHelper: false,
      incomplete: false
    }
  }
  const lines = bytes.toString('utf8').split(/\r?\n/).map(liveText)
  let routeLine = -1
  let unclearLine = -1
  let autoLine = -1
  let helperLine = -1
  lines.forEach((line, index) => {
    if (ROUTE_CALL.test(line)) {
      if (DEFAULT_WORD.test(line)) {
        if (routeLine < 0) routeLine = index
      } else if (unclearLine < 0) unclearLine = index
    }
    if (autoLine < 0 && AUTOINSTALL_WORD.test(line)) autoLine = index
    if (helperLine < 0 && LOADS_HELPER.test(line)) helperLine = index
  })

  let autoinstall: AutoinstallStep
  let autoinstallNote: string
  if (autoLine >= 0) {
    autoinstall = 'yes'
    autoinstallNote = `${file} line ${autoLine + 1} mentions autoinstall.`
  } else if (truncated) {
    autoinstall = 'couldnt-tell'
    autoinstallNote = `${file} is too big to read in full, so autoinstall couldn't be ruled out.`
  } else {
    autoinstall = 'no'
    autoinstallNote = `${file} doesn't mention autoinstall.`
  }

  let network: NetworkAnswer
  let networkNote: string
  if (routeLine >= 0) {
    network = 'needs-wifi'
    networkNote = `${file} line ${routeLine + 1} checks for a default network route.`
  } else if (truncated) {
    network = 'couldnt-tell'
    networkNote = `${file} is too big to read in full, so every check in it could not be seen.`
  } else if (unclearLine >= 0) {
    network = 'couldnt-tell'
    networkNote = `${file} line ${unclearLine + 1} uses ip route, but it isn't clearly a default-route check.`
  } else {
    network = 'no-check-found'
    networkNote = `No default-route check was found in ${file}. The text was searched, not run.`
  }

  return { file, network, networkNote, autoinstall, autoinstallNote, loadsHelper: helperLine >= 0, incomplete: false }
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
  const portsRel = portsDirs[0]?.rel ?? 'ports'

  // The loose launcher sits in tools/ and belongs to the first tools copy.
  const toolsCopies: Found[] = []
  let looseFound: Found | null = null
  for (const tools of toolsDirs) {
    const entries = await entriesOf(tools.abs, tools.rel, walk)
    toolsCopies.push(...findNamed(entries, tools.abs, tools.rel, 'portmaster', 'dir', walk))
    looseFound ??= findNamed(entries, tools.abs, tools.rel, 'portmaster.sh', 'file', walk)[0] ?? null
  }
  const looseSource = looseFound ? await readSource(looseFound, toolsCopies[0] ?? null, walk) : null

  const copies: Copy[] = []
  for (const [index, found] of toolsCopies.entries()) {
    copies.push(await loadCopy('tools', found, index === 0 ? looseSource : null, walk))
  }
  const portsAutoinstall: Found[] = []
  for (const ports of portsDirs) {
    const entries = await entriesOf(ports.abs, ports.rel, walk)
    for (const pm of findNamed(entries, ports.abs, ports.rel, 'portmaster', 'dir', walk)) {
      copies.push(await loadCopy('ports', pm, null, walk))
    }
    portsAutoinstall.push(...findNamed(entries, ports.abs, ports.rel, AUTOINSTALL, 'dir', walk))
  }

  const looseLauncherReport = looseSource ? judgeSources([looseSource], 'loose', true) : null

  if (copies.length === 0) {
    const findings: string[] = []
    if (looseLauncherReport) {
      findings.push(`${looseLauncherReport.file} is here, but there is no PortMaster folder next to it.`)
      if (looseLauncherReport.network === 'needs-wifi') findings.push(`${looseLauncherReport.networkNote} So this launcher needs Wi-Fi.`)
    }
    findings.push(...problemsOf(walk))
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
          : "Part of this games partition couldn't be read, or a file is loose. This check can't say whether PortMaster is here.",
      next: looseLauncherReport ? NEXT_STEP : null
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

  // Every autoinstall folder, with whether the menu's launcher most likely reads it. Null owner = ports/autoinstall.
  const folders: AutoinstallFolder[] = []
  const owned: { found: Found; owner: Copy | null }[] = [
    ...copies.flatMap((copy) => copy.autoinstall.map((found) => ({ found, owner: copy }))),
    ...portsAutoinstall.map((found) => ({ found, owner: null }))
  ]
  const target = `${portsRel}/${AUTOINSTALL}`
  for (const { found, owner } of owned) {
    const read = readStepFor(owner, menu, multiple)
    folders.push(await describeFolder(found, read, neededFor(menu, read, target), walk))
  }
  folders.sort((a, b) => byCodeUnit(a.path, b.path))

  // Built only now, after every read: problems inside autoinstall folders and helpers must count too.
  const findings: string[] = []
  if (copies.length > 1) {
    const list = copies.map((c) => c.found.rel).join(' and ')
    findings.push(
      menu
        ? `More than one PortMaster copy is on this card: ${list}. Only one of them is used, most likely ${menu.found.rel}. Changes to the other one won't reach the menu.`
        : `More than one PortMaster copy is on this card: ${list}. Only one of them is used by the menu, and this check can't say which.`
    )
  }
  findings.push(...findingsFor(copies, menu, multiple, folders))
  if (toolsCopy?.inCopyDigest && toolsCopy.looseDigest && toolsCopy.inCopyDigest !== toolsCopy.looseDigest) {
    findings.push(
      `${looseSource?.file ?? 'tools/PortMaster.sh'} is not the same file as ${toolsCopy.launcher.file}. The menu may open either one, and the card alone does not show which.`
    )
  }
  findings.push(...problemsOf(walk))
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
    next: (menu ? [menu] : copies).some((c) => needsReplacing(c.launcher)) ? NEXT_STEP : null
  }
}

function problemsOf(walk: Walk): string[] {
  return [
    ...walk.unreadable.map((p) => `${p === '' ? 'The games partition' : p} couldn't be read.`),
    ...walk.links.map((p) => `${p} is a link, so it wasn't checked.`)
  ]
}

/** Reinstalling is only the answer when the launcher itself is the problem, not for a stray file or a misplaced zip. */
function needsReplacing(launcher: LauncherReport): boolean {
  return !launcher.present || launcher.incomplete || launcher.network === 'needs-wifi' || launcher.autoinstall === 'no'
}

const NEXT_STEP =
  "PortMaster needs to be put back. Download the full offline installer from the PortMaster project, then open the tool \"Add port zips to PortMaster\" and choose that file. You see everything before it happens, and you can undo it. This check has changed nothing."

/**
 * Whether the menu's launcher most likely reads a folder. A folder under another copy is not read by the menu's copy.
 * ports/autoinstall (owner null) is read as the menu's launcher reads it. Two games partitions: unknown.
 */
function readStepFor(owner: Copy | null, menu: Copy | null, multiple: boolean): AutoinstallStep {
  if (multiple) return 'couldnt-tell'
  if (!menu) return 'no'
  if (owner === null || owner === menu) return menu.launcher.autoinstall
  return 'no'
}

/**
 * Where zips and runtimes would need to be: ports/autoinstall, the folder PortMaster's guide names. Null when the
 * folder is read, or when the menu's launcher has no autoinstall step, since moving files won't help then.
 */
function neededFor(menu: Copy | null, read: AutoinstallStep, target: string): string | null {
  if (!menu || read !== 'no') return null
  if (menu.launcher.autoinstall === 'no') return null
  return target
}

async function loadCopy(place: 'tools' | 'ports', found: Found, looseSource: Source | null, walk: Walk): Promise<Copy> {
  const entries = await entriesOf(found.abs, found.rel, walk)
  const versionFile = findNamed(entries, found.abs, found.rel, 'version', 'file', walk)[0]
  const launcherFile = findNamed(entries, found.abs, found.rel, 'portmaster.sh', 'file', walk)[0]
  const autoinstall = findNamed(entries, found.abs, found.rel, AUTOINSTALL, 'dir', walk)
  let version: string | null = null
  if (versionFile) {
    const read = await readBounded(versionFile.abs, versionFile.rel, VERSION_MAX_BYTES, walk)
    if (read) version = parseVersion(read.bytes, read.size)
  }
  const inCopy = launcherFile ? await readSource(launcherFile, found, walk) : null
  const sources = [inCopy, looseSource].filter((s): s is Source => s !== null)
  // With no launcher inside the folder, the loose one is the copy's launcher (PortMaster's installer moves it up a level).
  let launcher: LauncherReport
  if (sources.length === 0) {
    launcher = {
      file: `${found.rel}/PortMaster.sh`,
      kind: 'in-copy',
      present: false,
      network: 'couldnt-tell',
      networkNote: 'There is no PortMaster.sh in this folder, so it could not be checked.',
      autoinstall: 'couldnt-tell',
      autoinstallNote: 'There is no PortMaster.sh in this folder, so autoinstall could not be checked.',
      incomplete: false
    }
  } else {
    launcher = judgeSources(sources, inCopy ? 'in-copy' : 'loose', true)
    if (version && launcher.network === 'couldnt-tell') {
      launcher.networkNote += ` The copy is version ${version}, but the version number alone does not show whether it checks the network.`
    }
  }
  return { place, found, autoinstall, version, launcher, inCopyDigest: inCopy?.digest ?? null, looseDigest: looseSource?.digest ?? null }
}

/**
 * Reads a launcher file, and the shared helper it loads when it loads one. `folder` is the PortMaster folder the
 * helper is read from.
 */
async function readSource(file: Found, folder: Found | null, walk: Walk): Promise<Source> {
  const read = await readBounded(file.abs, file.rel, SCRIPT_MAX_BYTES, walk)
  if (!read) {
    return {
      file: file.rel,
      digest: null,
      texts: [
        {
          file: file.rel,
          network: 'couldnt-tell',
          networkNote: `${file.rel} couldn't be read, so it could not be checked.`,
          autoinstall: 'couldnt-tell',
          autoinstallNote: `${file.rel} couldn't be read, so autoinstall could not be checked.`,
          loadsHelper: false,
          incomplete: false
        }
      ]
    }
  }
  const text = analyseText(read.bytes, read.size > SCRIPT_MAX_BYTES, file.rel)
  const texts: TextReport[] = [text]
  if (text.loadsHelper) texts.push(await readHelper(folder, file.rel, walk))
  return { file: file.rel, digest: createHash('sha256').update(read.bytes).digest('hex'), texts }
}

/** The utils/pm_launch.txt that a launcher loads. Missing or unreadable is reported as incomplete. */
async function readHelper(folder: Found | null, launcherRel: string, walk: Walk): Promise<TextReport> {
  const helperPath = folder ? `${folder.rel}/utils/pm_launch.txt` : 'utils/pm_launch.txt'
  const incomplete = (why: string): TextReport => ({
    file: helperPath,
    network: 'couldnt-tell',
    networkNote: `${why}, so ${launcherRel} couldn't be checked in full.`,
    autoinstall: 'couldnt-tell',
    autoinstallNote: `${why}, so autoinstall couldn't be checked in full.`,
    loadsHelper: false,
    incomplete: folder !== null
  })
  if (!folder) return incomplete(`There is no PortMaster folder to read ${helperPath} from`)
  const entries = await entriesOf(folder.abs, folder.rel, walk)
  const utils = findNamed(entries, folder.abs, folder.rel, 'utils', 'dir', walk)[0]
  const helper = utils ? findNamed(await entriesOf(utils.abs, utils.rel, walk), utils.abs, utils.rel, 'pm_launch.txt', 'file', walk)[0] : undefined
  if (!helper) return incomplete(`${helperPath} is missing`)
  const read = await readBounded(helper.abs, helper.rel, SCRIPT_MAX_BYTES, walk)
  if (!read) return incomplete(`${helper.rel} couldn't be read`)
  return analyseText(read.bytes, read.size > SCRIPT_MAX_BYTES, helper.rel)
}

/** One verdict for one source file and its helper. */
function verdictOf(texts: TextReport[]): Verdict {
  const needs = texts.find((t) => t.network === 'needs-wifi')
  const unclear = texts.find((t) => t.network === 'couldnt-tell')
  const none = texts.filter((t) => t.network === 'no-check-found')
  const yes = texts.find((t) => t.autoinstall === 'yes')
  const autoUnclear = texts.find((t) => t.autoinstall === 'couldnt-tell')
  const noAuto = texts.filter((t) => t.autoinstall === 'no')
  const network: NetworkAnswer = needs ? 'needs-wifi' : unclear ? 'couldnt-tell' : 'no-check-found'
  const networkNote =
    (needs ?? unclear)?.networkNote ?? `No default-route check was found in ${none.map((t) => t.file).join(' or ')}. The text was searched, not run.`
  const autoinstall: AutoinstallStep = yes ? 'yes' : autoUnclear ? 'couldnt-tell' : 'no'
  const autoinstallNote = (yes ?? autoUnclear)?.autoinstallNote ?? `${noAuto.map((t) => t.file).join(' or ')} doesn't mention autoinstall.`
  return { network, networkNote, autoinstall, autoinstallNote, incomplete: texts.some((t) => t.incomplete) }
}

/**
 * Judges one or more launcher sources together. Where the sources disagree about autoinstall, the answer is
 * "couldn't tell". A check found in any of them counts, and the note says which file.
 */
function judgeSources(sources: Source[], kind: LauncherReport['kind'], present: boolean): LauncherReport {
  const verdicts = sources.map((s) => verdictOf(s.texts))
  const needs = verdicts.find((v) => v.network === 'needs-wifi')
  const unclear = verdicts.find((v) => v.network === 'couldnt-tell')
  const network: NetworkAnswer = needs ? 'needs-wifi' : unclear ? 'couldnt-tell' : 'no-check-found'
  const networkNote = (needs ?? unclear ?? verdicts[0]!).networkNote
  const autos = [...new Set(verdicts.map((v) => v.autoinstall))]
  let autoinstall: AutoinstallStep
  let autoinstallNote: string
  if (autos.length > 1) {
    autoinstall = 'couldnt-tell'
    autoinstallNote = `${sources.map((s) => s.file).join(' and ')} disagree about autoinstall, so it couldn't be told.`
  } else {
    autoinstall = autos[0]!
    autoinstallNote = verdicts.map((v) => v.autoinstallNote).join(' ')
  }
  return {
    file: sources[0]!.file,
    kind,
    present,
    network,
    networkNote,
    autoinstall,
    autoinstallNote,
    incomplete: verdicts.some((v) => v.incomplete)
  }
}

async function describeFolder(found: Found, read: AutoinstallStep, neededIn: string | null, walk: Walk): Promise<AutoinstallFolder> {
  const unreadableBefore = walk.unreadable.length
  const entries = await entriesOf(found.abs, found.rel, walk)
  let macFiles = 0
  const zips: string[] = []
  const runtimes: string[] = []
  for (const entry of entries) {
    throwIfStopped(walk.signal)
    const rel = `${found.rel}/${entry.name}`
    if (entry.isSymbolicLink()) {
      walk.links.push(rel)
      continue
    }
    if (!entry.isFile()) continue
    const lower = entry.name.toLowerCase()
    if (entry.name.startsWith('._')) macFiles++
    else if (lower.endsWith('.zip')) zips.push(entry.name)
    else if (lower.endsWith('.squashfs')) runtimes.push(entry.name)
  }
  zips.sort(byCodeUnit)
  runtimes.sort(byCodeUnit)
  return {
    path: found.rel,
    readable: walk.unreadable.length === unreadableBefore,
    read,
    zipCount: zips.length,
    zips: zips.slice(0, NAMES_SHOWN),
    runtimeCount: runtimes.length,
    runtimes: runtimes.slice(0, NAMES_SHOWN),
    macFiles,
    neededIn
  }
}

function findingsFor(copies: Copy[], menu: Copy | null, multiple: boolean, folders: AutoinstallFolder[]): string[] {
  const findings: string[] = []
  for (const copy of copies) {
    const launcher = copy.launcher
    if (launcher.incomplete) {
      findings.push(
        `This PortMaster looks incomplete: ${launcher.file} loads utils/pm_launch.txt, which is missing or can't be read. ${copy.found.rel} may not work.`
      )
    }
    // Only the copy the menu most likely runs gets a network warning. Every copy does when there are two partitions.
    if (!(multiple || copy === menu)) continue
    const who = copy === menu ? ' The menu most likely runs this one.' : ''
    if (launcher.network === 'needs-wifi') {
      findings.push(`${launcher.networkNote} So this launcher needs Wi-Fi.${who}`)
    } else if (launcher.network === 'couldnt-tell') {
      findings.push(`Couldn't tell whether this launcher needs Wi-Fi. ${launcher.networkNote}${who}`)
    }
  }
  for (const folder of folders) {
    findings.push(...fileFindings(folder, menu, 'zip'), ...fileFindings(folder, menu, 'runtime'))
    if (folder.macFiles > 0) {
      findings.push(
        `${folder.macFiles} Mac leftover file${folder.macFiles === 1 ? '' : 's'} in ${folder.path}. Autoinstall can try to install files like this and fail. The "Mac leftover files" tool on the Tools tab sets them aside.`
      )
    }
  }
  return findings
}

/** The finding for port zips or runtime files in one folder, worded with the certainty the evidence allows. */
function fileFindings(folder: AutoinstallFolder, menu: Copy | null, kind: 'zip' | 'runtime'): string[] {
  const count = kind === 'zip' ? folder.zipCount : folder.runtimeCount
  if (count === 0) return []
  const label =
    kind === 'zip' ? (count === 1 ? 'port zip' : 'port zips') : count === 1 ? 'runtime file (.squashfs)' : 'runtime files (.squashfs)'
  const text = `${count} ${label} in ${folder.path}`
  const is = count === 1 ? 'is' : 'are'
  const [They, them] = count === 1 ? ['It', 'it'] : ['They', 'them']
  if (folder.read === 'couldnt-tell') return [`${text}. Couldn't tell whether the menu's launcher reads this folder.`]
  if (folder.read === 'yes') return []
  if (folder.neededIn) return [`${text} ${is} most likely not read by the menu. ${They} would need to be in ${folder.neededIn}.`]
  if (menu && menu.launcher.autoinstall === 'no') {
    return [
      `${text} ${is} most likely not read by the menu, and its launcher (${menu.launcher.file}) has no autoinstall step. Moving ${them} won't help until PortMaster is replaced.`
    ]
  }
  return [`${text} ${is} most likely not read by the menu.`]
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

/**
 * The entries of a folder. A folder that can't be read is recorded and treated as empty. If the games partition
 * itself has gone (the card was taken out), throws CardGone so the tool framework reports a failure.
 */
async function entriesOf(dir: string, rel: string, walk: Walk): Promise<Dirent[]> {
  throwIfStopped(walk.signal)
  try {
    return await readdir(dir, { withFileTypes: true })
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (rel === '' && (code === 'ENOENT' || code === 'ENODEV' || code === 'ENXIO')) throw new CardGone()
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
