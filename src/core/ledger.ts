import { createHash, randomBytes } from 'node:crypto'
import type { Stats } from 'node:fs'
import { lstat, mkdir, open, readFile, rename, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { checkDrive } from './safety'
import { gamesPartitions } from './scan'
import type { Drive } from './types'

/*
 * The repair ledger: a plain text record of every repair and change the app makes to a card.
 *
 *   On the card:    <first games partition>/rk3326-studio/repairs.txt
 *   On the computer: <vault>/<card name> <card id>/repairs.txt
 *
 * The card id is written in the heading of the card's file. It names the computer folder, so two cards with the
 * same name never share a ledger. Only ever appended to. Every write goes to a temporary file first, is read back,
 * and is renamed over the old file only when the old file is still exactly what was read.
 */

export type LedgerAction =
  | 'patch'
  | 'repair'
  | 'set-aside'
  | 'undo'
  | 'cheats'
  | 'helper'
  | 'settings'
  | 'backgrounds'
  | 'new-card'
  | 'copy'
  | 'import'
  | 'unpack'
  | 'add'
  | 'speed-test'
  | 'replace-sound'
  | 'saves'
  | 'free'
  | 'collections'
  | 'cleanup'
  | 'game-notes'

export interface LedgerItem {
  name: string
  /** When set, the item is a game and shows as "Game: name (console)". */
  console?: string
  from?: string
  to?: string
}

export interface LedgerEntry {
  when: Date
  action: LedgerAction
  title: string
  items: LedgerItem[]
  reason?: string
  /** 'not-checked': written, but the read-back was skipped. It is never shown as done or verified. */
  result: 'done' | 'partly' | 'failed' | 'not-checked'
  undo?: string
  appVersion: string
}

export interface LedgerWriteResult {
  card: boolean
  computer: boolean
}

export interface LedgerReadResult {
  text: string
  entries: number
  source: 'card' | 'computer'
  differs: boolean
  notes: string[]
}

const FOLDER = 'rk3326-studio'
const FILE = 'repairs.txt'
const MAX_BYTES = 2 * 1024 * 1024
/** Larger files are not read at all. Such a copy is treated as unavailable. */
const MAX_READ_BYTES = 16 * 1024 * 1024
const MAX_ITEMS = 200
const MAX_TITLE = 200
const MAX_NAME = 200
const MAX_VALUE = 300
const MAX_REASON = 600
const MAX_UNDO = 300
const MAX_VERSION = 40
const MAX_CONSOLE = 40
const CRLF = '\r\n'
const BOM = Buffer.from([0xef, 0xbb, 0xbf])
const EMPTY = Buffer.alloc(0)

const ACTION_LABELS: Record<LedgerAction, string> = {
  patch: 'Patch',
  repair: 'Repair',
  'set-aside': 'Set aside',
  saves: 'Saves',
  undo: 'Undo',
  cheats: 'Cheats',
  helper: 'Helper',
  settings: 'Settings',
  backgrounds: 'Backgrounds',
  'new-card': 'New card',
  import: 'Import',
  copy: 'Copy',
  unpack: 'Unpack',
  add: 'Add',
  'speed-test': 'Speed test',
  'game-notes': 'Game notes',
  cleanup: 'Hidden files cleared',
  free: 'Free space',
  'replace-sound': 'Menu sound',
  collections: 'Collections'
}
const RESULT_WORDS: Record<LedgerEntry['result'], string> = { done: 'Done', partly: 'Partly done', failed: 'Failed', 'not-checked': 'Not checked' }

const HEADER = /^\[\d{4}-\d{2}-\d{2} \d{2}:\d{2} [+-]\d{2}:\d{2}\] \S/
const CHECKSUM_LINE = /^    #([0-9a-f]{8})$/
const CARD_ID_LINE = /^Card ID: ([0-9a-f]{8})\r?$/m

// Characters that could start a new line, hide text, or reverse its direction. They are never written.
const LINE_BREAKS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g
const INVISIBLE = /[\u00ad\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g
// "password: value", "Wi-Fi name = value" and the like: the value is removed, the word stays.
const SECRET_VALUE = /((?:password|passwd|passphrase|psk|ssid|wi-?fi|wpa\w*|token|secret)\b[^:=\n]{0,20}?[:=]\s*)\S+/gi
// The whole item must be named like a setting, so a game called "Secret of ..." keeps its details.
const SECRET_ITEM = /^(?:the )?(?:wi-?fi|wlan|ssid|network|passw(?:or)?d|passphrase|psk|wpa\w*|token|secret|api key)(?:[ _-](?:name|password|passw(?:or)?d|key|network|token))*$/i
const CODE_SHAPES = [/^[0-9A-F]{6,}$/i, /^[0-9A-F]{4,}[-:+][0-9A-F:+-]+$/i, /^[APZLGITYEOXUKSVN]{6,8}$/]

/** Cards whose ledger id is known in this process, by the computer's name for the drive. */
const knownIds = new Map<string, string>()

/** Every ledger read and write in this process runs one at a time, so no entry can be lost to a race. */
let queue: Promise<unknown> = Promise.resolve()

function serial<T>(run: () => Promise<T>): Promise<T> {
  const next = queue.then(run)
  queue = next.catch(() => undefined)
  return next
}

type Copy = { kind: 'absent' } | { kind: 'file'; bytes: Buffer } | { kind: 'unavailable' }
const ABSENT: Copy = { kind: 'absent' }
const UNAVAILABLE: Copy = { kind: 'unavailable' }

/** Something on the disk is not a plain folder or file, or changed while it was being written. */
class Refused extends Error {}

/* ---- Public API ---- */

/**
 * Adds one entry to the card's ledger and to the computer's copy. Says which copies were written.
 * Never throws, and a problem here never affects the action that is being recorded.
 */
export async function addToLedger(
  drive: Drive,
  vaultFolder: string | null,
  entry: LedgerEntry,
  options: { onCard?: boolean } = {}
): Promise<LedgerWriteResult> {
  const none: LedgerWriteResult = { card: false, computer: false }
  try {
    if (!checkDrive(drive).ok) return none
    const vault = vaultOf(vaultFolder)
    const block = formatEntry(entry, hiddenFor(drive, vault))
    if (block === null) return none
    // onCard false: the note is kept on this computer only, so the card is not written at all.
    return await serial(() => appendToBoth(drive, vault, Buffer.from(block, 'utf8'), options.onCard !== false))
  } catch {
    return none
  }
}

/**
 * Reads the ledger, from the card or the computer's copy, whichever has more valid entries.
 * Null when neither copy exists or can be read. Never throws.
 */
export async function readLedger(drive: Drive, vaultFolder: string | null): Promise<LedgerReadResult | null> {
  try {
    const vault = vaultOf(vaultFolder)
    return await serial(async () => {
      const mount = checkDrive(drive).ok ? mountOf(drive) : null
      const cardCopy = mount ? await readCopy(mount, FOLDER, true) : UNAVAILABLE
      const id = idFor(drive, cardCopy)
      const vaultCopy = vault && id ? await readCopy(vault, folderName(drive, id), false) : UNAVAILABLE
      return choose(cardCopy, vaultCopy, vault !== null, id !== null)
    })
  } catch {
    return null
  }
}

/* ---- Writing ---- */

async function appendToBoth(drive: Drive, vault: string | null, block: Buffer, onCard: boolean): Promise<LedgerWriteResult> {
  const result: LedgerWriteResult = { card: false, computer: false }
  const mount = mountOf(drive)
  const cardCopy = mount ? await readCopy(mount, FOLDER, true) : UNAVAILABLE
  // A new id only for a card that is really there and has no ledger yet. An unavailable card never gets a new folder.
  let id = idFor(drive, cardCopy)
  if (id === null && (cardCopy.kind === 'absent' || (cardCopy.kind === 'file' && cardCopy.bytes.length === 0))) {
    id = newId()
  }
  const vaultCopy = vault && id ? await readCopy(vault, folderName(drive, id), false) : UNAVAILABLE
  if (id) knownIds.set(drive.id, id)

  if (mount && onCard) {
    try {
      const plan = planFor(cardCopy, vaultCopy, id, block)
      if (plan) {
        const dir = await prepareDir(mount, FOLDER, true)
        await store(dir, cardCopy, plan, id)
        result.card = true
      }
    } catch {
      // The card write failed (full, removed, or changed underneath). The computer copy is still tried.
    }
  }

  if (vault && id) {
    try {
      const plan = planFor(vaultCopy, cardCopy, id, block)
      if (plan) {
        const dir = await prepareDir(vault, folderName(drive, id), false)
        await store(dir, vaultCopy, plan, id)
        result.computer = true
      }
    } catch {
      // The computer copy failed. The card copy is unaffected.
    }
  }
  return result
}

type Plan = { rotate: false; bytes: Buffer } | { rotate: true; block: Buffer }

/**
 * What to write for one copy. Append only: the old text stays as the first bytes. A copy that is a plain
 * beginning of the other copy is brought up to date with the other copy's missing text first.
 */
function planFor(own: Copy, other: Copy, id: string | null, block: Buffer): Plan | null {
  if (own.kind === 'unavailable') return null
  const ownBytes = own.kind === 'file' ? own.bytes : EMPTY
  const otherBytes = other.kind === 'file' ? other.bytes : other.kind === 'absent' ? EMPTY : null

  let base: Buffer | null = null
  if (otherBytes && beginsWith(ownBytes, otherBytes)) {
    const filled = endsWithLine(otherBytes)
    if (filled.length + block.length <= MAX_BYTES) base = filled
  }
  if (base === null) {
    if (ownBytes.length === 0) {
      if (id === null) return null
      base = headingBytes(id, null)
    } else {
      base = endsWithLine(ownBytes)
    }
  }
  const bytes = Buffer.concat([base, block])
  if (ownBytes.length > 0 && bytes.length > MAX_BYTES) return { rotate: true, block }
  if (ownBytes.length > 0 && !bytes.subarray(0, ownBytes.length).equals(ownBytes)) throw new Refused()
  return { rotate: false, bytes }
}

/** Puts the new text in place of the file, only if the file still matches what was read. */
async function store(dir: string, expected: Copy, plan: Plan, id: string | null): Promise<void> {
  const file = join(dir, FILE)
  let archive: string | null = null
  let payload: Buffer
  if (plan.rotate) {
    // A new file needs the card id in its heading. Without one, the file is left alone.
    if (id === null) throw new Refused()
    archive = await freeArchiveName(dir)
    payload = Buffer.concat([headingBytes(id, archive), plan.block])
  } else {
    payload = plan.bytes
  }
  const temp = await stage(dir, payload)
  try {
    await confirm(file, expected)
    if (archive === null) {
      await rename(temp, file)
      return
    }
    // The old file becomes the archive first, so its entries are never without a copy.
    await rename(file, join(dir, archive))
    try {
      await rename(temp, file)
    } catch (error) {
      await rename(join(dir, archive), file).catch(() => undefined)
      throw error
    }
  } catch (error) {
    await unlink(temp).catch(() => undefined)
    throw error
  }
}

/** Writes the bytes to a new temporary file, syncs it, and checks it reads back exactly. Returns its path. */
async function stage(dir: string, bytes: Buffer): Promise<string> {
  const temp = join(dir, `.repairs-${randomBytes(6).toString('hex')}.tmp`)
  try {
    const handle = await open(temp, 'wx')
    try {
      await handle.writeFile(bytes)
      await handle.sync()
    } finally {
      await handle.close()
    }
    if (!(await readFile(temp)).equals(bytes)) throw new Refused()
    return temp
  } catch (error) {
    await unlink(temp).catch(() => undefined)
    throw error
  }
}

/** Throws unless the file is exactly as it was read. */
async function confirm(file: string, expected: Copy): Promise<void> {
  const now = await readFileState(file)
  if (expected.kind === 'absent') {
    if (now.kind !== 'absent') throw new Refused()
    return
  }
  if (expected.kind !== 'file' || now.kind !== 'file' || !now.bytes.equals(expected.bytes)) throw new Refused()
}

async function freeArchiveName(dir: string): Promise<string> {
  for (let n = 1; n < 100000; n++) {
    const name = `repairs-${n}.txt`
    if ((await lstatOrNull(join(dir, name))) === null) return name
  }
  throw new Refused()
}

/* ---- Folders and reading ---- */

/**
 * Makes sure `root/folder` exists as a plain folder, and that nothing on the way is a link or a file.
 * `rootMustExist` is true for the card, which must already be mounted. The vault root may be created.
 */
async function prepareDir(root: string, folder: string, rootMustExist: boolean): Promise<string> {
  const rootInfo = await lstatOrNull(root)
  if (rootInfo === null) {
    if (rootMustExist) throw new Refused()
    await mkdir(root, { recursive: true })
  } else if (rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) {
    throw new Refused()
  }
  const dir = join(root, folder)
  const info = await lstatOrNull(dir)
  if (info === null) await mkdir(dir)
  else if (info.isSymbolicLink() || !info.isDirectory()) throw new Refused()
  return dir
}

/** Reads one copy of the ledger. Never follows a link. Absent when the folders or file are not there. */
async function readCopy(root: string, folder: string, rootMustExist: boolean): Promise<Copy> {
  try {
    const rootInfo = await lstatOrNull(root)
    if (rootInfo === null) return rootMustExist ? UNAVAILABLE : ABSENT
    if (rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) return UNAVAILABLE
    const dir = join(root, folder)
    const dirInfo = await lstatOrNull(dir)
    if (dirInfo === null) return ABSENT
    if (dirInfo.isSymbolicLink() || !dirInfo.isDirectory()) return UNAVAILABLE
    return await readFileState(join(dir, FILE), MAX_READ_BYTES)
  } catch {
    return UNAVAILABLE
  }
}

async function readFileState(file: string, limit = Number.POSITIVE_INFINITY): Promise<Copy> {
  const info = await lstatOrNull(file)
  if (info === null) return ABSENT
  if (info.isSymbolicLink() || !info.isFile()) throw new Refused()
  if (info.size > limit) return UNAVAILABLE
  const bytes = await readFile(file)
  if (bytes.length > limit) return UNAVAILABLE
  return { kind: 'file', bytes }
}

async function lstatOrNull(path: string): Promise<Stats | null> {
  try {
    return await lstat(path)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return null
    throw error
  }
}

/* ---- Choosing which copy to show ---- */

function choose(card: Copy, vault: Copy, vaultWanted: boolean, idKnown: boolean): LedgerReadResult | null {
  const notes: string[] = []
  if (card.kind === 'file' && vault.kind === 'file') {
    const cardScan = scanText(card.bytes)
    const vaultScan = scanText(vault.bytes)
    const differs = !card.bytes.equals(vault.bytes)
    const useVault = vaultScan.valid > cardScan.valid
    if (differs) {
      notes.push(
        'The card copy and the computer copy are different. The one with more valid entries is shown' +
          (useVault ? ' (the computer copy).' : ' (the card copy).')
      )
      if (beginsWith(card.bytes, vault.bytes) || beginsWith(vault.bytes, card.bytes)) {
        notes.push('One copy is an earlier part of the other. The next save adds the missing entries to it.')
      }
    }
    return build(useVault ? vault.bytes : card.bytes, useVault ? 'computer' : 'card', differs, notes)
  }
  if (card.kind === 'file') {
    if (vault.kind === 'unavailable' && vaultWanted && idKnown) notes.push('The computer copy cannot be read right now.')
    if (vault.kind === 'absent' && vaultWanted && idKnown) notes.push('There is no computer copy yet.')
    return build(card.bytes, 'card', false, notes)
  }
  if (vault.kind === 'file') {
    notes.push(
      card.kind === 'unavailable'
        ? 'The card cannot be read right now, so the computer copy is shown.'
        : 'There is no ledger file on the card, so the computer copy is shown.'
    )
    return build(vault.bytes, 'computer', false, notes)
  }
  return null
}

function build(bytes: Buffer, source: 'card' | 'computer', differs: boolean, notes: string[]): LedgerReadResult {
  const scan = scanText(bytes)
  const text = bytes.toString('utf8').replace(/^\uFEFF/, '')
  if (scan.invalid > 0) {
    notes.push(
      `${plural(scan.invalid, 'entry does', 'entries do')} not match ${scan.invalid === 1 ? 'its' : 'their'} checksum, ` +
        'so it was probably edited by hand or cut short. It is kept, not removed.'
    )
  }
  if (scan.stray > 0) {
    notes.push(`${plural(scan.stray, 'line is', 'lines are')} outside any entry. ${scan.stray === 1 ? 'It is' : 'They are'} kept.`)
  }
  return { text, entries: scan.valid, source, differs, notes }
}

interface Scan {
  valid: number
  invalid: number
  stray: number
}

/** Counts the entries whose checksum matches, and the damaged ones. Never throws. */
function scanText(bytes: Buffer): Scan {
  const lines = bytes.toString('utf8').replace(/^\uFEFF/, '').split(/\r\n|\n|\r/)
  const scan: Scan = { valid: 0, invalid: 0, stray: 0 }
  let seenEntry = false
  let i = 0
  while (i < lines.length) {
    const line = lines[i]!
    if (HEADER.test(line)) {
      seenEntry = true
      const body = [line]
      let j = i + 1
      let check: RegExpExecArray | null = null
      while (j < lines.length && !HEADER.test(lines[j]!)) {
        check = CHECKSUM_LINE.exec(lines[j]!)
        if (check) break
        body.push(lines[j]!)
        j++
      }
      if (check && checksum(body.join('\n')) === check[1]) scan.valid++
      else scan.invalid++
      i = check ? j + 1 : j
      continue
    }
    if (seenEntry && line.trim() !== '') scan.stray++
    i++
  }
  return scan
}

/* ---- Entry text ---- */

type Clean = (value: unknown, max: number) => string

/** One entry as text: CRLF lines, a checksum line, then a blank line. Null when the entry is not usable. */
function formatEntry(entry: LedgerEntry, hidden: Hidden): string | null {
  if (!entry || typeof entry !== 'object') return null
  if (!hasOwn(ACTION_LABELS, entry.action) || !hasOwn(RESULT_WORDS, entry.result)) return null
  if (!(entry.when instanceof Date) || Number.isNaN(entry.when.getTime())) return null

  const codes = entry.action === 'cheats'
  const clean: Clean = (value, max) => cleanValue(value, max, hidden, codes)
  const title = clean(entry.title, MAX_TITLE) || '(no title)'
  const lines = [`[${stampOf(entry.when)}] ${ACTION_LABELS[entry.action]}: ${title}`]

  const items: unknown[] = Array.isArray(entry.items) ? entry.items : []
  for (const item of items.slice(0, MAX_ITEMS)) lines.push(...itemLines(item, clean))
  if (items.length > MAX_ITEMS) lines.push(`    and ${items.length - MAX_ITEMS} more`)

  const reason = clean(entry.reason, MAX_REASON)
  if (reason) lines.push(`    Why: ${reason}`)
  const undo = clean(entry.undo, MAX_UNDO)
  lines.push(`    Result: ${RESULT_WORDS[entry.result]}.${undo ? ` To undo: ${sentence(undo)}` : ''}`)
  lines.push(`    Version: ${cleanValue(entry.appVersion, MAX_VERSION, hidden, false) || 'unknown'}`)

  const body = lines.join('\n')
  return body.split('\n').join(CRLF) + CRLF + `    #${checksum(body)}` + CRLF + CRLF
}

function itemLines(item: unknown, clean: Clean): string[] {
  if (!item || typeof item !== 'object') return []
  const { name, console: consoleName, from, to } = item as Record<string, unknown>
  const shownName = clean(name, MAX_NAME) || '(unnamed)'
  // Wi-Fi, password and similar values are never written, whatever the entry says.
  const secret = typeof name === 'string' && SECRET_ITEM.test(name)
  const consoleText = consoleName == null ? '' : clean(consoleName, MAX_CONSOLE)
  const fromText = valueText(from, secret, clean)
  const toText = valueText(to, secret, clean)

  const out: string[] = []
  if (consoleText) out.push(`    Game: ${shownName} (${consoleText})`)
  if (fromText !== undefined || toText !== undefined) {
    out.push(
      `    Changed: ${shownName}` +
        (fromText !== undefined ? ` from ${fromText}` : '') +
        (toText !== undefined ? ` to ${toText}` : '')
    )
  }
  if (out.length === 0) out.push(`    Item: ${shownName}`)
  return out
}

function valueText(value: unknown, secret: boolean, clean: Clean): string | undefined {
  if (value == null) return undefined
  if (secret) return '[removed]'
  const text = clean(value, MAX_VALUE)
  return text === '' ? undefined : text
}

/** Hidden: the card's and the computer's folders, replaced by a label so no computer path is written. */
type Hidden = Array<[string, string]>

function hiddenFor(drive: Drive, vault: string | null): Hidden {
  const out: Hidden = []
  for (const partition of drive.partitions ?? []) {
    if (partition && typeof partition.mountPath === 'string') out.push([partition.mountPath, '[card]'])
  }
  if (vault) out.push([vault, '[computer folder]'])
  return out.filter(([path]) => path.length >= 3).sort((a, b) => b[0].length - a[0].length)
}

function cleanValue(value: unknown, max: number, hidden: Hidden, codes: boolean): string {
  let text = typeof value === 'string' ? value : typeof value === 'number' && Number.isFinite(value) ? String(value) : ''
  for (const [path, label] of hidden) text = text.replace(new RegExp(escapeRegExp(path), 'gi'), label)
  text = text.replace(INVISIBLE, '').replace(LINE_BREAKS, ' ')
  text = text
    .split(/\s+/)
    .map((token) => (/[^\\/]/.test(token) && isPathToken(token) ? '[path removed]' : codes && isCode(token) ? '[code removed]' : token))
    .join(' ')
  text = text.replace(SECRET_VALUE, '$1[removed]')
  return Array.from(text.trim()).slice(0, max).join('')
}

function isPathToken(token: string): boolean {
  if (/^(?:[A-Za-z]:)?[\\/]/.test(token) || /^~[\\/]/.test(token)) return true
  return (token.match(/[\\/]/g) ?? []).length >= 2
}

function isCode(token: string): boolean {
  return CODE_SHAPES.some((shape) => shape.test(token))
}

function stampOf(date: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  const offset = -date.getTimezoneOffset()
  const sign = offset >= 0 ? '+' : '-'
  const abs = Math.abs(offset)
  const year = String(date.getFullYear()).padStart(4, '0')
  return `${year}-${p(date.getMonth() + 1)}-${p(date.getDate())} ${p(date.getHours())}:${p(date.getMinutes())} ${sign}${p(Math.floor(abs / 60))}:${p(abs % 60)}`
}

function headingBytes(id: string, continuedFrom: string | null): Buffer {
  const lines = [
    `RetroMaxxed repair ledger${continuedFrom ? ' (continued)' : ''}`,
    'Every repair and change the app made to this card, oldest first.',
    'Entries are only ever added at the end. Each entry ends with a checksum line that starts with #.',
    'If an entry no longer matches its checksum, it was probably edited by hand. It is kept, not removed.'
  ]
  if (continuedFrom) lines.push(`This file continues from ${continuedFrom}, which holds the earlier entries.`)
  lines.push(`Card ID: ${id}`, '')
  return Buffer.concat([BOM, Buffer.from(lines.join(CRLF) + CRLF, 'utf8')])
}

/* ---- Small helpers ---- */

function mountOf(drive: Drive): string | null {
  const first = gamesPartitions(drive)[0]
  return first && typeof first.mountPath === 'string' ? first.mountPath : null
}

function vaultOf(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null
}

/** The card id: from the card's file when it has one, else the id this process knows, else a new one. */
function idFor(drive: Drive, cardCopy: Copy): string | null {
  if (cardCopy.kind === 'file' && cardCopy.bytes.length > 0) {
    const match = CARD_ID_LINE.exec(cardCopy.bytes.toString('utf8'))
    return match ? match[1]! : null
  }
  return knownIds.get(drive.id) ?? null
}

function newId(): string {
  return randomBytes(4).toString('hex')
}

/** Matches the name the backups use for a card, so the computer folder is easy to recognise. */
function folderName(drive: Drive, id: string): string {
  const label = Array.from(
    String(drive.name ?? '')
      .replace(/[^\p{L}\p{Nd} _-]/gu, '')
      .replace(/\s+/g, ' ')
      .trim()
  )
    .slice(0, 40)
    .join('')
    .trim()
  return `${label || 'Card'} ${id}`
}

function beginsWith(short: Buffer, long: Buffer): boolean {
  return (
    short.length < long.length &&
    (short.length === 0 || short[short.length - 1] === 0x0a) &&
    long.subarray(0, short.length).equals(short)
  )
}

function endsWithLine(bytes: Buffer): Buffer {
  if (bytes.length === 0 || bytes[bytes.length - 1] === 0x0a) return bytes
  return Buffer.concat([bytes, Buffer.from(CRLF, 'utf8')])
}

function checksum(body: string): string {
  return createHash('sha256').update(body, 'utf8').digest('hex').slice(0, 8)
}

function sentence(text: string): string {
  return /[.!?]$/.test(text) ? text : `${text}.`
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`
}

function hasOwn(object: object, key: unknown): boolean {
  return typeof key === 'string' && Object.prototype.hasOwnProperty.call(object, key)
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
