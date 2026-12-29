import { createHash } from 'node:crypto'
import { crc32, inflateRawSync } from 'node:zlib'
import { open, readdir, readFile, stat, type FileHandle } from 'node:fs/promises'
import { join, posix } from 'node:path'
import rawBios from '../../data/bios.json'
import rawEmulators from '../../data/emulators.json'
import rawLogRules from '../../data/log-rules.json'
import { consoleInfo, consoleName, type ConsoleInfo } from './consoles'
import { scanGameList } from './gamelist-edit'
import type { GameCheckReport, GameFix, GameProblem, GameProblemKind } from './handheld-types'
import { listGamesIn } from './listing'
import { checkDrive } from './safety'
import { gamesPartitions, otherGamesRoots } from './scan'
import type { BackupProgress, Drive, Partition } from './types'

/*
 * Finds games that won't start, or that the card can't play, and says why in plain words.
 * Reads as little as possible: sizes first, then the first and last 4 KB of each game. Never changes a file.
 * Sure signs only. When unsure, nothing is reported.
 */

const HEAD_BYTES = 4096
const TAIL_BYTES = 4096
/** Sheets (.cue, .gdi, .m3u, .ccd) are read whole, up to this size. */
const MAX_SHEET_BYTES = 1024 * 1024
/** Zip central directories above this are not read; their archives are not judged for inner files. */
const MAX_CENTRAL_DIR_BYTES = 8 * 1024 * 1024
/** Deep checks read each archive entry whole, up to this size. */
const MAX_DEEP_ENTRY_BYTES = 64 * 1024 * 1024
/** Only the newest part of the handheld's record file is read. */
const MAX_RECORD_BYTES = 2 * 1024 * 1024
const MAX_RECORD_LINE = 8192
/** After this many files the card would not read, the check stops and nothing is offered to set aside. */
export const CARD_FAULT_READ_ERRORS = 3
const MAX_LOG_TEXT = 4000
const MAX_GAMELIST_BYTES = 20 * 1024 * 1024
const MAX_WALK_DEPTH = 6
const CONCURRENCY = 8
/** Where the handheld's helper writes its record, on the games partition. */
const RECORD_PATH = ['rk3326-studio', 'games.jsonl']

/** Folders that accept Sega files, so a Sega header in any of them is fine. */
export const SEGA_FOLDERS = ['genesis', 'megadrive', 'mastersystem', 'gamegear', 'sg-1000', 'sega32x', 'segacd', 'pico', 'msumd']
/** Folders that accept Super Famicom files. */
const SNES_FOLDERS = ['snes', 'sfc', 'snes-hacks', 'snesmsu1', 'satellaview', 'sufami']
const EXECUTABLE_EXTENSIONS = new Set(['.exe', '.dll', '.com', '.bat', '.sh', '.so', '.prg', '.dosz', '.jar'])
const DOCUMENT_EXTENSIONS = new Set(['.txt', '.nfo', '.md', '.jpg', '.jpeg', '.png', '.gif', '.pdf', '.html', '.htm', '.url', '.diz'])
const SHEET_EXTENSIONS = new Set(['.cue', '.gdi', '.m3u', '.ccd'])
/** Problems a set-aside can move out of the way. Never unreadable files or missing BIOS, which affect every game. */
const SET_ASIDE_KINDS: GameProblemKind[] = ['empty', 'damaged-archive', 'wrong-type', 'did-not-start', 'missing-tracks', 'wrong-folder']

// ---- Data from data/ ----

export interface EmulatorChoice {
  emulator: string
  core: string | null
}

interface ConsoleEmulators {
  extensions: string[]
  choices: EmulatorChoice[]
}

const EMULATORS = (rawEmulators as unknown as { consoles: Record<string, ConsoleEmulators> }).consoles

/** The emulator choices for a console folder, in order. The first is the default. */
export function emulatorChoices(folder: string): EmulatorChoice[] {
  return EMULATORS[folder.toLowerCase()]?.choices ?? []
}

export interface BiosSlot {
  names?: string[]
  prefix?: string
  exts?: string[]
  bytes?: number
}

export interface BiosRules {
  required: BiosSlot[]
  optional: BiosSlot[]
  /** File types that need the files. Every type when left out. */
  onlyFor?: string[]
  sources: string[]
}

const BIOS = (rawBios as unknown as { consoles: Record<string, BiosRules> }).consoles

/** The BIOS rules for a console folder, or undefined when none apply. */
export function biosRules(folder: string): BiosRules | undefined {
  return BIOS[folder.toLowerCase()]
}

interface LogRule {
  id: string
  pattern: string
  title: string
}

const LOG_RULES = (rawLogRules as unknown as { rules: LogRule[] }).rules.map((rule) => ({
  id: rule.id,
  title: rule.title,
  re: new RegExp(rule.pattern, 'i')
}))

/** Rules from data/log-rules.json that explain why a game drops back to the menu. */
const GAME_LOG_RULES = new Set(['bios-missing', 'shared-library', 'out-of-memory', 'compressed-damaged', 'unexpected-end', 'exec-format', 'command-not-found', 'segfault'])

/** Lines the handheld's log can show for a game, that the shared rules don't cover. */
const EXTRA_LOG_PATTERNS: { re: RegExp; reason: string }[] = [
  { re: /failed to load (content|game|rom)/i, reason: 'The emulator could not load the game file.' },
  { re: /(core|libretro).*(not found|could not be (loaded|found)|failed to load)/i, reason: 'The emulator core for this game is not on the handheld.' },
  { re: /unsupported (archive|compression|format)/i, reason: 'The emulator does not support this file type or archive.' }
]

// ---- Public types ----

export interface CheckOptions {
  onProgress?: (progress: BackupProgress) => void
  signal?: AbortSignal
  /** Reads every archive entry and checks its CRC. Much slower on a card. */
  deep?: boolean
}

/** What applying a fix needs, beyond the fix's own id. Paths are relative to the games partition. */
export type FixPayload =
  | { type: 'switch'; folder: string; rel: string; emulator: string; core: string | null }
  | { type: 'track'; path: string; next: string; sourceSha: string }
  | { type: 'move'; folder: string }
  | { type: 'set-aside' }

export interface Proposal {
  fix: GameFix
  payload: FixPayload
}

export interface InspectResult {
  problem: GameProblem | null
  proposals: Proposal[]
}

export interface CheckStats {
  report: GameCheckReport
  bytesRead: number
}

// ---- Public entry points ----

/** Checks every game on the card. Only reads. Fixes are offered, never run from here. */
export async function checkGames(drive: Drive, options: CheckOptions = {}): Promise<GameCheckReport> {
  return (await checkGamesWithStats(drive, options)).report
}

/** The same check, also returning how many bytes were read from the card. */
export async function checkGamesWithStats(drive: Drive, options: CheckOptions = {}): Promise<CheckStats> {
  const safety = checkDrive(drive)
  if (!safety.ok) return { report: emptyReport([safety.reason], false), bytesRead: 0 }
  const partitions = gamesPartitions(drive)
  if (partitions.length === 0) {
    return { report: emptyReport(['No readable games partition was found, so games could not be checked.'], false), bytesRead: 0 }
  }
  const otherOf = otherGamesRoots(partitions)
  const checker = new Checker(options.deep === true, otherOf)
  const notes: string[] = []
  const games: { gameId: string; root: string; localId: string; folder: string; info: ConsoleInfo }[] = []
  let recording = false
  let readErrors = 0
  for (const partition of partitions) {
    const root = partition.mountPath!
    let listing
    try {
      listing = await listGamesIn(root, { titles: false })
    } catch {
      notes.push("The games partition couldn't be read.")
      continue
    }
    notes.push(...listing.notes)
    readErrors += listing.unreadableFiles
    recording = (await checker.hasRecordFile(root)) || recording
    const orphans = await checker.orphanRecordGames(root)
    if (orphans > 0) {
      notes.push(`${orphans === 1 ? '1 game' : `${orphans} games`} that dropped back to the menu ${orphans === 1 ? 'is' : 'are'} on your other games card, which isn't in this computer. Nothing is changed for ${orphans === 1 ? 'it' : 'them'} here.`)
    }
    const prefix = partitions.length > 1 ? `${partition.label}/` : ''
    for (const g of listing.games) {
      const info = consoleInfo(g.consoleFolder)
      if (info) games.push({ gameId: prefix + g.id, root, localId: g.id, folder: g.consoleFolder, info })
    }
  }

  const problems: GameProblem[] = []
  let done = 0
  let cardFault = readErrors >= CARD_FAULT_READ_ERRORS
  await runPool(
    games,
    CONCURRENCY,
    options.signal,
    async (g) => {
      const result = await checker.inspect(g.gameId, g.root, g.localId, g.folder, g.info)
      done++
      options.onProgress?.({ done, total: games.length })
      if (result.problem?.kinds.includes('unreadable')) {
        readErrors++
        if (readErrors >= CARD_FAULT_READ_ERRORS) cardFault = true
      }
      if (result.problem) problems.push(result.problem)
    },
    () => cardFault
  )
  if (options.signal?.aborted) notes.push('The check was stopped before every game was looked at.')
  if (cardFault) {
    // Several reads failed. Good games can look broken on a failing card, so nothing is offered to set aside.
    for (const problem of problems) problem.fixes = problem.fixes.filter((fix) => fix.kind !== 'set-aside')
    notes.push(
      `${readErrors} files could not be read, so the card may be failing. The check stopped early and nothing is offered to set aside. Back up the card's saves and games before you change anything, then check again.`
    )
  }
  for (const note of checker.notes) notes.push(note)
  problems.sort((a, b) => (a.gameId < b.gameId ? -1 : a.gameId > b.gameId ? 1 : 0))
  return {
    report: { checked: done, problems, recording, notes: [...new Set(notes)], cardFault },
    bytesRead: checker.bytesRead
  }
}

/**
 * Checks one game again from the card as it is now, and returns its fixes with their payloads.
 * Used by the fix code, which then refuses any fix whose id is no longer offered.
 */
export async function inspectGame(drive: Drive, gameId: string, options: { deep?: boolean } = {}): Promise<InspectResult | null> {
  if (!checkDrive(drive).ok) return null
  const partitions = gamesPartitions(drive)
  const located = locate(partitions, gameId)
  if (!located) return null
  const listing = await listGamesIn(located.root, { titles: false }).catch(() => null)
  const game = listing?.games.find((g) => g.id === located.localId)
  if (!game) return null
  const info = consoleInfo(game.consoleFolder)
  if (!info) return null
  return new Checker(options.deep === true, otherGamesRoots(partitions)).inspect(gameId, located.root, located.localId, game.consoleFolder, info)
}

/** Splits a record key ("root", NUL, game) into its root and game. */
function splitRecordKey(key: string): [string, string] {
  const at = key.indexOf('\u0000')
  return [key.slice(0, at), key.slice(at + 1)]
}

/** Which games partition holds a game id, and the id without the partition's label. */
export function locate(partitions: Partition[], gameId: string): { root: string; localId: string } | null {
  if (partitions.length === 1) return { root: partitions[0]!.mountPath!, localId: gameId }
  for (const partition of partitions) {
    const prefix = `${partition.label}/`
    if (gameId.startsWith(prefix)) return { root: partition.mountPath!, localId: gameId.slice(prefix.length) }
  }
  return null
}

function emptyReport(notes: string[], recording: boolean): GameCheckReport {
  return { checked: 0, problems: [], recording, notes, cardFault: false }
}

async function runPool<T>(
  items: T[],
  size: number,
  signal: AbortSignal | undefined,
  work: (item: T) => Promise<void>,
  stop: () => boolean = () => false
): Promise<void> {
  let next = 0
  const lanes = Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length && !signal?.aborted && !stop()) {
      const item = items[next++]!
      await work(item)
    }
  })
  await Promise.all(lanes)
}

// ---- Checker ----

interface FolderIndex {
  /** Every file under the console folder, "/" separated, in the case it has on the card. */
  files: string[]
  /** Lower-case path -> the path as stored, for case-insensitive lookups. */
  lower: Map<string, string>
}

interface RecordEntry {
  quickExits: number
  lastQuickExit: number | null
  oom: boolean
  reasons: string[]
}

interface SheetCheck {
  detail: string
  advice: string
  /** Set when the sheet can be fixed by rewriting its text. */
  fix: { next: string; sourceSha: string } | null
}

type Handle = FileHandle

class Checker {
  bytesRead = 0
  readonly notes: string[] = []
  private readonly indexes = new Map<string, Promise<FolderIndex>>()
  private readonly missingBios = new Map<string, Promise<string[]>>()
  private readonly records = new Map<string, Promise<Map<string, RecordEntry>>>()
  private readonly gamelists = new Map<string, Promise<string | null>>()

  /** Games folder -> the other games folder, when the computer has exactly two. See otherGamesRoots. */
  constructor(private readonly deep: boolean, private readonly otherOf: Map<string, string> = new Map()) {}

  /** Whether the handheld has written its record file on this games partition. */
  async hasRecordFile(root: string): Promise<boolean> {
    try {
      return (await stat(join(root, ...RECORD_PATH))).isFile()
    } catch {
      return false
    }
  }

  private async readAt(handle: Handle, at: number, length: number): Promise<Buffer> {
    const buf = Buffer.alloc(length)
    const { bytesRead } = await handle.read(buf, 0, length, at)
    this.bytesRead += bytesRead
    return bytesRead === length ? buf : buf.subarray(0, bytesRead)
  }

  /** Looks at one game. Returns a problem when something is wrong, and the fixes that could help. */
  async inspect(gameId: string, root: string, localId: string, folder: string, info: ConsoleInfo): Promise<InspectResult> {
    const none: InspectResult = { problem: null, proposals: [] }
    const rel = localId.slice(folder.length + 1)
    const fileName = posix.basename(rel)
    const ext = posix.extname(fileName).toLowerCase()
    const abs = join(root, folder, ...rel.split('/'))
    const path = `${folder}/${rel}`
    const kinds = new Set<GameProblemKind>()
    const details: string[] = []
    const advice: string[] = []
    let owner: { folder: string; name: string } | null = null
    let sheet: SheetCheck | null = null
    let stateKey: string
    /** Set only by checks on the file's own bytes that prove it broken. */
    let sure = false

    let handle: Handle | null = null
    let size: number
    try {
      const info0 = await stat(abs)
      if (!info0.isFile()) return none
      size = info0.size
      stateKey = `${size}:${info0.mtimeMs}`
    } catch (error) {
      if (code(error) === 'ENOENT') return none
      return unreadable(gameId)
    }

    try {
      if (size === 0) {
        kinds.add('empty')
        sure = true
        details.push('The file is empty (0 bytes), so there is nothing to start.')
        advice.push('Copy this game to the card again from a copy you know works.')
      } else {
        handle = await open(abs, 'r')
        const head = await this.readAt(handle, 0, Math.min(HEAD_BYTES, size))
        const tail = size > HEAD_BYTES ? await this.readAt(handle, size - Math.min(TAIL_BYTES, size), Math.min(TAIL_BYTES, size)) : head
        if (isZero(head) && isZero(tail)) {
          kinds.add('empty')
          details.push('The start and end of the file are all zeros, so it is probably an empty copy.')
          advice.push('Copy this game to the card again from a copy you know works.')
        } else {
          const wrong = wrongType(head, ext, folder)
          if (wrong) {
            kinds.add('wrong-type')
            sure = true
            details.push(`This file is ${wrong}, not a game.`)
            advice.push('Replace it with the real game file from your own copy.')
          } else if (ext === '.zip') {
            const reason = await this.checkZip(handle, size, consoleInfo(folder))
            if (reason) {
              kinds.add('damaged-archive')
              sure = true
              details.push(reason)
              advice.push('Copy a fresh copy of this archive to the card, and check it opens on your computer first.')
            }
          } else if (ext === '.7z') {
            const reason = await this.check7z(handle, size, head)
            if (reason) {
              kinds.add('damaged-archive')
              sure = true
              details.push(reason)
              advice.push('Copy a fresh copy of this archive to the card, and check it opens on your computer first.')
            }
          } else if (SHEET_EXTENSIONS.has(ext)) {
            sheet = await this.checkSheet(root, folder, rel, ext, abs, size)
            if (sheet) {
              kinds.add('missing-tracks')
              sure = true
              details.push(sheet.detail)
              advice.push(sheet.advice)
              if (sheet.fix) stateKey += `|sheet:${sheet.fix.sourceSha}`
            }
          } else {
            owner = await this.headerOwner(handle, size, head, folder, ext)
            if (owner) {
              kinds.add('wrong-folder')
              details.push(`The file's header says it is a ${owner.name} game, but it is in the ${consoleName(folder)} folder.`)
              advice.push(`It belongs in the ${owner.name} folder, where the handheld looks for it.`)
            }
          }
        }
      }
    } catch (error) {
      if (code(error) === 'ENOENT') return none
      return unreadable(gameId)
    } finally {
      await handle?.close().catch(() => {})
    }

    // A console whose BIOS is missing: every game in it is affected.
    const onlyFor = biosRules(folder)?.onlyFor
    const needsBios = !onlyFor || onlyFor.some((ext) => localId.toLowerCase().endsWith(ext))
    const missing = needsBios ? await this.biosMissing(root, folder) : []
    if (missing.length > 0) {
      kinds.add('missing-bios')
      details.push(`This system needs a BIOS file in the bios folder (${missing.join(' or ')}), and it isn't there.`)
      advice.push('Copy the BIOS file dumped from your own console into the bios folder on the card.')
    }

    // The handheld's record of games that dropped back to the menu.
    const record = (await this.recordsFor(root)).get(localId)
    if (record && record.quickExits > 0 && (record.quickExits >= 2 || record.reasons.length > 0)) {
      kinds.add('did-not-start')
      details.push(...startDetails(record))
      advice.push('If another emulator choice is offered, try it. If none works, copy a fresh copy of the game.')
      stateKey += `|rec:${record.quickExits}:${record.lastQuickExit ?? ''}`
      const gamelist = await this.gamelistText(root, folder)
      stateKey += `|gl:${gamelist ? sha256(gamelist) : 'none'}`
    }

    if (kinds.size === 0) return none

    const proposals = await this.proposalsFor(gameId, root, folder, rel, path, kinds, stateKey, owner, sheet)
    const problem: GameProblem = {
      gameId,
      kinds: [...kinds],
      sure,
      details,
      quickExits: record?.quickExits ?? 0,
      lastQuickExit: record?.lastQuickExit ?? null,
      fixes: proposals.map((p) => p.fix),
      advice: [...new Set(advice)]
    }
    return { problem, proposals }
  }

  private async proposalsFor(
    gameId: string,
    root: string,
    folder: string,
    rel: string,
    path: string,
    kinds: Set<GameProblemKind>,
    stateKey: string,
    owner: { folder: string; name: string } | null,
    sheet: SheetCheck | null
  ): Promise<Proposal[]> {
    const out: Proposal[] = []
    const fileProblems = [...kinds].filter((k) => k !== 'did-not-start' && k !== 'missing-bios')
    const idOf = (kind: string, extra: string, key: string) => hashId([kind, gameId, extra, key])

    // 1. The next emulator choice, for a game that drops back to the menu and has no file problem.
    if (kinds.has('did-not-start') && fileProblems.length === 0) {
      const next = await this.nextChoice(root, folder, rel)
      if (next) {
        const extra = `${next.emulator}/${next.core ?? ''}`
        out.push({
          fix: {
            id: idOf('switch-emulator', extra, stateKey),
            kind: 'switch-emulator',
            emulator: next.emulator,
            core: next.core,
            label: `Try ${next.emulator}${next.core ? ` with the ${next.core} core` : ''} instead`
          },
          payload: { type: 'switch', folder, rel, emulator: next.emulator, core: next.core }
        })
      }
    }

    // 2. A sheet whose listed files are named differently on the card: rewrite the sheet's text.
    if (sheet?.fix) {
      out.push({
        fix: { id: idOf('fix-track-names', path, stateKey), kind: 'fix-track-names', label: 'Fix the file names this sheet lists' },
        payload: { type: 'track', path, next: sheet.fix.next, sourceSha: sheet.fix.sourceSha }
      })
    }

    // 3. Move to the folder whose header matches, when that folder is on the card.
    if (owner && owner.folder !== folder && kinds.has('wrong-folder')) {
      if (await isDirectory(join(root, owner.folder))) {
        out.push({
          fix: {
            id: idOf('move-to-folder', owner.folder, stateKey),
            kind: 'move-to-folder',
            folder: owner.folder,
            label: `Move it to the ${consoleName(owner.folder)} folder`
          },
          payload: { type: 'move', folder: owner.folder }
        })
      }
    }

    // 4. Set aside, last. The game moves out of the way and can be put back.
    if ([...kinds].some((k) => SET_ASIDE_KINDS.includes(k))) {
      out.push({
        fix: {
          id: idOf('set-aside', '', stateKey),
          kind: 'set-aside',
          label: 'Set this game aside (it stays on the card, out of the way)'
        },
        payload: { type: 'set-aside' }
      })
    }
    return out
  }

  // ---- Zip and 7z ----

  /** Judges a zip from its end record and file list. Returns a plain reason, or null when it looks sound. */
  private async checkZip(handle: Handle, size: number, info: ConsoleInfo | undefined): Promise<string | null> {
    if (size < 22) return 'The archive is too small to hold its end record, so it was probably cut short.'
    let tail: Buffer = Buffer.alloc(0)
    let eocd = -1
    // The end record is normally in the last 22 bytes. A long comment pushes it further back.
    for (const length of [Math.min(size, HEAD_BYTES), Math.min(size, 22 + 0xffff)]) {
      tail = await this.readAt(handle, size - length, length)
      eocd = findEndRecord(tail)
      if (eocd >= 0) break
    }
    if (eocd < 0) return 'The archive has no end record, so it was probably cut short while copying.'
    const base = size - tail.length
    const entriesHere = tail.readUInt16LE(eocd + 10)
    const cdSize = tail.readUInt32LE(eocd + 12)
    const cdOffset = tail.readUInt32LE(eocd + 16)
    const commentLength = tail.readUInt16LE(eocd + 20)
    if (base + eocd + 22 + commentLength > size) return 'The archive end record runs past the end of the file.'
    if (cdOffset === 0xffffffff || cdSize === 0xffffffff || entriesHere === 0xffff) return null // zip64: not judged here
    if (cdOffset + cdSize > base + eocd) return 'The archive lists its files past its own end record.'
    if (cdSize > MAX_CENTRAL_DIR_BYTES) return null
    const dir = await this.readAt(handle, cdOffset, cdSize)
    if (dir.length !== cdSize) return 'The archive file list is cut short.'

    const entries: { name: string; method: number; crc: number; compressed: number; offset: number }[] = []
    let pos = 0
    while (pos + 46 <= dir.length && dir.readUInt32LE(pos) === 0x02014b50) {
      const flags = dir.readUInt16LE(pos + 8)
      const nameLength = dir.readUInt16LE(pos + 28)
      const extraLength = dir.readUInt16LE(pos + 30)
      const commentLen = dir.readUInt16LE(pos + 32)
      const entry = {
        method: dir.readUInt16LE(pos + 10),
        crc: dir.readUInt32LE(pos + 16),
        compressed: dir.readUInt32LE(pos + 20),
        offset: dir.readUInt32LE(pos + 42),
        name: dir.subarray(pos + 46, pos + 46 + nameLength).toString('utf8')
      }
      if (flags & 1) return "The archive contains a password-protected file, which the handheld can't open."
      if (entry.offset + 30 + entry.compressed > cdOffset) return 'An entry in the archive points past the space it has, so the archive is damaged.'
      entries.push(entry)
      pos += 46 + nameLength + extraLength + commentLen
    }
    if (entries.length !== entriesHere || pos !== dir.length) return 'The archive file list is damaged.'
    if (entries.length === 0) return 'The archive contains no files.'
    if (info && !info.arcade) {
      const files = entries.filter((e) => !e.name.endsWith('/'))
      const usable = files.some((e) => !DOCUMENT_EXTENSIONS.has(posix.extname(e.name).toLowerCase()))
      if (!usable) return 'The archive has no game file that this console can use.'
    }
    if (this.deep) {
      for (const e of entries) {
        if (e.name.endsWith('/') || (e.method !== 0 && e.method !== 8)) continue
        if (await this.entryFails(handle, e)) return 'A file inside the archive fails its checksum, so it is damaged.'
      }
    }
    return null
  }

  private async entryFails(handle: Handle, e: { offset: number; compressed: number; method: number; crc: number }): Promise<boolean> {
    if (e.compressed > MAX_DEEP_ENTRY_BYTES) return false
    const local = await this.readAt(handle, e.offset, 30)
    if (local.length < 30 || local.readUInt32LE(0) !== 0x04034b50) return true
    const start = e.offset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28)
    const data = await this.readAt(handle, start, e.compressed)
    if (data.length !== e.compressed) return true
    try {
      const raw = e.method === 0 ? data : inflateRawSync(data)
      return crc32(raw) !== e.crc
    } catch {
      return true
    }
  }

  /** Checks a 7z start header: its checksum and whether the file list fits. Inner files need a decompressor, so they aren't listed. */
  private async check7z(handle: Handle, size: number, head: Buffer): Promise<string | null> {
    if (size < 32 || head.length < 32) return 'The archive is too small to hold its header, so it was probably cut short.'
    const header = head.subarray(0, 32)
    if (crc32(header.subarray(12, 32)) !== header.readUInt32LE(8)) return 'The archive header fails its checksum, so it is damaged.'
    const nextOffset = header.readUInt32LE(12) + header.readUInt32LE(16) * 0x100000000
    const nextSize = header.readUInt32LE(20) + header.readUInt32LE(24) * 0x100000000
    if (nextSize === 0) return 'The archive contains no files.'
    if (32 + nextOffset + nextSize > size) return 'The archive lists its files past the end of the file, so it was probably cut short.'
    return null
  }

  // ---- Sheets (.cue, .gdi, .m3u, .ccd) ----

  private async checkSheet(root: string, folder: string, rel: string, ext: string, abs: string, size: number): Promise<SheetCheck | null> {
    if (size > MAX_SHEET_BYTES) return null
    // A sheet that vanished is not judged. Any other read error is passed up, so the file is reported as unreadable.
    const text = await readFile(abs, 'utf8').catch((error: unknown) => {
      if (code(error) === 'ENOENT') return null
      throw error
    })
    if (text === null) return null
    this.bytesRead += Buffer.byteLength(text)
    const index = await this.folderIndex(root, folder)
    const dir = posix.dirname(rel) === '.' ? '' : posix.dirname(rel)

    if (ext === '.ccd') {
      const img = `${rel.slice(0, rel.length - ext.length)}.img`
      if (index.lower.has(img.toLowerCase())) return null
      return {
        detail: `The .ccd sheet needs ${posix.basename(img)} beside it, and it isn't there.`,
        advice: 'Copy the missing disc image next to the sheet, with the same name.',
        fix: null
      }
    }

    const refs = sheetRefs(ext, text)
    const missing: { ref: string; target: string }[] = []
    for (const ref of refs) {
      const target = joinRel(dir, ref.text)
      if (target === null) continue // points outside the console folder: not judged
      if (index.lower.has(target.toLowerCase())) continue
      missing.push({ ref: ref.text, target })
    }
    if (missing.length === 0) return null

    const names = missing.map((m) => `"${m.ref}"`).join(', ')
    const detail = `The ${ext} sheet lists ${names}, which ${missing.length === 1 ? "isn't" : "aren't"} in the folder.`
    const advice = 'Copy the listed files next to the sheet, with the names it lists.'

    // Fixable when each missing file has exactly one file it can be, found by name or as a single unused file of its kind.
    const used = new Set(refs.map((r) => (joinRel(dir, r.text) ?? '').toLowerCase()))
    const rewrites = new Map<string, string>()
    for (const m of missing) {
      const base = posix.basename(m.ref).toLowerCase()
      const byName = index.files.filter((f) => posix.basename(f).toLowerCase() === base)
      let candidate: string | null = byName.length === 1 ? byName[0]! : null
      if (candidate === null && missing.length === 1 && refs.length === 1) {
        const mExt = posix.extname(m.ref).toLowerCase()
        const same = index.files.filter(
          (f) => posix.dirname(f) === (dir || '.') && posix.extname(f).toLowerCase() === mExt && !used.has(f.toLowerCase())
        )
        if (same.length === 1) candidate = same[0]!
      }
      if (candidate === null) return { detail, advice, fix: null }
      rewrites.set(m.ref, relativeTo(dir, candidate))
    }
    const next = rewriteSheet(ext, text, rewrites)
    if (next === null || next === text) return { detail, advice, fix: null }
    return { detail, advice: 'Fix the file names this sheet lists, or copy the listed files next to it.', fix: { next, sourceSha: sha256(text) } }
  }

  private folderIndex(root: string, folder: string): Promise<FolderIndex> {
    const key = `${root}\u0000${folder}`
    let found = this.indexes.get(key)
    if (!found) {
      found = walkFolder(join(root, folder))
      this.indexes.set(key, found)
    }
    return found
  }

  // ---- Headers ----

  /** The console whose header this file carries, when that console is not the folder the file is in. */
  private async headerOwner(
    handle: Handle,
    size: number,
    head: Buffer,
    folder: string,
    ext: string
  ): Promise<{ folder: string; name: string } | null> {
    const owners: { folder: string; name: string; folders: string[]; test: () => Promise<boolean> | boolean }[] = [
      { folder: 'nes', name: 'NES', folders: ['nes', 'famicom', 'fds'], test: () => startsWith(head, 0, 'NES\x1a') },
      { folder: 'gb', name: 'Game Boy', folders: ['gb', 'gbc', 'sgb', 'gba'], test: () => at(head, 0x104, GB_LOGO) },
      { folder: 'gba', name: 'Game Boy Advance', folders: ['gba'], test: () => at(head, 0x04, GBA_LOGO) },
      { folder: 'n64', name: 'Nintendo 64', folders: ['n64', 'n64dd'], test: () => N64_ORDERS.some((o) => at(head, 0, o)) },
      { folder: 'genesis', name: 'Sega Mega Drive', folders: SEGA_FOLDERS, test: () => startsWith(head, 0x100, 'SEGA') },
      {
        folder: 'snes',
        name: 'Super Famicom',
        folders: SNES_FOLDERS,
        test: () => (ext === '.sfc' || ext === '.smc' ? this.snesChecksumValid(handle, size) : false)
      }
    ]
    for (const owner of owners) {
      if (owner.folders.includes(folder)) continue
      if (!consoleInfo(owner.folder)) continue
      if (await owner.test()) return { folder: owner.folder, name: owner.name }
    }
    return null
  }

  /** A Super Famicom header whose checksum is valid, at the low or high address, with or without a 512-byte copier header. */
  private async snesChecksumValid(handle: Handle, size: number): Promise<boolean> {
    const base = size % 1024 === 512 ? 512 : 0
    for (const offset of [0x7fc0, 0xffc0]) {
      const at = base + offset
      if (at + 32 > size) continue
      const block = await this.readAt(handle, at, 32)
      if (block.length < 32) continue
      const title = block.subarray(0, 21)
      const printable = [...title].every((b) => b >= 0x20 && b < 0x7f)
      if (printable && (block.readUInt16LE(28) ^ block.readUInt16LE(30)) === 0xffff) return true
    }
    return false
  }

  // ---- BIOS ----

  /** The BIOS slots missing for a console, named for the person. Empty when all is well or the console needs none. */
  private biosMissing(root: string, folder: string): Promise<string[]> {
    const rules = biosRules(folder)
    if (!rules) return Promise.resolve([])
    const key = `${root}\u0000${folder}`
    let found = this.missingBios.get(key)
    if (!found) {
      found = (async () => {
        const names = new Map<string, true>()
        for (const dir of [join(root, 'bios'), join(root, folder)]) {
          try {
            for (const entry of await readdir(dir, { withFileTypes: true })) {
              if (entry.isFile()) names.set(entry.name.toLowerCase(), true)
            }
          } catch {
            /* a missing folder simply has no files */
          }
        }
        const missing: string[] = []
        for (const slot of rules.required) {
          if (!slotMet(slot, names)) missing.push(slot.names ? slot.names.slice(0, 3).join(' or ') : `${slot.prefix}* files`)
        }
        return missing
      })()
      this.missingBios.set(key, found)
    }
    return found
  }

  // ---- Handheld record ----

  /**
   * The records for the games on this games folder, by game id. A record with no root is a game on the folder the
   * record file is in. A record with a root is a game on the other folder, so it is read from the other partition's
   * record file, and only when there is one. Records for the other folder never match a file on this one.
   */
  private recordsFor(root: string): Promise<Map<string, RecordEntry>> {
    let found = this.records.get(root)
    if (!found) {
      found = this.recordsOnThisFolder(root)
      this.records.set(root, found)
    }
    return found
  }

  private async recordsOnThisFolder(root: string): Promise<Map<string, RecordEntry>> {
    const out = new Map<string, RecordEntry>()
    for (const [key, entry] of await this.readRecords(root)) {
      const [rooted, game] = splitRecordKey(key)
      if (rooted === '') out.set(game, entry)
    }
    const other = this.otherOf.get(root)
    if (other !== undefined) {
      for (const [key, entry] of await this.readRecords(other)) {
        const [rooted, game] = splitRecordKey(key)
        if (rooted !== '' && !out.has(game)) out.set(game, entry)
      }
    }
    return out
  }

  /** Games with quick exits on the other games folder, when there is none in this computer. Shown as one note. */
  async orphanRecordGames(root: string): Promise<number> {
    if (this.otherOf.has(root)) return 0
    const games = new Set<string>()
    for (const [key, entry] of await this.readRecords(root)) {
      const [rooted, game] = splitRecordKey(key)
      if (rooted !== '' && entry.quickExits > 0) games.add(game)
    }
    return games.size
  }

  /**
   * Reads the handheld's record of games that started and dropped back to the menu. Only the newest part is read.
   * Keys are the root ("" for the folder of the record file) and the game, so one path on two folders is two entries.
   */
  private async readRecords(root: string): Promise<Map<string, RecordEntry>> {
    const out = new Map<string, RecordEntry>()
    const path = join(root, ...RECORD_PATH)
    let text = ''
    let cut = false
    try {
      const info = await stat(path)
      if (!info.isFile()) return out
      const start = Math.max(0, info.size - MAX_RECORD_BYTES)
      cut = start > 0
      const handle = await open(path, 'r')
      try {
        const buf = Buffer.alloc(info.size - start)
        const { bytesRead } = await handle.read(buf, 0, buf.length, start)
        this.bytesRead += bytesRead
        text = buf.subarray(0, bytesRead).toString('utf8')
      } finally {
        await handle.close()
      }
    } catch {
      return out
    }
    const lines = text.split(/\r?\n/)
    // When only the end of the file was read, the first line may be cut in the middle: skip it.
    for (let i = cut ? 1 : 0; i < lines.length; i++) {
      const line = lines[i]!
      if (line.length === 0 || line.length > MAX_RECORD_LINE) continue
      let value: unknown
      try {
        value = JSON.parse(line)
      } catch {
        continue
      }
      if (!isObject(value) || value.v !== 1 || typeof value.game !== 'string' || value.game.length > 300) continue
      const game = value.game
      const rooted = value.root === 'roms' || value.root === 'roms2' ? value.root : ''
      const key = `${rooted}\u0000${game}`
      if (value.ok === true) {
        out.delete(key)
        continue
      }
      if (typeof value.s !== 'number' || !Number.isFinite(value.s)) continue
      const t = typeof value.t === 'number' && Number.isFinite(value.t) ? value.t : null
      const logText = typeof value.log === 'string' ? value.log.slice(-MAX_LOG_TEXT) : ''
      const entry = out.get(key) ?? { quickExits: 0, lastQuickExit: null, oom: false, reasons: [] }
      entry.quickExits++
      entry.lastQuickExit = t
      entry.oom = entry.oom || value.oom === true
      for (const reason of reasonsFromLog(logText)) if (!entry.reasons.includes(reason)) entry.reasons.push(reason)
      out.set(key, entry)
    }
    return out
  }

  /** The next emulator choice after the one this game uses now. Null when that can't be worked out or there is none. */
  async nextChoice(root: string, folder: string, rel: string): Promise<EmulatorChoice | null> {
    const choices = emulatorChoices(folder)
    if (choices.length < 2) return null
    const entry = await this.gamelistEntry(root, folder, rel)
    const emulator = entry?.emulator || choices[0]!.emulator
    const core = entry?.core ?? ''
    const index = choices.findIndex((c) => c.emulator === emulator && (core ? c.core === core : true))
    if (index < 0) return null
    return choices[index + 1] ?? null
  }

  private gamelistText(root: string, folder: string): Promise<string | null> {
    const key = `${root}\u0000${folder}`
    let found = this.gamelists.get(key)
    if (!found) {
      found = readGamelist(join(root, folder))
      this.gamelists.set(key, found)
    }
    return found
  }

  private async gamelistEntry(root: string, folder: string, rel: string): Promise<{ emulator: string; core: string } | null> {
    const text = await this.gamelistText(root, folder)
    if (text === null) return null
    const entries = scanGameList(text).filter((e) => e.path === rel)
    const last = entries[entries.length - 1]
    if (!last) return null
    return { emulator: last.emulator?.value ?? '', core: last.core?.value ?? '' }
  }
}

function unreadable(gameId: string): InspectResult {
  return {
    problem: {
      gameId,
      kinds: ['unreadable'],
      sure: false,
      details: ["The card returned an error when this file was read, so it couldn't be checked."],
      quickExits: 0,
      lastQuickExit: null,
      fixes: [],
      advice: ['Back up your saves first (Backup), then copy this game to the card again.']
    },
    proposals: []
  }
}

// ---- Header and signature rules ----

const GB_LOGO = Buffer.from([0xce, 0xed, 0x66, 0x66, 0xcc, 0x0d, 0x00, 0x0b, 0x03, 0x73, 0x00, 0x83, 0x00, 0x0c, 0x00, 0x0d])
const GBA_LOGO = Buffer.from([0x24, 0xff, 0xae, 0x51, 0x69, 0x9a, 0xa2, 0x21, 0x3d, 0x84, 0x82, 0x0a, 0x84, 0xe4, 0x09, 0xad])
const N64_ORDERS = [Buffer.from([0x80, 0x37, 0x12, 0x40]), Buffer.from([0x37, 0x80, 0x40, 0x12]), Buffer.from([0x40, 0x12, 0x37, 0x80])]

function at(head: Buffer, offset: number, expected: Buffer): boolean {
  return head.length >= offset + expected.length && head.subarray(offset, offset + expected.length).equals(expected)
}

function startsWith(head: Buffer, offset: number, text: string): boolean {
  return at(head, offset, Buffer.from(text, 'latin1'))
}

/** What the content clearly is, when it is not a game. Null when it looks like a game, or when we are not sure. */
function wrongType(head: Buffer, ext: string, folder: string): string | null {
  if (folder === 'carts' || EXECUTABLE_EXTENSIONS.has(ext) || DOCUMENT_EXTENSIONS.has(ext)) return null
  const text = head.toString('latin1').replace(/^\uFEFF/, '').trimStart().slice(0, 64).toLowerCase()
  if (text.startsWith('<!doctype html') || text.startsWith('<html')) return 'a web page'
  if (startsWith(head, 0, '\x89PNG\r\n\x1a\n')) return 'a PNG picture'
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'a JPEG picture'
  if (startsWith(head, 0, 'GIF87a') || startsWith(head, 0, 'GIF89a')) return 'a GIF picture'
  if (startsWith(head, 0, '%PDF-')) return 'a PDF document'
  if (startsWith(head, 0, 'MZ') && head.length >= 0x40) {
    const peAt = head.readUInt32LE(0x3c)
    if (peAt + 4 <= head.length && startsWith(head, peAt, 'PE\u0000\u0000')) return 'a Windows program'
  }
  if (startsWith(head, 0, 'Rar!\x1a\x07') && (ext === '.zip' || ext === '.7z')) return `a RAR archive named ${ext}`
  if (ext === '.7z' && startsWith(head, 0, 'PK\u0003\u0004')) return 'a ZIP archive named .7z'
  if (ext === '.zip' && startsWith(head, 0, '7z\u00bc\u00af\u0027\u001c')) return 'a 7-Zip archive named .zip'
  return null
}

function isZero(buf: Buffer): boolean {
  for (let i = 0; i < buf.length; i++) if (buf[i] !== 0) return false
  return true
}

/** The offset of a zip end record within a buffer, searching from the end. -1 when there is none. */
function findEndRecord(buf: Buffer): number {
  for (let i = buf.length - 22; i >= 0; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) return i
  }
  return -1
}

function slotMet(slot: BiosSlot, names: Map<string, true>): boolean {
  if (slot.names?.some((n) => names.has(n.toLowerCase()))) return true
  if (slot.prefix) {
    for (const lower of names.keys()) {
      if (!lower.startsWith(slot.prefix.toLowerCase())) continue
      if (!slot.exts || slot.exts.some((e) => lower.endsWith(e.toLowerCase()))) return true
    }
  }
  return false
}

// ---- Sheets ----

export interface SheetRef {
  text: string
  start: number
  end: number
}

/** Every file a sheet names, with where its text sits. Only .cue, .gdi and .m3u name files. */
export function sheetRefs(ext: string, text: string): SheetRef[] {
  const out: SheetRef[] = []
  if (ext === '.cue') {
    for (const m of text.matchAll(/^([ \t]*FILE[ \t]+)(?:"([^"\r\n]+)"|(\S+))/gim)) {
      const quoted = m[2] !== undefined
      const body = (quoted ? m[2] : m[3])!
      const start = m.index! + m[1]!.length + (quoted ? 1 : 0)
      out.push({ text: body, start, end: start + body.length })
    }
  } else if (ext === '.gdi') {
    for (const m of text.matchAll(/^[ \t]*\d+[ \t]+\d+[ \t]+\d+[ \t]+\d+[ \t]+("[^"\r\n]*"|\S+)/gm)) {
      const token = m[1]!
      const quoted = token.startsWith('"')
      const body = quoted ? token.slice(1, -1) : token
      const start = m.index! + m[0].length - token.length + (quoted ? 1 : 0)
      out.push({ text: body, start, end: start + body.length })
    }
  } else if (ext === '.m3u') {
    for (const m of text.matchAll(/^([ \t]*)([^#\s][^\r\n]*?)[ \t]*\r?$/gm)) {
      const start = m.index! + m[1]!.length
      out.push({ text: m[2]!, start, end: start + m[2]!.length })
    }
  }
  return out
}

/** The sheet text with each named file replaced. Null when a replacement can't be made safely. */
export function rewriteSheet(ext: string, text: string, rewrites: Map<string, string>): string | null {
  const refs = sheetRefs(ext, text).filter((r) => rewrites.has(r.text))
  if (refs.length === 0) return null
  let out = ''
  let last = 0
  for (const r of refs) {
    const next = rewrites.get(r.text)!
    if (/[\r\n"]/.test(next)) return null
    out += text.slice(last, r.start) + next
    last = r.end
  }
  return out + text.slice(last)
}

/** A sheet path resolved inside the console folder, or null when it leaves it. */
function joinRel(dir: string, ref: string): string | null {
  const cleaned = ref.trim().replace(/\\/g, '/')
  if (!cleaned || cleaned.startsWith('/') || /^[a-z]:/i.test(cleaned)) return null
  const joined = posix.normalize(dir ? `${dir}/${cleaned}` : cleaned)
  if (joined === '.' || joined === '..' || joined.startsWith('../') || joined.startsWith('/')) return null
  return joined
}

function relativeTo(dir: string, target: string): string {
  return posix.relative(dir || '.', target) || posix.basename(target)
}

async function walkFolder(abs: string): Promise<FolderIndex> {
  const files: string[] = []
  const walk = async (dir: string, depth: number): Promise<void> => {
    let entries
    try {
      entries = await readdir(join(abs, dir), { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue
      const rel = dir ? `${dir}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        if (depth < MAX_WALK_DEPTH) await walk(rel, depth + 1)
      } else if (entry.isFile()) {
        files.push(rel)
      }
    }
  }
  await walk('', 0)
  const lower = new Map<string, string>()
  for (const f of files) lower.set(f.toLowerCase(), f)
  return { files, lower }
}

async function readGamelist(folderAbs: string): Promise<string | null> {
  let names: string[]
  try {
    names = await readdir(folderAbs)
  } catch {
    return null
  }
  const name = names.find((n) => n.toLowerCase() === 'gamelist.xml')
  if (!name) return null
  try {
    const info = await stat(join(folderAbs, name))
    if (info.size > MAX_GAMELIST_BYTES) return null
    return (await readFile(join(folderAbs, name))).toString('utf8')
  } catch {
    return null
  }
}

// ---- Log reasons ----

function reasonsFromLog(log: string): string[] {
  const reasons: string[] = []
  if (!log) return reasons
  for (const rule of LOG_RULES) {
    if (GAME_LOG_RULES.has(rule.id) && rule.re.test(log)) reasons.push(rule.title)
  }
  for (const pattern of EXTRA_LOG_PATTERNS) if (pattern.re.test(log)) reasons.push(pattern.reason)
  return reasons
}

function startDetails(record: RecordEntry): string[] {
  const out: string[] = []
  const when = record.lastQuickExit ? new Date(record.lastQuickExit * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : null
  if (record.quickExits >= 2) {
    out.push(`It started and dropped back to the menu ${record.quickExits} times${when ? `, the last time at ${when}` : ''}. This looks like a fault.`)
  } else {
    out.push(`It started and dropped back to the menu once${when ? ` at ${when}` : ''}. It may have been closed on purpose, so this is not counted as a fault.`)
  }
  if (record.oom) out.push('The handheld ran out of memory while it was starting.')
  for (const reason of record.reasons) out.push(`The handheld's log says: ${reason}`)
  return out
}

// ---- Small helpers ----

function code(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory()
  } catch {
    return false
  }
}

export function sha256(text: string | Buffer): string {
  return createHash('sha256').update(text).digest('hex')
}

function hashId(parts: string[]): string {
  return sha256(JSON.stringify(parts)).slice(0, 16)
}
