/*
 * Help bundle (issue #77). Gathers a short list of technical details from the card, cleans the text, and packs the
 * files the person ticks into one zip on their computer. Nothing is sent anywhere.
 *
 * Allow list only: the card report the app already makes, the partition list (in that report), the names and hashes
 * of the start-up files boot.ini loads, boot.ini itself, and the cleaned logs. Nothing else is read into the bundle,
 * so games, BIOS files, saves, Wi-Fi key files and network folders can't get in.
 *
 * Reading only. The card is never changed. Every problem is kept as a plain sentence, and is written after all the
 * reading is done.
 */
import { createHash } from 'node:crypto'
import { lstat, open, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import * as yazl from 'yazl'
import { startUpNames } from './black-screen'
import { logText, readLogs, redact } from './logs'
import { reportText } from './report-text'
import { findBootPartition, scanCard } from './scan'
import type { CardReport, Drive } from './types'

/** Largest boot.ini we include. Real files are a few hundred bytes. */
export const MAX_INI_BYTES = 64 * 1024
/** Largest start-up file we hash. Kernel images are a few MB. */
export const MAX_HASH_BYTES = 64 * 1024 * 1024
/** All the log text together. Each log is already cut to 200 KB by logs.ts. */
export const MAX_LOG_TOTAL_BYTES = 2 * 1024 * 1024
/** Shown in place of any line that was left out. */
export const DROP_MARK = '[line left out: it may hold a private detail]'

/** A line with any of these words is left out whole, because a cleaned copy can't be trusted. */
const RISKY =
  /wi-?fi|wlan|wpa|ssid|psk|passw|passphrase|\bpwd\b|token|cheevos|serial|secret|api[_-]?key|\bkeys?\s*[=:]|\b(?:sn|s\/n)\s*[=:#]|user[ _-]?name|\buser\s*[=:]|e-?mail|@|\bmac\b|mac[_ -]?address|\bip\b|ipv[46]|hostname|authori[sz]|cookie|bearer/i
/** A line that ends with "=" or ":", or with a key name as a word of its own, has its value on the next line. */
const ENDS_IN_KEY = /(?:[=:]\s*|(?:^|[\s"'_])(?:password|passwd|psk|token|secret|key|serial|cheevos\w*|username)\s*)$/i
/** A long run of letters and digits left after cleaning may be a key. Left out to be safe. */
const LONG_MIXED = /(?=[A-Za-z0-9_+/=-]*\d)(?=[A-Za-z0-9_+/=-]*[A-Za-z])[A-Za-z0-9_+/=-]{32,}/

export interface CleanResult {
  text: string
  /** How many lines were left out whole. */
  dropped: number
}

/** Cleans text line by line. Lines with a private word are left out whole; others have details removed. */
export function cleanLines(text: string): CleanResult {
  const out: string[] = []
  let dropped = 0
  let dropNext = false
  for (const line of text.split('\n')) {
    if (dropNext) {
      dropNext = false
      if (line.trim() !== '') {
        out.push(DROP_MARK)
        dropped++
        continue
      }
    }
    if (RISKY.test(line)) {
      out.push(DROP_MARK)
      dropped++
      if (ENDS_IN_KEY.test(line.trimEnd())) dropNext = true
      continue
    }
    const cleaned = redact(line)
    if (LONG_MIXED.test(cleaned)) {
      out.push(DROP_MARK)
      dropped++
      continue
    }
    out.push(cleaned)
  }
  return { text: out.join('\n'), dropped }
}

/** Names in a folder. Empty when it can't be listed. Names only: nothing here follows a link. */
async function entryNames(folder: string): Promise<string[]> {
  return readdir(folder).catch(() => [])
}

export interface BundleFile {
  /** Stable id the window uses to refer to the file. Never a path. */
  id: string
  /** A plain label for the review list. */
  label: string
  /** Path inside the zip, with "/" between parts. */
  name: string
  text: string
}

export interface BundleGather {
  files: BundleFile[]
  /** Plain sentences about anything that could not be read or was left out. Written after all reading. */
  notes: string[]
}

/** Reads a boot.ini the way the app reads it: exactly one file at the top of the start-up partition. */
async function readBootIni(bootFolder: string): Promise<{ status: 'ok'; text: string } | { status: 'missing' | 'problem'; reason: string }> {
  const name = (await entryNames(bootFolder)).find((n) => n.toLowerCase() === 'boot.ini')
  if (!name) return { status: 'missing', reason: 'No boot.ini was found on the start-up partition.' }
  const info = await lstat(join(bootFolder, name)).catch(() => null)
  if (!info || !info.isFile()) return { status: 'problem', reason: 'boot.ini could not be read, so it is left out.' }
  if (info.size > MAX_INI_BYTES) return { status: 'problem', reason: 'boot.ini is bigger than 64 KB, so it is left out.' }
  const handle = await open(join(bootFolder, name), 'r').catch(() => null)
  if (!handle) return { status: 'problem', reason: 'boot.ini could not be read, so it is left out.' }
  try {
    const bytes = Buffer.alloc(info.size)
    const { bytesRead } = await handle.read(bytes, 0, info.size, 0)
    const body = bytes.subarray(0, bytesRead)
    if (body.includes(0)) return { status: 'problem', reason: 'boot.ini is not text, so it is left out.' }
    try {
      return { status: 'ok', text: new TextDecoder('utf-8', { fatal: true }).decode(body) }
    } catch {
      return { status: 'problem', reason: 'boot.ini is not text, so it is left out.' }
    }
  } finally {
    await handle.close().catch(() => {})
  }
}

/** The SHA-256 of a regular file that is not a link, or a plain reason it can't be given. */
async function hashFile(path: string): Promise<{ sha256: string; size: number } | { problem: string }> {
  const info = await lstat(path).catch(() => null)
  if (!info || !info.isFile()) return { problem: 'could not be read' }
  if (info.size > MAX_HASH_BYTES) return { problem: 'is too big to check' }
  const handle = await open(path, 'r').catch(() => null)
  if (!handle) return { problem: 'could not be read' }
  try {
    const hash = createHash('sha256')
    const chunk = Buffer.alloc(1024 * 1024)
    let pos = 0
    while (pos < info.size) {
      const { bytesRead } = await handle.read(chunk, 0, Math.min(chunk.length, info.size - pos), pos)
      if (bytesRead === 0) return { problem: 'could not be read' }
      hash.update(chunk.subarray(0, bytesRead))
      pos += bytesRead
    }
    return { sha256: hash.digest('hex'), size: info.size }
  } catch {
    return { problem: 'could not be read' }
  } finally {
    await handle.close().catch(() => {})
  }
}

const MAX_INCLUDE = 500

/** Checks what the window sent for a save. Only a short token and a list of ids are allowed. Null when anything is off. */
export function parseSaveRequest(args: unknown): { token: string; include: string[] } | null {
  if (typeof args !== 'object' || args === null) return null
  const { token, include } = args as { token?: unknown; include?: unknown }
  if (typeof token !== 'string' || token.length > 64 || !Array.isArray(include)) return null
  if (include.length > MAX_INCLUDE || !include.every((id) => typeof id === 'string' && id.length <= 64)) return null
  return { token, include: [...new Set(include as string[])] }
}

/** A computer-side description with no host name and no user name. */
export function osText(platform: string, release: string): string {
  return `${platform} ${release}`.replace(/[^A-Za-z0-9 ._()+-]/g, '?').slice(0, 80)
}

/**
 * Collects everything the bundle may hold. Only reads, and builds the notes last, after every read is done.
 * `appVersion` and `computer` come from the caller and are only used as plain text.
 */
export async function gatherBundle(
  drive: Drive,
  info: { appVersion: string; computer: string; now: Date; checkOutput?: string | null; crashNotes?: string | null }
): Promise<BundleGather> {
  const notes: string[] = []
  const files: BundleFile[] = []

  let report: CardReport
  try {
    report = await scanCard(drive)
  } catch {
    throw new Error('The card report could not be made.')
  }
  notes.push(...report.notes)

  // Start-up partition: boot.ini, and the start-up files it loads.
  const boot = await findBootPartition(drive)
  if (!boot?.mountPath) {
    notes.push('The start-up partition could not be read on this computer, so boot.ini and the start-up files are not included.')
  } else {
    const ini = await readBootIni(boot.mountPath)
    if (ini.status === 'ok') {
      const cleaned = cleanLines(ini.text)
      files.push({ id: 'boot-ini', label: 'boot.ini (start-up settings)', name: 'start-up/boot.ini.txt', text: cleaned.text })
      if (cleaned.dropped > 0) notes.push(`${cleaned.dropped} line(s) of boot.ini were left out because they may hold a private detail.`)
      const rows: string[] = ['Start-up files named in boot.ini: name, SHA-256 and size.']
      for (const name of startUpNames(ini.text)) {
        if (name.includes('/')) {
          notes.push('A start-up file in a folder is not included.')
          continue
        }
        const hashed = await hashFile(join(boot.mountPath, name))
        if ('problem' in hashed) {
          rows.push(`${name}: ${hashed.problem}`)
          notes.push(`A start-up file named in boot.ini ${hashed.problem}.`)
        } else rows.push(`${name}  ${hashed.sha256}  ${hashed.size} bytes`)
      }
      files.push({ id: 'start-up-files', label: 'Start-up file names and hashes', name: 'start-up/files.txt', text: rows.join('\n') + '\n' })
    } else {
      notes.push(ini.reason)
    }
  }

  // Logs: each one is cleaned, cut and listed on its own, so each can be unticked.
  const logs = await readLogs(drive)
  notes.push(...logs.notes)
  let total = 0
  let skipped = 0
  let index = 0
  for (const log of logs.logs) {
    index++
    const raw = logText([log])
    // A replacement character means some bytes were not text. Such a log is left out rather than shared half-read.
    if (raw.includes('\uFFFD')) {
      notes.push(`The ${log.name} log has bytes that are not text, so it is left out.`)
      continue
    }
    const cleaned = cleanLines(raw)
    const size = Buffer.byteLength(cleaned.text, 'utf8')
    if (total + size > MAX_LOG_TOTAL_BYTES) {
      skipped++
      continue
    }
    total += size
    files.push({
      id: `log-${index}`,
      label: `Log: ${log.name}, ${log.fileName}`.replace(/[^\x20-\x7e]/g, '?').slice(0, 120),
      name: `logs/log-${String(index).padStart(2, '0')}.txt`,
      text: cleaned.text
    })
    if (cleaned.dropped > 0) notes.push(`${cleaned.dropped} line(s) of a log were left out because they may hold a private detail.`)
  }
  if (skipped > 0) notes.push(`${skipped} log(s) were left out to keep the file small.`)

  // The last check for errors, as the checker printed it. Cleaned the same way as the logs.
  if (info.checkOutput) {
    const cleaned = cleanLines(info.checkOutput)
    files.push({ id: 'card-check', label: 'Last check for errors: full output', name: 'card/last-check.txt', text: cleaned.text })
    if (cleaned.dropped > 0) notes.push(`${cleaned.dropped} line(s) of the last check were left out because they may hold a private detail.`)
  }

  // Crash notes kept on this computer (#337). Cleaned again here; they hold no card, game or person names.
  if (info.crashNotes) {
    const cleaned = cleanLines(info.crashNotes)
    files.push({ id: 'crash-notes', label: 'Crash notes kept on this computer', name: 'app/crash-notes.txt', text: cleaned.text })
    if (cleaned.dropped > 0) notes.push(`${cleaned.dropped} line(s) of the crash notes were left out because they may hold a private detail.`)
  }

  // The summary is written last, so it holds every note.
  const summary = [
    `RK3326 Studio help bundle, made ${info.now.toISOString()}`,
    '',
    reportText(report, { appVersion: info.appVersion, computer: info.computer, cardSize: drive.size }).trimEnd(),
    '',
    'Files in this bundle: the card report above, boot.ini, start-up file names and hashes, cleaned logs, and crash notes kept on this computer.',
    'Nothing else from the card is included. No games, BIOS files, saves or Wi-Fi key files.',
    'Cleaning is automatic and can miss things. Read every file before you post it.',
    ...(notes.length > 0 ? ['', 'What could not be read or was left out:', ...notes.map((n) => `- ${n}`)] : [])
  ]
  files.unshift({ id: 'summary', label: 'Summary to paste (card report and notes)', name: 'summary.txt', text: summary.join('\n') + '\n' })
  return { files, notes }
}

/** Packs files into one zip, held in memory. Entry names are always "/" separated. */
export function bundleZip(files: { name: string; text: string }[], now: Date): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const zip = new yazl.ZipFile()
    const chunks: Buffer[] = []
    zip.outputStream.on('data', (chunk: Buffer) => chunks.push(chunk))
    zip.outputStream.on('end', () => resolve(Buffer.concat(chunks)))
    zip.outputStream.on('error', reject)
    for (const file of files) zip.addBuffer(Buffer.from(file.text, 'utf8'), file.name, { compress: true, mtime: now })
    zip.end()
  })
}
