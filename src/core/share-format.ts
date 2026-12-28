import { isSaveFileName } from './saves'
import { nameProblem } from './archives'
import { groupOf, splitSaveName, type SaveKind } from './save-list'

/*
 * The shared save file's format, and the rules for everything in it that came from a person. Pure: no disk, no
 * Electron. A shared file is a zip holding one "share.json" and the save's own files under "save/". The JSON has a
 * list of every save file with its size and SHA-256, so any change to a file refuses the whole shared file.
 *
 * Notes and details are plain text. They are never links, never markup and never control or direction-changing
 * characters. The app cannot prove who wrote a note, so it never says it can.
 */

export const SHARE_FORMAT = 1
export const SHARE_JSON = 'share.json'
export const SAVE_PREFIX = 'save/'

/** The kinds of save the app works out from file names. A shared file may only say one of these. */
export const KNOWN_KINDS: ReadonlySet<string> = new Set<SaveKind>(['in-game', 'save-state', 'memory-card', 'psp-save', 'other'])
/** The only shape toISOString writes: 2026-01-02T03:04:05.678Z. */
const MADE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/

/** Top-level and detail keys this version knows. Anything else is kept, but never shown as if it were known. */
export const KNOWN_TOP_KEYS = ['format', 'kind', 'made', 'console', 'game', 'save', 'details', 'notes'] as const
export const KNOWN_DETAIL_KEYS = ['date', 'emulator', 'timePlayed', 'progress', 'tags'] as const
export const KNOWN_NOTE_KEYS = ['nick', 'date', 'text'] as const

/** Programs are never saves. Refused by name, and by their first bytes whatever they are called. */
const PROGRAM_NAME = /\.(pbp|prx|elf|sh|exe|bat|cmd|com|js|py|dll|so|bin)$/i

/** A reason when a save file looks like a program, otherwise null. DATA.BIN in a PSP save is fine: it has no program header. */
export function programProblem(rel: string, data: Buffer): string | null {
  const head = data.subarray(0, 4).toString('latin1')
  const startsLikeProgram = head.startsWith('\x7fELF') || head.startsWith('MZ') || head.startsWith('#!') || head.startsWith('\0PBP')
  if (PROGRAM_NAME.test(rel) && !(rel.toLowerCase().endsWith('.bin') && !startsLikeProgram)) return 'A file in this save looks like a program, so it was refused.'
  if (startsLikeProgram) return 'A file in this save looks like a program, so it was refused.'
  return null
}

/** Keeps only the extra keys that are short plain text, finite numbers or booleans, at most 20. The rest are dropped. */
export function keepPlainExtras(value: Record<string, unknown>, known: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  let kept = 0
  for (const [key, v] of Object.entries(value)) {
    if (known.includes(key)) {
      out[key] = v
      continue
    }
    if (kept >= 20) continue
    const plainText = typeof v === 'string' && Array.from(v).length <= 200 && plainTextProblem(v, false) === null
    if (plainText || (typeof v === 'number' && Number.isFinite(v)) || typeof v === 'boolean') {
      out[key] = v
      kept++
    }
  }
  return out
}

export const SHARE_LIMITS = {
  zipBytes: 16 * 1024 * 1024,
  unpackedBytes: 64 * 1024 * 1024,
  entries: 201,
  saveFiles: 200,
  jsonBytes: 512 * 1024,
  notes: 200,
  noteNick: 40,
  noteText: 1000,
  title: 200,
  detailText: 200,
  emulator: 80,
  tags: 20,
  tagText: 40
} as const

export const NOTE_DATE = /^\d{4}-\d{2}-\d{2}$/
const SHA256 = /^[0-9a-f]{64}$/
const BIDI = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/

export interface ShareNote {
  nick: string
  date: string
  text: string
  [extra: string]: unknown
}

export interface ShareFile {
  /** Relative to the save: the file name for most saves, or the path inside a PSP save folder. "/" separated. */
  rel: string
  bytes: number
  sha256: string
}

export interface ShareDetails {
  date?: string
  emulator?: string
  timePlayed?: string
  progress?: string
  tags?: string[]
  [extra: string]: unknown
}

export interface ShareDoc {
  format: number
  kind: 'save-share'
  made: string
  console: string
  game: { title: string; bytes: number | null; sha256: string | null }
  save: { kind: string; stem?: string; folder?: string; files: ShareFile[] }
  details: ShareDetails
  notes: ShareNote[]
  /** The file's JSON as read, so a note can be added and everything else is kept as it was. */
  raw: Record<string, unknown>
}

/** Plain text as typed: no control or direction-changing characters. Line breaks are allowed when `multiline`. */
export function plainTextProblem(text: string, multiline: boolean): string | null {
  if (text.includes('\u0000')) return 'has a character that is not allowed'
  if (multiline ? /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/.test(text) : /[\u0000-\u001f\u007f-\u009f]/.test(text)) {
    return 'has a control character that is not allowed'
  }
  if (BIDI.test(text)) return 'has a direction-changing character that is not allowed'
  return null
}

function chars(text: string): number {
  return Array.from(text).length
}

/** Checks a note the person typed or one read from a shared file. Null when it is fine. */
export function noteProblem(note: { nick: unknown; date: unknown; text: unknown }): string | null {
  if (typeof note.nick !== 'string' || chars(note.nick) < 1 || chars(note.nick) > SHARE_LIMITS.noteNick) return 'has a nickname that is missing or too long'
  if (typeof note.text !== 'string' || chars(note.text) < 1 || chars(note.text) > SHARE_LIMITS.noteText) return 'has text that is missing or too long'
  if (typeof note.date !== 'string' || !NOTE_DATE.test(note.date) || Number.isNaN(Date.parse(note.date))) return 'has a date that is not valid'
  const nickProblem = plainTextProblem(note.nick, false)
  if (nickProblem) return `has a nickname that ${nickProblem}`
  const textProblem = plainTextProblem(note.text, true)
  if (textProblem) return `has text that ${textProblem}`
  return null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function optionalText(value: unknown, max: number): string | undefined | null {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string' || chars(value) > max) return null
  return plainTextProblem(value, false) ? null : value
}

/** Reads and checks share.json. Returns the document, or the plain reason it was refused. Unknown keys are kept. */
export function parseShareDoc(text: string): { ok: true; doc: ShareDoc } | { ok: false; reason: string } {
  if (Buffer.byteLength(text, 'utf8') > SHARE_LIMITS.jsonBytes) return { ok: false, reason: 'The details in this file are too long.' }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return { ok: false, reason: 'The details in this file are damaged, so it was refused.' }
  }
  if (!isRecord(raw)) return { ok: false, reason: 'The details in this file are not in the right shape.' }
  const { format, kind, made, console: consoleName, game, save, details, notes } = raw
  if (typeof format !== 'number' || !Number.isSafeInteger(format) || format < 1) return { ok: false, reason: 'This file has no valid format number.' }
  if (kind !== 'save-share') return { ok: false, reason: 'This is not a shared save.' }
  if (typeof made !== 'string' || !MADE.test(made) || Number.isNaN(Date.parse(made))) return { ok: false, reason: 'The date this file was made is not valid.' }
  if (typeof consoleName !== 'string' || consoleName.length === 0 || chars(consoleName) > SHARE_LIMITS.title) {
    return { ok: false, reason: "The console isn't named in this file." }
  }
  if (!isRecord(game)) return { ok: false, reason: "The game isn't described in this file." }
  const gameTitle = optionalText(game.title, SHARE_LIMITS.title)
  if (typeof game.title !== 'string' || !gameTitle) return { ok: false, reason: "The game's title is missing or not valid." }
  const gameBytes = game.bytes === undefined || game.bytes === null ? null : game.bytes
  if (gameBytes !== null && (typeof gameBytes !== 'number' || !Number.isSafeInteger(gameBytes) || gameBytes < 0)) {
    return { ok: false, reason: "The game's size is not valid." }
  }
  const gameSha = game.sha256 === undefined || game.sha256 === null ? null : game.sha256
  if (gameSha !== null && (typeof gameSha !== 'string' || !SHA256.test(gameSha))) return { ok: false, reason: "The game's checksum is not valid." }

  if (!isRecord(save) || typeof save.kind !== 'string' || !Array.isArray(save.files)) return { ok: false, reason: 'The save in this file is not described.' }
  if (!KNOWN_KINDS.has(save.kind)) return { ok: false, reason: 'This kind of save is not one this app knows.' }
  if (save.files.length === 0 || save.files.length > SHARE_LIMITS.saveFiles) return { ok: false, reason: 'The save in this file has no files, or too many.' }
  const files: ShareFile[] = []
  for (const f of save.files) {
    if (!isRecord(f) || typeof f.rel !== 'string' || typeof f.sha256 !== 'string' || !SHA256.test(f.sha256)) {
      return { ok: false, reason: 'A file in this save has no valid checksum.' }
    }
    if (typeof f.bytes !== 'number' || !Number.isSafeInteger(f.bytes) || f.bytes < 0) return { ok: false, reason: 'A file in this save has no valid size.' }
    if (nameProblem(f.rel) !== null || f.rel.includes('\\')) return { ok: false, reason: 'A file name in this save is not allowed.' }
    files.push({ rel: f.rel, bytes: f.bytes, sha256: f.sha256 })
  }
  const psp = save.kind === 'psp-save'
  if (!psp) {
    const stem = typeof save.stem === 'string' ? save.stem : null
    if (stem === null || stem.length === 0 || stem.includes('/') || nameProblem(stem) !== null) return { ok: false, reason: 'The save name in this file is not allowed.' }
    // The app works out each file's save from its name. Every file must give this save's stem, this kind, and one group.
    const group = groupOf('x', [files[0]!.rel])
    for (const f of files) {
      if (f.rel.includes('/') || !isSaveFileName(f.rel)) return { ok: false, reason: 'A file name in this save is not a save.' }
      if (splitSaveName(f.rel).stem !== stem) return { ok: false, reason: 'A file name in this save does not match its game.' }
      if (groupOf('x', [f.rel]).group !== group.group) return { ok: false, reason: 'The files in this save belong to more than one save.' }
    }
    if (group.kind !== save.kind) return { ok: false, reason: 'The kind of this save does not match its files.' }
  } else {
    if (typeof save.folder !== 'string' || save.folder.includes('/') || nameProblem(save.folder) !== null) return { ok: false, reason: 'The PSP save folder name is not allowed.' }
    for (const f of files) {
      if (!f.rel.startsWith(save.folder + '/')) return { ok: false, reason: 'A file in this PSP save is outside its folder.' }
      if (f.rel.split('/').length > 3) return { ok: false, reason: 'A file in this PSP save is in a folder deeper than PSP saves use.' }
    }
  }

  const detailsRaw = details === undefined ? {} : details
  if (!isRecord(detailsRaw)) return { ok: false, reason: 'The details in this file are not in the right shape.' }
  const shareDetails = parseDetails(detailsRaw)
  if (shareDetails === null) return { ok: false, reason: 'A detail in this file is too long or not plain text.' }

  if (notes !== undefined && (!Array.isArray(notes) || notes.length > SHARE_LIMITS.notes)) return { ok: false, reason: 'There are too many notes in this file.' }
  const noteList: ShareNote[] = []
  for (const n of notes ?? []) {
    if (!isRecord(n)) return { ok: false, reason: 'A note in this file is not in the right shape.' }
    const problem = noteProblem(n as { nick: unknown; date: unknown; text: unknown })
    if (problem) return { ok: false, reason: `A note in this file ${problem}, so the file was refused.` }
    noteList.push({ ...n, nick: n.nick as string, date: n.date as string, text: n.text as string })
  }

  return {
    ok: true,
    doc: {
      format,
      kind: 'save-share',
      made,
      console: consoleName,
      game: { title: gameTitle, bytes: gameBytes, sha256: gameSha },
      save: { ...save, kind: save.kind, files } as ShareDoc['save'],
      details: shareDetails,
      notes: noteList,
      raw
    }
  }
}

function parseDetails(raw: Record<string, unknown>): ShareDetails | null {
  // Keys this version doesn't know are kept as they are. Known keys are checked below.
  const out: ShareDetails = { ...raw }
  const date = raw.date
  if (date !== undefined && (typeof date !== 'string' || !NOTE_DATE.test(date))) return null
  if (date === undefined) delete out.date
  else out.date = date as string
  for (const [key, max] of [
    ['emulator', SHARE_LIMITS.emulator],
    ['timePlayed', SHARE_LIMITS.detailText],
    ['progress', SHARE_LIMITS.detailText]
  ] as const) {
    const value = optionalText(raw[key], max)
    if (value === null) return null
    if (value === undefined) delete out[key]
    else out[key] = value
  }
  if (raw.tags !== undefined) {
    if (!Array.isArray(raw.tags) || raw.tags.length > SHARE_LIMITS.tags) return null
    const tags: string[] = []
    for (const t of raw.tags) {
      const tag = optionalText(t, SHARE_LIMITS.tagText)
      if (!tag) return null
      tags.push(tag)
    }
    out.tags = tags
  } else delete out.tags
  return out
}

/** Lower case, accents removed, spaces collapsed. "Pokémon" and "Pokemon" compare equal. */
export function normalizeTitle(title: string): string {
  return title
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[\s_]+/g, ' ')
    .trim()
}

/**
 * One cell for the spreadsheet. Text that starts with = + - or @ gets an apostrophe first, so a spreadsheet can't run
 * it as a formula. Cells with commas, quotes or line breaks are quoted.
 */
export function csvCell(value: string | number | null): string {
  if (value === null) return ''
  let text = typeof value === 'number' ? String(value) : value.normalize('NFC')
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) text = "'" + text
  if (/[",\r\n]/.test(text) || /^\s|\s$/.test(text)) return '"' + text.replace(/"/g, '""') + '"'
  return text
}

export function csvLine(cells: (string | number | null)[]): string {
  return cells.map(csvCell).join(',')
}
