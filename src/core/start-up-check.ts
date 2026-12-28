/*
 * Checks the text files that tell a handheld what to load at power-on (issue #73). Read only: nothing is written,
 * and no link is followed.
 *
 *   boot.ini                    a U-Boot script, read one line at a time
 *   extlinux/extlinux.conf      a menu of kernels, used by some builds
 *   boot.scr                    a compiled U-Boot script (binary): listed, never read
 *
 * The parsers and the judging are pure, so the tests can run them on small hand-written text. The file-system
 * part at the bottom reads a folder or one file, and never returns a computer path: only names and plain sentences.
 *
 * What this cannot tell: whether the handheld will really start. It does not run U-Boot, and it does not know the
 * variables U-Boot sets itself.
 */
import { lstat, open, readdir, readFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

export type Severity = 'error' | 'warning' | 'note'
/** "card": the start-up partition, where kernel and hardware files should all be. "folder": a folder or file the person chose. */
export type Scope = 'card' | 'folder'
export type Role = 'kernel' | 'initrd' | 'hardware' | 'other'
export type LineEndings = 'lf' | 'crlf' | 'mixed' | 'none'
export type RefState = 'found' | 'missing' | 'empty' | 'folder' | 'link' | 'not-a-file' | 'not-hardware' | 'not-checked'

export interface Finding {
  severity: Severity
  /** The start-up file this is about, by its name on the card. Empty when it is about the whole folder. */
  file: string
  line: number | null
  message: string
}

export interface NotChecked {
  file: string
  line: number | null
  /** The line as written, shortened. Card text, shown as plain text. */
  text: string
}

export interface Reference {
  name: string
  role: Role
  file: string
  line: number
}

export interface ReferenceReport extends Reference {
  state: RefState
}

export interface StartUpFile {
  name: string
  kind: 'boot.ini' | 'extlinux.conf' | 'boot.scr' | 'other'
  bytes: number
  /** Null when the file was not read as text. */
  lineEndings: LineEndings | null
  /** False for files listed but not read (boot.scr, files too large, files that are links or unreadable). */
  checked: boolean
}

export interface StartUpReport {
  scope: Scope
  files: StartUpFile[]
  references: ReferenceReport[]
  findings: Finding[]
  notChecked: NotChecked[]
}

/** What the window gets back. The window never receives a computer path. */
export type StartUpOutcome =
  | { status: 'checked'; source: string; report: StartUpReport }
  | { status: 'cancelled' }
  | { status: 'no-partition' }
  | { status: 'refused'; reason: string }

/** Longest line text, and longest name, we keep from a card. Card contents are untrusted. */
const MAX_TEXT = 160
const MAX_NAME = 200
/** A boot script is a few kilobytes. Anything larger is not one, and is not read. */
export const MAX_START_UP_BYTES = 256 * 1024
const DTB_MAGIC = [0xd0, 0x0d, 0xfe, 0xed]
const BOOT_COMMANDS = new Set(['booti', 'bootm', 'bootz'])
const KNOWN_EXTLINUX_IGNORED = new Set(['TIMEOUT', 'PROMPT', 'ONTIMEOUT', 'ONERROR', 'MENU', 'SAY'])

export interface Parsed {
  refs: Reference[]
  findings: Finding[]
  notChecked: NotChecked[]
}

function clean(text: string, limit: number): string {
  // Remove control characters (they could hide text or move the cursor), then shorten.
  const plain = text.replace(/[\u0000-\u001f\u007f]/g, '').trim()
  return plain.length > limit ? `${plain.slice(0, limit - 1)}…` : plain
}

/** Which role a file plays, from its name. Names are the only clue. */
export function roleOf(name: string): Role {
  const lower = name.toLowerCase()
  if (lower.endsWith('.dtb') || lower.endsWith('.dtbo')) return 'hardware'
  if (lower.includes('initrd')) return 'initrd'
  if (/^(image|zimage|uimage|vmlinuz|kernel)/.test(lower)) return 'kernel'
  return 'other'
}

/** Line endings of a text: LF, CRLF or mixed. `firstCrlf` is the first line (1-based) that ends in CRLF. */
export function lineEndingsOf(text: string): { endings: LineEndings; firstCrlf: number | null; crlfCount: number; lfCount: number } {
  const lines = text.split('\n')
  // The last piece has no line ending after it, so it is not counted.
  let crlfCount = 0
  let lfCount = 0
  let firstCrlf: number | null = null
  for (let i = 0; i < lines.length - 1; i++) {
    if (lines[i]!.endsWith('\r')) {
      crlfCount++
      firstCrlf ??= i + 1
    } else lfCount++
  }
  const endings: LineEndings =
    crlfCount === 0 && lfCount === 0 ? 'none' : crlfCount === 0 ? 'lf' : lfCount === 0 ? 'crlf' : 'mixed'
  return { endings, firstCrlf, crlfCount, lfCount }
}

function lineEndingFinding(file: string, text: string): Finding[] {
  const { endings, firstCrlf, crlfCount } = lineEndingsOf(text)
  if (endings === 'crlf') {
    return [
      {
        severity: 'warning',
        file,
        line: firstCrlf,
        message:
          'Every line ends in Windows (CRLF) line endings. Some loaders read the extra character as part of a name, which can stop start-up. Whether this one does is not confirmed, so this is a warning. Save the file again with Linux (LF) endings to be safe.'
      }
    ]
  }
  if (endings === 'mixed') {
    return [
      {
        severity: 'warning',
        file,
        line: firstCrlf,
        message: `Line endings are mixed: ${crlfCount} lines end in Windows (CRLF) and the rest in Linux (LF). Lines that end in CRLF may read a name with an extra character.`
      }
    ]
  }
  return []
}

/** Checks for a file that is empty, has a byte-order mark, or has no commands. Returns the findings and whether to go on. */
function basicFindings(file: string, text: string): { findings: Finding[]; proceed: boolean } {
  if (text.length === 0) return { findings: [{ severity: 'error', file, line: null, message: 'The file is empty, so there is nothing to start.' }], proceed: false }
  const findings: Finding[] = []
  if (text.charCodeAt(0) === 0xfeff) {
    findings.push({
      severity: 'warning',
      file,
      line: 1,
      message: 'The file starts with a hidden byte-order mark (invisible characters added by some editors). The first line may not be read as written.'
    })
  }
  return { findings, proceed: true }
}

/** Parses the text of a boot.ini. Only the commands listed here are checked. Every other line is "not checked". */
export function parseBootIni(text: string, file: string): Parsed {
  const refs: Reference[] = []
  const findings: Finding[] = []
  const notChecked: NotChecked[] = []
  const basic = basicFindings(file, text)
  findings.push(...basic.findings)
  if (!basic.proceed) return { refs, findings, notChecked }

  const setAt = new Map<string, number>()
  const used: { name: string; line: number }[] = []
  let boot: number | null = null
  let commandLines = 0
  let warnedAfterBoot = false
  const lines = text.split('\n')

  lines.forEach((raw, i) => {
    const n = i + 1
    const line = raw.trim()
    if (!line || line.startsWith('#')) return
    commandLines++
    const words = line.split(/\s+/)
    const cmd = words[0]!
    if (boot !== null && !warnedAfterBoot) {
      warnedAfterBoot = true
      findings.push({
        severity: 'warning',
        file,
        line: n,
        message: `This line comes after the line that starts Linux (line ${boot}). It only runs if starting Linux fails.`
      })
    }
    if (cmd === 'odroidgoa-uboot-config') return

    if (cmd === 'setenv') {
      const name = words[1]
      if (!name) {
        findings.push({ severity: 'warning', file, line: n, message: 'This setenv line has no name, so it sets nothing.' })
        return
      }
      if (!setAt.has(name)) setAt.set(name, n)
      const value = line.replace(/^\S+\s+\S+/, '')
      if ((value.match(/"/g) ?? []).length % 2 === 1) {
        findings.push({
          severity: 'warning',
          file,
          line: n,
          message: `The quote marks on this line do not match, so ${name} may take in more text than intended.`
        })
      }
      if (name === 'bootargs') notChecked.push({ file, line: n, text: 'The boot arguments (bootargs) are not checked.' })
      return
    }

    if (cmd === 'load') {
      const [device, , address, fileName, ...extra] = words.slice(1)
      if (words.length - 1 < 4) {
        findings.push({ severity: 'error', file, line: n, message: 'This load line needs a device, an address and a file name. U-Boot stops when a load fails.' })
        return
      }
      if (device !== 'mmc') {
        notChecked.push({ file, line: n, text: clean(line, MAX_TEXT) })
        return
      }
      for (const variable of address!.matchAll(/\$\{([^}]+)\}/g)) used.push({ name: variable[1]!, line: n })
      if (extra.length > 0 || fileName!.includes('${') || fileName!.split(/[/\\]/).some((p) => p === '..' || p === '.')) {
        notChecked.push({ file, line: n, text: clean(line, MAX_TEXT) })
        return
      }
      refs.push({ name: clean(fileName!, MAX_NAME), role: roleOf(fileName!), file, line: n })
      return
    }

    if (BOOT_COMMANDS.has(cmd)) {
      boot ??= n
      return
    }

    notChecked.push({ file, line: n, text: clean(line, MAX_TEXT) })
  })

  for (const { name, line } of used) {
    const at = setAt.get(name)
    if (at === undefined) {
      notChecked.push({
        file,
        line,
        text: `Uses \${${name}}, which this file never sets. U-Boot may have a default; not checked.`
      })
    } else if (at > line) {
      findings.push({ severity: 'warning', file, line, message: `Uses \${${name}} before line ${at} sets it.` })
    }
  }
  if (commandLines === 0) {
    findings.push({ severity: 'warning', file, line: null, message: 'The file has no commands, so nothing is loaded.' })
  } else if (boot === null) {
    findings.push({ severity: 'warning', file, line: null, message: 'No line starts Linux (booti), so the file ends without starting it.' })
  }
  findings.push(...lineEndingFinding(file, text))
  return { refs, findings, notChecked }
}

/** Parses the text of an extlinux.conf. Paths are reported as written; `/` at the start is removed by the checker. */
export function parseExtlinux(text: string, file: string): Parsed {
  const refs: Reference[] = []
  const findings: Finding[] = []
  const notChecked: NotChecked[] = []
  const basic = basicFindings(file, text)
  findings.push(...basic.findings)
  if (!basic.proceed) return { refs, findings, notChecked }

  type Label = { name: string; line: number; hasKernel: boolean }
  const labels: Label[] = []
  let label: Label | null = null
  let defaultName: string | null = null
  let commandLines = 0

  text.split('\n').forEach((raw, i) => {
    const n = i + 1
    const line = raw.trim()
    if (!line || line.startsWith('#')) return
    commandLines++
    const space = line.search(/\s/)
    const keyword = (space < 0 ? line : line.slice(0, space)).toUpperCase()
    const value = space < 0 ? '' : line.slice(space).trim()

    switch (keyword) {
      case 'LABEL':
        if (!value) {
          findings.push({ severity: 'warning', file, line: n, message: 'This LABEL line has no name.' })
          label = null
          return
        }
        label = { name: clean(value, MAX_NAME), line: n, hasKernel: false }
        labels.push(label)
        return
      case 'DEFAULT':
        defaultName = clean(value, MAX_NAME)
        return
      case 'KERNEL':
      case 'LINUX':
        if (label) label.hasKernel = true
        if (value) addPath(value, 'kernel', file, n, refs, notChecked)
        return
      case 'INITRD':
        for (const part of value.split(',')) if (part.trim()) addPath(part.trim(), 'initrd', file, n, refs, notChecked)
        return
      case 'FDT':
        if (value) addPath(value, 'hardware', file, n, refs, notChecked)
        return
      case 'FDTDIR':
      case 'APPEND':
        notChecked.push({ file, line: n, text: keyword === 'APPEND' ? 'The APPEND arguments are not checked.' : 'FDTDIR is not checked.' })
        return
      default:
        if (KNOWN_EXTLINUX_IGNORED.has(keyword)) return
        notChecked.push({ file, line: n, text: clean(line, MAX_TEXT) })
    }
  })

  for (const entry of labels) {
    if (!entry.hasKernel) {
      findings.push({ severity: 'error', file, line: entry.line, message: `LABEL ${entry.name} has no KERNEL line, so there is nothing to start.` })
    }
  }
  if (commandLines > 0 && labels.length === 0) {
    findings.push({ severity: 'warning', file, line: null, message: 'There is no LABEL line, so there is no entry to start.' })
  }
  if (defaultName !== null && !labels.some((l) => l.name.toLowerCase() === defaultName!.toLowerCase())) {
    findings.push({ severity: 'warning', file, line: null, message: `DEFAULT names ${defaultName}, which is not a LABEL in this file.` })
  }
  findings.push(...lineEndingFinding(file, text))
  return { refs, findings, notChecked }
}

function addPath(value: string, role: Role, file: string, line: number, refs: Reference[], notChecked: NotChecked[]): void {
  const name = value.replace(/^\/+/, '')
  if (/\s/.test(name) || name.split(/[/\\]/).some((p) => p === '..' || p === '.')) {
    notChecked.push({ file, line, text: `The path ${clean(value, MAX_TEXT)} is not checked.` })
    return
  }
  refs.push({ name: clean(name, MAX_NAME), role, file, line })
}

/** What the file system found for a name a boot file refers to. */
export type Entry =
  | { kind: 'missing' }
  | { kind: 'folder' }
  | { kind: 'link' }
  | { kind: 'not-a-file' }
  | { kind: 'skip' }
  | { kind: 'file'; size: number; head: Uint8Array; path: string }

/**
 * Decides how a referenced file looks. Scope matters: on the card, the kernel and hardware files must be there.
 * In a folder the person chose, the kernel is normally kept on the card outside that folder, so its absence is a note.
 */
export function judge(ref: Reference, entry: Entry, scope: Scope): { state: RefState; finding: Finding | null } {
  const at = `Line ${ref.line} loads ${ref.name}`
  const finding = (severity: Severity, message: string): Finding => ({ severity, file: ref.file, line: ref.line, message })
  switch (entry.kind) {
    case 'skip':
      return { state: 'not-checked', finding: null }
    case 'link':
      return { state: 'link', finding: finding('note', `${ref.name} is a link, so it is not followed or checked.`) }
    case 'folder':
      return { state: 'folder', finding: finding('error', `${ref.name} is a folder, not a file, so it cannot be loaded.`) }
    case 'not-a-file':
      return { state: 'not-a-file', finding: finding('note', `${ref.name} is not a plain file, so it is not checked.`) }
    case 'missing': {
      if (ref.role === 'hardware') {
        return { state: 'missing', finding: finding('error', `${at}, but no file of that name is here. U-Boot stops when a load fails, so start-up stops at this line.`) }
      }
      if (ref.role === 'kernel') {
        if (scope === 'card') return { state: 'missing', finding: finding('error', `${at}, but no file of that name is on the card. U-Boot stops when a load fails, so start-up stops at this line.`) }
        return { state: 'missing', finding: finding('note', `${at}. It is not in this folder. The kernel is normally kept on the card beside the model folders, so it is not flagged.`) }
      }
      if (ref.role === 'initrd') {
        return {
          state: 'missing',
          finding: finding('note', `${at}, which is not here. The images checked for this tool do not include one, and whether a handheld needs it is not confirmed, so it is not flagged.`)
        }
      }
      return {
        state: 'missing',
        finding: finding(scope === 'card' ? 'warning' : 'note', `${at}, but no file of that name is here. Not confirmed whether this file is needed.`)
      }
    }
    case 'file': {
      if (entry.size === 0) return { state: 'empty', finding: finding('error', `${ref.name} is empty (0 bytes), so it cannot be loaded.`) }
      if (ref.role === 'hardware' && !DTB_MAGIC.every((byte, i) => entry.head[i] === byte)) {
        return {
          state: 'not-hardware',
          finding: finding('error', `${ref.name} is not a hardware file (.dtb): its first bytes are not the ones a hardware file starts with.`)
        }
      }
      return { state: 'found', finding: null }
    }
  }
}

/** UTF-8 text, keeping a byte-order mark so the parser can report it. */
function decode(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes)
}

/** Parses one start-up file's text, by kind. Binary text is refused here, before the parsers see it. */
export function parseStartUpText(kind: StartUpFile['kind'], bytes: Uint8Array, file: string): Parsed {
  if (bytes.includes(0)) {
    return {
      refs: [],
      findings: [{ severity: 'error', file, line: null, message: 'This looks like a binary file, not a text script, so it cannot be read as one.' }],
      notChecked: []
    }
  }
  const text = decode(bytes)
  if (kind === 'extlinux.conf') return parseExtlinux(text, file)
  return parseBootIni(text, file)
}

// ---- The file system part ----

/** Reads the names in a folder once per check, so the same folder is listed only once. */
function makeLookup(base: string): (name: string) => Promise<Entry> {
  const listings = new Map<string, Promise<string[]>>()
  const namesIn = (dir: string) => {
    let found = listings.get(dir)
    if (!found) {
      found = readdir(dir).catch(() => [] as string[])
      listings.set(dir, found)
    }
    return found
  }
  const findName = async (dir: string, name: string): Promise<string | undefined> => {
    const names = await namesIn(dir)
    return names.find((n) => n === name) ?? names.find((n) => n.toLowerCase() === name.toLowerCase())
  }

  return async (name) => {
    const parts = name.split(/[/\\]+/).filter(Boolean)
    if (parts.length === 0 || parts.some((p) => p === '..' || p === '.')) return { kind: 'skip' }
    let dir = base
    for (let i = 0; i < parts.length; i++) {
      const actual = await findName(dir, parts[i]!)
      if (!actual) return { kind: 'missing' }
      const path = join(dir, actual)
      const info = await lstat(path).catch(() => null)
      if (!info) return { kind: 'missing' }
      if (info.isSymbolicLink()) return { kind: 'link' }
      if (i < parts.length - 1) {
        if (!info.isDirectory()) return { kind: 'missing' }
        dir = path
        continue
      }
      if (info.isDirectory()) return { kind: 'folder' }
      if (!info.isFile()) return { kind: 'not-a-file' }
      return { kind: 'file', size: info.size, head: await readHead(path, 4), path }
    }
    return { kind: 'missing' }
  }
}

async function readHead(path: string, count: number): Promise<Uint8Array> {
  const handle = await open(path, 'r').catch(() => null)
  if (!handle) return new Uint8Array()
  try {
    const buffer = Buffer.alloc(count)
    const { bytesRead } = await handle.read(buffer, 0, count, 0)
    return buffer.subarray(0, bytesRead)
  } finally {
    await handle.close()
  }
}

/** The start-up files at the top of a folder, by their on-disk names: boot.ini, boot.scr, and extlinux/extlinux.conf. */
async function findStartUpFiles(lookup: (name: string) => Promise<Entry>): Promise<{ kind: StartUpFile['kind']; name: string; entry: Entry }[]> {
  const found: { kind: StartUpFile['kind']; name: string; entry: Entry }[] = []
  const candidates: [StartUpFile['kind'], string][] = [
    ['boot.ini', 'boot.ini'],
    ['boot.scr', 'boot.scr'],
    ['extlinux.conf', 'extlinux/extlinux.conf']
  ]
  for (const [kind, relative] of candidates) {
    const entry = await lookup(relative)
    if (entry.kind === 'missing') continue
    found.push({ kind, name: relative.includes('/') ? 'extlinux/extlinux.conf' : relative, entry })
  }
  return found
}

interface Checked {
  file: StartUpFile
  findings: Finding[]
  notChecked: NotChecked[]
  references: ReferenceReport[]
}

async function checkOne(
  kind: StartUpFile['kind'],
  displayName: string,
  entry: Entry,
  lookup: (name: string) => Promise<Entry>,
  scope: Scope
): Promise<Checked> {
  const fileReport: StartUpFile = { name: displayName, kind, bytes: 0, lineEndings: null, checked: false }
  const out: Checked = { file: fileReport, findings: [], notChecked: [], references: [] }
  if (entry.kind === 'link' || entry.kind === 'folder' || entry.kind === 'not-a-file') {
    const message =
      entry.kind === 'link'
        ? `${displayName} is a link, so it is not followed or checked.`
        : entry.kind === 'folder'
          ? `${displayName} is a folder, not a file.`
          : `${displayName} is not a plain file.`
    out.findings.push({ severity: entry.kind === 'folder' ? 'error' : 'note', file: displayName, line: null, message })
    return out
  }
  if (entry.kind !== 'file') return out

  fileReport.bytes = entry.size
  if (kind === 'boot.scr') {
    out.notChecked.push({ file: displayName, line: null, text: 'boot.scr is a compiled script (binary). It is listed but not checked.' })
    return out
  }
  if (entry.size > MAX_START_UP_BYTES) {
    out.findings.push({ severity: 'warning', file: displayName, line: null, message: 'This file is too large to be a start-up script, so it is not checked.' })
    return out
  }
  const bytes = await readFile(entry.path).catch(() => null)
  if (!bytes) {
    out.findings.push({ severity: 'error', file: displayName, line: null, message: "This file couldn't be read." })
    return out
  }
  fileReport.checked = true
  const text = bytes.includes(0) ? null : decode(bytes)
  fileReport.lineEndings = text === null ? null : lineEndingsOf(text).endings
  const parsed = parseStartUpText(kind, bytes, displayName)
  out.findings.push(...parsed.findings)
  out.notChecked.push(...parsed.notChecked)

  for (const ref of parsed.refs) {
    const target = await lookup(ref.name)
    const judged = judge(ref, target, scope)
    out.references.push({ ...ref, state: judged.state })
    if (judged.finding) out.findings.push(judged.finding)
  }
  return out
}

function assemble(scope: Scope, parts: Checked[], extra: Finding[] = []): StartUpReport {
  return {
    scope,
    files: parts.map((p) => p.file),
    references: parts.flatMap((p) => p.references),
    findings: [...parts.flatMap((p) => p.findings), ...extra],
    notChecked: parts.flatMap((p) => p.notChecked)
  }
}

/**
 * Checks the start-up files at the top of a folder: the card's start-up partition, or a folder the person chose.
 * Throws when the folder itself cannot be listed. Everything else is reported as a finding.
 */
export async function checkStartUpFolder(folder: string, scope: Scope, signal?: AbortSignal): Promise<StartUpReport> {
  const lookup = makeLookup(folder)
  const found = await findStartUpFiles(lookup)
  if (found.length === 0) {
    return assemble(scope, [], [
      {
        severity: 'warning',
        file: '',
        line: null,
        message:
          scope === 'card'
            ? 'There is no boot.ini, extlinux/extlinux.conf or boot.scr at the top of the card. A new card has none until a model is chosen, so this may be normal. A handheld with none of them cannot start.'
            : 'There is no boot.ini, extlinux/extlinux.conf or boot.scr in this folder.'
      }
    ])
  }
  const parts: Checked[] = []
  for (const item of found) {
    if (signal?.aborted) throw new Error('Stopped')
    parts.push(await checkOne(item.kind, item.name, item.entry, lookup, scope))
  }
  return assemble(scope, parts)
}

/** Checks one chosen file. Its references are looked for beside it (or, for extlinux in an extlinux folder, beside that folder). */
export async function checkStartUpFile(path: string): Promise<StartUpReport> {
  const name = basename(path)
  const lower = name.toLowerCase()
  const kind: StartUpFile['kind'] | null = lower.endsWith('.scr')
    ? 'boot.scr'
    : lower.endsWith('.conf')
      ? 'extlinux.conf'
      : lower.endsWith('.ini')
        ? 'boot.ini'
        : null
  if (!kind) {
    return assemble('folder', [], [
      { severity: 'warning', file: name, line: null, message: 'This does not look like a start-up file. Choose boot.ini, extlinux.conf or boot.scr.' }
    ])
  }
  let base = dirname(path)
  if (kind === 'extlinux.conf' && basename(base).toLowerCase() === 'extlinux') base = dirname(base)
  const lookup = makeLookup(base)
  const info = await lstat(path)
  const entry: Entry = info.isSymbolicLink()
    ? { kind: 'link' }
    : info.isDirectory()
      ? { kind: 'folder' }
      : info.isFile()
        ? { kind: 'file', size: info.size, head: new Uint8Array(), path }
        : { kind: 'not-a-file' }
  return assemble('folder', [await checkOne(kind, name, entry, lookup, 'folder')])
}
