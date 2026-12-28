import { createHash } from 'node:crypto'
import { constants as fsConstants, type Dirent, type Stats } from 'node:fs'
import { lstat, open, readdir, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import rulesData from '../../data/log-rules.json'
import { findBootPartition, findGamesPartition, gamesPartitions } from './scan'
import type { Drive, LogFile, LogFinding, LogLevel, LogLine, LogPlace, LogReport, Partition } from './types'

/** Only the newest part of each log is read. */
const TAIL_BYTES = 256 * 1024
/** Files up to this size get true line numbers, from a count of every newline. Bigger ones number from 1. */
const COUNT_LIMIT = 20 * 1024 * 1024
const MAX_LINES = 2000
const MAX_LINE_CHARS = 2000
const MAX_FILES = 200
/** Line numbers kept per finding. */
const FINDING_LINES = 20
/** Most distinct captured names shown in one finding. */
const MAX_CAPTURES = 3
/** Most bytes of text that readLogs or logText hand on. */
const SHARE_BUDGET = 200 * 1024
const SHARE_NOTE = 'Some older lines were left out to keep this under 200 KB.'
const SYSTEM_NOTE =
  "The menu's and RetroArch's own logs are on a part of the card this computer can't open, and RetroArch keeps a log only when it is turned on."

/** One entry of data/log-rules.json. See docs/adding-log-rules.md. */
interface RuleDef {
  id: string
  pattern: string
  title: string
  meaning: string
  fixes: string[]
  goTo: LogFinding['goTo']
  where?: LogPlace[]
}

interface CompiledRule extends RuleDef {
  re: RegExp
  wantsCapture: boolean
}

const RULES: CompiledRule[] = (rulesData.rules as unknown as RuleDef[]).map((rule) => ({
  ...rule,
  re: new RegExp(rule.pattern, 'i'),
  wantsCapture: rule.meaning.includes('{1')
}))

/** A line that is a bash trace (set -x) only shows what was run. It is never a problem by itself. */
const TRACE_LINE = /^\s*\++\s/
/** Phrases that say there were no problems. Taken out before looking for problem words. */
const NOT_PROBLEM =
  /\b0 (?:errors?|failures?|failed|warnings?)\b|\bno (?:errors?|failures?|warnings?)\b|\bwithout (?:any )?(?:errors?|failures?|warnings?)\b|\b(?:errors?|failures?|failed|warnings?)(?:\(s\))?\s*[:=]\s*0(?![\d.])|\berror\(s\)\s*[:=]?\s*0(?!\d)/gi
const ERROR_WORDS =
  /\b(?:errors?|fatal|failed|failures?|cannot|can't|could\s+not|not\s+found|no\s+such\s+file|denied|segfault|segmentation\s+fault|panic|traceback|abort)\b/i
const WARNING_WORDS = /\b(?:warnings?|warn|deprecated)\b/i

/** Escape codes for colour and cursor control, and other escape sequences. */
const TERMINAL_CODES = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g
/** Control characters, including carriage returns. Tabs are kept. */
const CONTROL = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g

const TEXT = new TextDecoder('utf-8')
const ENCODER = new TextEncoder()

/** Identifies one log that has been found, before it is read. */
interface Candidate {
  abs: string
  place: LogPlace
  name: string
  /** Stable id: place, partition index and the path inside the partition. */
  id: string
  /** Path inside the partition, with "/" separators. */
  rel: string
}

/** Reads the logs that this computer can reach on the card. Never changes anything. */
export async function readLogs(drive: Drive): Promise<LogReport> {
  const notes: string[] = []
  const candidates: Candidate[] = []
  const boot = await findBootPartition(drive)
  let games = gamesPartitions(drive)
  if (games.length === 0) {
    const found = await findGamesPartition(drive)
    if (found) games = [found]
  }
  const keyOf = (p: Partition) => `p${drive.partitions.indexOf(p)}`

  if (boot?.mountPath) await collectStartUp(boot.mountPath, keyOf(boot), candidates)
  for (const p of games) if (p.mountPath) await collectGames(p.mountPath, keyOf(p), candidates)

  let systemFound = false
  for (const p of drive.partitions) {
    if (!p.mountPath || p === boot || games.includes(p)) continue
    if (await collectSystem(p.mountPath, keyOf(p), candidates)) systemFound = true
  }
  if (!systemFound && drive.partitions.some((p) => !p.mountPath && p !== boot && !games.includes(p))) {
    notes.push(SYSTEM_NOTE)
  }

  const sized: { c: Candidate; st: Stats }[] = []
  for (const c of candidates) {
    const st = await lstat(c.abs).catch(() => null)
    if (st?.isFile()) sized.push({ c, st })
  }
  sized.sort((a, b) => b.st.mtimeMs - a.st.mtimeMs || (a.c.id < b.c.id ? -1 : 1))
  if (sized.length > MAX_FILES) {
    notes.push(`Only the newest ${MAX_FILES} log files were read.`)
    sized.length = MAX_FILES
  }

  const logs: LogFile[] = []
  for (const { c } of sized) {
    const log = await readLogAt(c.abs, { id: c.id, name: c.name, fileName: fileNameOf(c.rel), place: c.place })
    // Said out loud, so a log that could not be read is never taken for one that is empty or fine.
    if (log) logs.push(log)
    else notes.push(`A ${c.name} log could not be read, so it is left out.`)
  }
  logs.sort((a, b) => (b.modified ?? 0) - (a.modified ?? 0) || (a.id < b.id ? -1 : 1))
  if (logs.length === 0) notes.push('No logs were found on this card.')
  return { logs, notes }
}

/** Reads one log the person chose on their computer. Null when it isn't readable text. */
export async function readLogFile(path: string): Promise<LogFile | null> {
  const st = await lstat(path).catch(() => null)
  if (!st || !st.isFile()) return null
  const fileName = fileNameOf(path)
  const id = `computer/${createHash('sha256').update(path).digest('hex').slice(0, 16)}`
  return readLogAt(path, { id, name: fileName, fileName, place: 'computer' })
}

/** Text to share, with passwords, network names, addresses and account names removed. */
export function logText(logs: LogFile[]): string {
  const blocks = logs.map((log) => {
    const header = [
      `${redact(log.name)}: ${redact(log.fileName)}`,
      `Last changed: ${log.modified === null ? 'unknown' : new Date(log.modified).toISOString()}`,
      `Size: ${sizeText(log.size)}${log.cut ? ' (only the newest part is shown)' : ''}`,
      `Errors: ${log.errors}, warnings: ${log.warnings}`
    ]
    for (const f of log.findings) {
      header.push(`Problem found: ${redact(f.title)} (${f.count} ${f.count === 1 ? 'line' : 'lines'}, ${f.lines.join(', ')}${f.count > f.lines.length ? ', ...' : ''})`)
      header.push(`  ${redact(f.meaning)}`)
    }
    return {
      modified: log.modified ?? 0,
      header: header.join('\n'),
      lines: log.lines.map((l) => `${l.n}: ${redact(l.text)}`)
    }
  })

  // Lines are cut from the oldest log first, then that log's heading, until everything fits.
  const sizes = blocks.map((b) => ({
    headerBytes: bytes(b.header) + 2,
    lineBytes: b.lines.map((l) => bytes(l) + 1),
    from: 0,
    headerKept: true
  }))
  let total = sizes.reduce((sum, s) => sum + s.headerBytes + s.lineBytes.reduce((a, c) => a + c, 0), 0)
  const target = SHARE_BUDGET - bytes(SHARE_NOTE) - 2
  let cut = false
  if (total > target) {
    cut = true
    const oldestFirst = blocks.map((_, i) => i).sort((a, b) => blocks[a]!.modified - blocks[b]!.modified)
    for (const i of oldestFirst) {
      const s = sizes[i]!
      while (total > target && s.from < s.lineBytes.length) {
        total -= s.lineBytes[s.from]!
        s.from++
      }
      if (total > target && s.headerKept) {
        total -= s.headerBytes
        s.headerKept = false
      }
      if (total <= target) break
    }
  }

  const parts: string[] = []
  if (cut) parts.push(SHARE_NOTE)
  blocks.forEach((b, i) => {
    const s = sizes[i]!
    if (s.headerKept) parts.push(b.header)
    const kept = b.lines.slice(s.from)
    if (kept.length > 0) parts.push(kept.join('\n'))
    else if (s.from > 0) parts.push('(Older lines were left out.)')
  })
  return parts.length === 0 ? '' : parts.join('\n\n') + '\n'
}

// ---------------------------------------------------------------- finding the logs

async function collectStartUp(mount: string, key: string, out: Candidate[]) {
  for (const name of await filesIn(mount, (n) => /\.log$/i.test(n) || /^fsck_out\./i.test(n))) {
    out.push(candidate(mount, 'start-up', key, name, 'Card check'))
  }
}

async function collectGames(mount: string, key: string, out: Candidate[]) {
  const backup = await findChild(mount, 'backup', 'dir')
  if (backup) {
    for (const [wanted, name] of [
      ['arkosbackup.log', 'Settings backup'],
      ['lastarkosrestore.log', 'Settings restore']
    ] as const) {
      const real = await findChild(join(mount, backup), wanted, 'file')
      if (real) out.push(candidate(mount, 'games', key, `${backup}/${real}`, name))
    }
  }
  const battery = await findChild(mount, 'battery_data', 'dir')
  if (battery) {
    for (const name of await filesIn(join(mount, battery), (n) => n.toLowerCase().endsWith('.log'))) {
      out.push(candidate(mount, 'games', key, `${battery}/${name}`, 'Battery'))
    }
  }
  const ports = await findChild(mount, 'ports', 'dir')
  if (ports) {
    const portsDir = join(mount, ports)
    for (const entry of await entriesOf(portsDir)) {
      if (!entry.isDirectory()) continue
      for (const name of await filesIn(join(portsDir, entry.name), isPortLog)) {
        out.push(candidate(mount, 'games', key, `${ports}/${entry.name}/${name}`, entry.name))
      }
    }
  }
}

/** True when the partition holds the handheld's home folder. Returns false when it isn't the system partition. */
async function collectSystem(mount: string, key: string, out: Candidate[]): Promise<boolean> {
  const home = await findChild(mount, 'home', 'dir')
  if (!home) return false
  const ark = await findChild(join(mount, home), 'ark', 'dir')
  if (!ark) return false
  const arkDir = join(mount, home, ark)
  const arkRel = `${home}/${ark}`

  const es = await findChild(arkDir, '.emulationstation', 'dir')
  if (es) {
    for (const wanted of ['es_log.txt', 'es_log.txt.bak']) {
      const real = await findChild(join(arkDir, es), wanted, 'file')
      if (real) out.push(candidate(mount, 'system', key, `${arkRel}/${es}/${real}`, 'Menu'))
    }
  }
  const config = await findChild(arkDir, '.config', 'dir')
  if (config) {
    const configDir = join(arkDir, config)
    for (const retro of ['retroarch', 'retroarch32']) {
      const dir = await findChild(configDir, retro, 'dir')
      if (!dir) continue
      const logs = await findChild(join(configDir, dir), 'logs', 'dir')
      if (!logs) continue
      for (const name of await filesIn(join(configDir, dir, logs), () => true)) {
        out.push(candidate(mount, 'system', key, `${arkRel}/${config}/${dir}/${logs}/${name}`, 'RetroArch'))
      }
    }
    const savesync = await findChild(configDir, 'savesync.log', 'file')
    if (savesync) out.push(candidate(mount, 'system', key, `${arkRel}/${config}/${savesync}`, 'Save sync'))
  }
  for (const name of await filesIn(arkDir, (n) => n.toLowerCase().endsWith('.log'))) {
    out.push(candidate(mount, 'system', key, `${arkRel}/${name}`, 'Home log'))
  }
  return true
}

function candidate(mount: string, place: LogPlace, key: string, rel: string, name: string): Candidate {
  return { abs: join(mount, ...rel.split('/')), place, name, id: `${place}/${key}/${rel}`, rel }
}

function isPortLog(name: string): boolean {
  const lower = name.toLowerCase()
  return lower.endsWith('.log') || lower === 'log.txt' || lower === 'update_log.txt' || lower.endsWith('_log.txt')
}

/** The entries of a folder, or none when it can't be listed. Symbolic links come back as links, never followed. */
async function entriesOf(dir: string): Promise<Dirent[]> {
  return readdir(dir, { withFileTypes: true }).catch(() => [])
}

/** Names of the regular files directly in a folder that pass the test. */
async function filesIn(dir: string, keep: (name: string) => boolean): Promise<string[]> {
  const names: string[] = []
  for (const entry of await entriesOf(dir)) if (entry.isFile() && keep(entry.name)) names.push(entry.name)
  return names
}

/** The real name of a folder or file whose name matches without regard to case. Links and the wrong kind are refused. */
async function findChild(dir: string, wanted: string, kind: 'dir' | 'file'): Promise<string | null> {
  const want = wanted.toLowerCase()
  for (const entry of await entriesOf(dir)) {
    if (entry.name.toLowerCase() !== want) continue
    return kind === 'dir' ? (entry.isDirectory() ? entry.name : null) : entry.isFile() ? entry.name : null
  }
  return null
}

function fileNameOf(path: string): string {
  return path.split(/[\\/]/).pop() || path
}

// ---------------------------------------------------------------- reading one log

interface ReadMeta {
  id: string
  name: string
  fileName: string
  place: LogPlace
}

/** Reads the newest part of one file. Refuses links, folders, binary files and anything that changes while it is read. */
async function readLogAt(abs: string, meta: ReadMeta): Promise<LogFile | null> {
  const before = await lstat(abs).catch(() => null)
  if (!before || !before.isFile()) return null
  let handle: FileHandle | null = null
  try {
    handle = await open(abs, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0))
    const info = await handle.stat()
    if (!info.isFile() || info.ino !== before.ino || info.dev !== before.dev) return null
    return await readHandle(handle, info.size, info.mtimeMs, meta)
  } catch {
    return null
  } finally {
    await handle?.close().catch(() => {})
  }
}

async function readHandle(handle: FileHandle, size: number, mtimeMs: number, meta: ReadMeta): Promise<LogFile | null> {
  const tailStart = Math.max(0, size - TAIL_BYTES)
  // One extra byte before the tail tells whether the tail starts at a line start.
  const from = tailStart > 0 ? tailStart - 1 : 0
  const buf = await readRange(handle, from, size - from)
  if (buf.length !== size - from) return null
  if (buf.includes(0)) return null

  let content: Buffer = buf
  if (tailStart > 0) {
    content = buf.subarray(1)
    if (buf[0] !== 0x0a) {
      const nl = content.indexOf(0x0a)
      content = nl < 0 ? content.subarray(content.length) : content.subarray(nl + 1)
    }
  }
  let parts = TEXT.decode(content).split('\n')
  if (parts.length > 0 && parts[parts.length - 1] === '') parts.pop()
  const cut = tailStart > 0 || parts.length > MAX_LINES
  if (parts.length > MAX_LINES) parts = parts.slice(-MAX_LINES)

  const total = size <= COUNT_LIMIT ? await countLines(handle, size, buf[buf.length - 1]) : null
  const lines: LogLine[] = parts.map((raw, i) => ({
    n: total === null ? i + 1 : total - parts.length + 1 + i,
    text: cleanLine(raw),
    level: null
  }))
  const { errors, warnings, findings } = analyse(lines, meta.place)
  return {
    id: meta.id,
    name: meta.name,
    fileName: meta.fileName,
    place: meta.place,
    modified: mtimeMs,
    size,
    lines,
    cut,
    errors,
    warnings,
    findings
  }
}

async function readRange(handle: FileHandle, start: number, length: number): Promise<Buffer> {
  const buf = Buffer.alloc(length)
  let got = 0
  while (got < length) {
    const { bytesRead } = await handle.read(buf, got, length - got, start + got)
    if (bytesRead === 0) break
    got += bytesRead
  }
  return got === length ? buf : buf.subarray(0, got)
}

/** Counts the lines in the whole file, in pieces, so a big file never sits in memory. */
async function countLines(handle: FileHandle, size: number, lastByte: number | undefined): Promise<number> {
  const chunk = Buffer.alloc(1024 * 1024)
  let count = 0
  let pos = 0
  while (pos < size) {
    const { bytesRead } = await handle.read(chunk, 0, Math.min(chunk.length, size - pos), pos)
    if (bytesRead === 0) break
    for (let i = 0; i < bytesRead; i++) if (chunk[i] === 0x0a) count++
    pos += bytesRead
  }
  return count + (size > 0 && lastByte !== 0x0a ? 1 : 0)
}

/** Removes escape codes and control characters, and cuts the line to a sane length. */
function cleanLine(raw: string): string {
  let text = raw.replace(TERMINAL_CODES, '').replace(CONTROL, '')
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
  return text.length > MAX_LINE_CHARS ? text.slice(0, MAX_LINE_CHARS) : text
}

// ---------------------------------------------------------------- levels and findings

function levelOf(text: string): LogLevel | null {
  const checked = text.replace(NOT_PROBLEM, ' ')
  if (ERROR_WORDS.test(checked)) return 'error'
  if (WARNING_WORDS.test(checked)) return 'warning'
  return null
}

interface Hit {
  lines: number[]
  count: number
  captures: string[]
}

/** Sets each line's level and works out the findings for one log. */
function analyse(lines: LogLine[], place: LogPlace) {
  const hits = new Map<CompiledRule, Hit>()
  for (const line of lines) {
    if (TRACE_LINE.test(line.text)) continue
    line.level = levelOf(line.text)
    for (const rule of RULES) {
      // A log the person chose on this computer gets every rule.
      if (rule.where && place !== 'computer' && !rule.where.includes(place)) continue
      const m = rule.re.exec(line.text)
      if (!m) continue
      if (!line.level) line.level = 'warning'
      let hit = hits.get(rule)
      if (!hit) {
        hit = { lines: [], count: 0, captures: [] }
        hits.set(rule, hit)
      }
      hit.count++
      hit.lines.push(line.n)
      const captured = m[1]
      if (rule.wantsCapture && captured && hit.captures.length < MAX_CAPTURES && !hit.captures.includes(captured)) {
        hit.captures.push(captured)
      }
    }
  }

  const findings: LogFinding[] = []
  for (const rule of RULES) {
    const hit = hits.get(rule)
    if (!hit) continue
    findings.push({
      ruleId: rule.id,
      title: rule.title,
      meaning: fillMeaning(rule.meaning, hit.captures),
      fixes: [...rule.fixes],
      goTo: rule.goTo,
      lines: hit.lines.slice(-FINDING_LINES),
      count: hit.count
    })
  }
  let errors = 0
  let warnings = 0
  for (const line of lines) {
    if (line.level === 'error') errors++
    else if (line.level === 'warning') warnings++
  }
  return { errors, warnings, findings }
}

/** Puts captured text into {1|fallback}. */
function fillMeaning(meaning: string, captures: string[]): string {
  return meaning.replace(/\{1(?:\|([^}]*))?\}/g, (_all, fallback: string | undefined) =>
    captures.length > 0 ? captures.join(', ') : (fallback ?? 'a file it needs')
  )
}

// ---------------------------------------------------------------- sharing

/** Removes names, network details, keys and account names. Used on every line before text is shared. */
export function redact(text: string): string {
  return text
    // Settings backups list one file per Wi-Fi network, named after the network.
    .replace(/(system-connections[\\/]+)[^\\/\r\n]+/gi, '$1[removed]')
    // Network names and passwords can hold spaces, so everything after them goes.
    .replace(/(?<![A-Za-z0-9])(psk|ssid|passwd|password|passphrase)(\s*[=:]\s*)(?!["'])[^\r\n]+/gi, '$1$2[removed]')
    .replace(/(?<![A-Za-z0-9])authorization\s*:[^\r\n]*/gi, 'Authorization: [removed]')
    .replace(/(?<![A-Za-z0-9])(?:set-)?cookie\s*:[^\r\n]*/gi, 'Cookie: [removed]')
    .replace(/(?<![A-Za-z0-9])bearer\s+[\w.~+/=-]+/gi, 'Bearer [removed]')
    // Lookbehind rather than \b, so names such as CHEEVOS_PASSWORD or wifi_psk are caught too.
    .replace(
      /(?<![A-Za-z0-9])(psk|passwd|password|pwd|passphrase|ssid|wpa[\w-]*|token|secret|api[_-]?key|access[_-]?key|private[_-]?key|session[_-]?id|key|cheevos[\w]*|username|user[_-]?name|serial(?:[_ -]?(?:no|num|number))?|s\/n)(\s*[=:#]\s*)("[^"\r\n]*"|'[^'\r\n]*'|[^\s,;&"']+)/gi,
      '$1$2[removed]'
    )
    .replace(/\beyJ[\w-]{5,}\.[\w-]{5,}\.[\w-]{5,}/g, '[removed]')
    .replace(/\b[0-9a-f]{32,}\b/gi, '[removed]')
    // Starts only at the beginning of a word, so a long line isn't searched again from every letter.
    .replace(/(?<![\w.%+-])[\w.%+-]+@[\w-]+(?:\.[\w-]+)+/g, '[removed]')
    .replace(/\b(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}\b/gi, '[removed]')
    .replace(/\b(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}\b/gi, '[removed]')
    .replace(
      /(?<![\w:])(?:[0-9a-f]{1,4}:){1,7}:[0-9a-f]{0,4}(?::[0-9a-f]{1,4})*(?![\w:])|(?<![\w:]):{2}[0-9a-f]{1,4}(?::[0-9a-f]{0,4})*(?![\w:])/gi,
      '[removed]'
    )
    .replace(/\b(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\b/g, (all, ...rest: string[]) =>
      rest.slice(0, 4).every((p) => Number(p) <= 255) ? '[removed]' : all
    )
    .replace(/(\/home\/|\/Users\/)([^/\s"'\\:]+)/g, (all, prefix: string, name: string) =>
      keepName(name) ? all : `${prefix}[removed]`
    )
    .replace(/([A-Za-z]:[\\/]+Users[\\/]+)([^\\/\r\n"':]+)/gi, (all, prefix: string, name: string) =>
      keepName(name) ? all : `${prefix}[removed]`
    )
}

/** Folder names that say nothing about a person. */
function keepName(name: string): boolean {
  return name === 'ark' || name === 'root'
}

function bytes(text: string): number {
  return ENCODER.encode(text).length
}

function sizeText(size: number): string {
  if (size < 1024) return `${size} bytes`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / (1024 * 1024)).toFixed(1)} MB`
}
