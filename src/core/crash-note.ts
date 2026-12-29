/*
 * Crash notes (issue #337). When a part of the app fails, one small file is written on this computer: the day, the
 * app version, the system, whether a card job was running, and the cleaned error. The newest 10 are kept.
 *
 * Nothing is sent anywhere. The help bundle (#77) may include the notes, and the person sends that themselves.
 *
 * Every function here is written so it never throws. The note writer runs while the app is failing, so a full or
 * read-only disk becomes a plain "failed" result, never a second crash.
 */
import { cleanLines } from './help-bundle'

export const NOTE_PREFIX = 'crash-'
export const NOTE_SUFFIX = '.json'
export const SEEN_FILE = 'seen.json'
export const KEEP_NOTES = 10
export const MAX_NOTE_TEXT = 4000

export interface CrashNote {
  version: 1
  /** ISO time the note was made. */
  at: string
  /** The day only, YYYY-MM-DD. */
  day: string
  /** App version, as plain text. */
  app: string
  /** Platform and release, as plain text with no host name. */
  system: string
  /** main: the main process. window: a page in the window. renderer: the window's page process stopped. */
  where: 'main' | 'window' | 'renderer'
  /** change: a card job or change was running when it failed. none: nothing was. */
  running: 'change' | 'none'
  /** The cleaned message. */
  message: string
  /** The cleaned stack trace, or '' when there is none. */
  stack: string
}

/** Plain pieces of a name that the cleaning removes from text. Empty or very short names are ignored. */
export interface CleanNames {
  names: string[]
}

const MIN_NAME = 3
/** Windows drive paths. A path may hold spaces; it ends at a colon, a quote, a bracket or the line end. */
const WIN_PATH = /[A-Za-z]:[\\/][^\r\n:"'`<>|()[\]]*/g
/** UNC paths such as \\server\share. */
const UNC_PATH = /\\\\[^\s\\/"'`<>|()[\]]+(?:\\[^\r\n:"'`<>|()[\]]*)?/g
/** file:// addresses, which carry a path. */
const FILE_URL = /file:\/\/[^\r\n\s"'`<>|()]*/gi
/** Posix paths with at least one more slash. The first character must not be part of a word, so "x/y" in prose stays. */
const POSIX_PATH = /(?<![\w:.])\/[^\s/"'`<>|()[\]]+\/[^\r\n:"'`<>|()[\]]*/g
/** Game and card file names, with or without a path. Their names must not reach a note. */
const GAME_FILE = /[^\s/\\"'`<>|()[\]:]+\.(?:zip|7z|rar|iso|bin|cue|chd|cso|pbp|gba|gbc|gb|nes|sfc|smc|md|gen|nds|3ds|psp|rom|cdi|img|mp3|ogg|flac|wav|png|jpg|jpeg|bmp|txt|ini|cfg|srm|sav|state)\b/gi

/** The text of any thrown value, as plain text. Never throws. */
export function describeError(error: unknown): { message: string; stack: string } {
  try {
    if (error instanceof Error) {
      return { message: String(error.message ?? ''), stack: typeof error.stack === 'string' ? error.stack : '' }
    }
    if (typeof error === 'string') return { message: error, stack: '' }
    if (typeof error === 'object' && error !== null) {
      const message = (error as { message?: unknown }).message
      return { message: typeof message === 'string' ? message : 'An error with no message', stack: '' }
    }
    return { message: `An error of type ${typeof error}`, stack: '' }
  } catch {
    return { message: 'An error that could not be described', stack: '' }
  }
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Removes paths, file names and known names from a message or stack, then runs the same line cleaning the help bundle
 * uses (private words, addresses, keys). Never throws. The result is at most MAX_NOTE_TEXT long.
 */
export function cleanCrashText(text: string, known: CleanNames = { names: [] }): string {
  try {
    let out = String(text)
    out = out
      .replace(FILE_URL, '[path]')
      .replace(UNC_PATH, '[path]')
      .replace(WIN_PATH, '[path]')
      .replace(POSIX_PATH, '[path]')
      .replace(GAME_FILE, '[file]')
    const names = [...new Set((known.names ?? []).filter((n) => typeof n === 'string' && n.trim().length >= MIN_NAME))]
      .sort((a, b) => b.length - a.length)
    for (const name of names) {
      out = out.replace(new RegExp(escapeRegExp(name.trim()), 'gi'), '[name]')
    }
    return cleanLines(out).text.slice(0, MAX_NOTE_TEXT)
  } catch {
    return '[the text could not be cleaned, so it is left out]'
  }
}

/** The day, as YYYY-MM-DD, from an ISO time. */
export function dayOf(iso: string): string {
  return /^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10) : 'unknown day'
}

/** Builds a note from any input. Never throws, whatever the input is. */
export function makeNote(input: {
  error: unknown
  where: CrashNote['where']
  running: boolean
  app: string
  system: string
  names: string[]
  now: Date
}): CrashNote {
  let at = ''
  try {
    at = input.now.toISOString()
  } catch {
    at = new Date(0).toISOString()
  }
  const described = describeError(input.error)
  const known = { names: input.names }
  return {
    version: 1,
    at,
    day: dayOf(at),
    app: cleanCrashText(String(input.app ?? ''), { names: [] }).slice(0, 80),
    system: cleanCrashText(String(input.system ?? ''), { names: [] }).slice(0, 120),
    where: input.where,
    running: input.running ? 'change' : 'none',
    message: cleanCrashText(described.message, known),
    stack: cleanCrashText(described.stack, known)
  }
}

/** The name of a note file. Sorts by time, so the newest name is the last one. */
export function noteFileName(at: string, unique: string): string {
  const stamp = at.replace(/[^0-9]/g, '').slice(0, 17) || '0'
  return `${NOTE_PREFIX}${stamp}-${unique.replace(/[^a-z0-9]/gi, '').slice(0, 8) || 'x'}${NOTE_SUFFIX}`
}

export function isNoteName(name: string): boolean {
  return name.startsWith(NOTE_PREFIX) && name.endsWith(NOTE_SUFFIX)
}

/** The file operations the store uses. Tests replace them to simulate a full or read-only disk. */
export interface NoteIo {
  mkdir(dir: string): Promise<unknown>
  writeNew(path: string, text: string): Promise<void>
  list(dir: string): Promise<string[]>
  read(path: string): Promise<string>
  remove(path: string): Promise<void>
}

export type SaveResult = { status: 'saved'; name: string } | { status: 'failed' }

/** Writes one note and keeps the newest KEEP_NOTES. Never throws: a failure is a plain 'failed'. */
export async function saveNote(dir: string, note: CrashNote, io: NoteIo, unique: string): Promise<SaveResult> {
  try {
    await io.mkdir(dir)
    const name = noteFileName(note.at, unique)
    await io.writeNew(joinNote(dir, name), JSON.stringify(note, null, 2) + '\n')
    await pruneNotes(dir, io).catch(() => {})
    return { status: 'saved', name }
  } catch {
    return { status: 'failed' }
  }
}

/** Removes the oldest notes beyond KEEP_NOTES. Only files with the note name are ever removed. */
export async function pruneNotes(dir: string, io: NoteIo): Promise<void> {
  const names = (await io.list(dir)).filter(isNoteName).sort()
  for (const name of names.slice(0, Math.max(0, names.length - KEEP_NOTES))) {
    await io.remove(joinNote(dir, name)).catch(() => {})
  }
}

function joinNote(dir: string, name: string): string {
  return `${dir.replace(/[\\/]+$/, '')}/${name}`
}

export interface ReadNotes {
  /** Readable notes, newest first. */
  notes: { name: string; note: CrashNote }[]
  /** Files with the note name that could not be read or are not a note. They are listed, not hidden. */
  unreadable: number
  /** The newest note file name of all, readable or not. Null when there are none. */
  newestName: string | null
  /** False when the folder itself could not be listed. */
  listed: boolean
}

function isNote(value: unknown): value is CrashNote {
  if (typeof value !== 'object' || value === null) return false
  const v = value as Record<string, unknown>
  return (
    v['version'] === 1 &&
    typeof v['at'] === 'string' &&
    typeof v['day'] === 'string' &&
    typeof v['app'] === 'string' &&
    typeof v['system'] === 'string' &&
    (v['where'] === 'main' || v['where'] === 'window' || v['where'] === 'renderer') &&
    (v['running'] === 'change' || v['running'] === 'none') &&
    typeof v['message'] === 'string' &&
    typeof v['stack'] === 'string'
  )
}

/** Reads every note in the folder. Never throws. A folder that can't be listed gives listed: false, not "no notes". */
export async function readNotes(dir: string, io: NoteIo): Promise<ReadNotes> {
  let names: string[]
  try {
    names = (await io.list(dir)).filter(isNoteName).sort().reverse()
  } catch {
    return { notes: [], unreadable: 0, newestName: null, listed: false }
  }
  const notes: { name: string; note: CrashNote }[] = []
  let unreadable = 0
  for (const name of names) {
    try {
      const parsed: unknown = JSON.parse(await io.read(joinNote(dir, name)))
      if (isNote(parsed)) notes.push({ name, note: parsed })
      else unreadable++
    } catch {
      unreadable++
    }
  }
  return { notes, unreadable, newestName: names[0] ?? null, listed: true }
}

/** Which notes the person has not yet dismissed. Stored as the newest name they dismissed. */
export async function readSeenThrough(dir: string, io: NoteIo): Promise<string | null> {
  try {
    const parsed: unknown = JSON.parse(await io.read(joinNote(dir, SEEN_FILE)))
    const through = (parsed as { through?: unknown }).through
    return typeof through === 'string' && isNoteName(through) ? through : null
  } catch {
    return null
  }
}

export async function markSeen(dir: string, through: string, io: NoteIo): Promise<boolean> {
  try {
    await io.mkdir(dir)
    await io.writeNew(joinNote(dir, SEEN_FILE), JSON.stringify({ through }) + '\n')
    return true
  } catch {
    return false
  }
}

/**
 * The sentence after a crash that happened during a change. `interrupted` is how many change records on the card were
 * left unfinished: 0 means finished, null means no card could be checked.
 */
export function changeSentence(interrupted: number | null): string {
  if (interrupted === null) {
    return "Your card's last change could not be checked, so it may not be finished: connect the card and see History."
  }
  return interrupted > 0
    ? "Your card's last change was not finished: see History."
    : "Your card's last change was finished: see History."
}

/**
 * The lines the start-up banner shows for the notes the person has not dismissed. Plain sentences only.
 * `unsaved` counts notes that could not be written to disk (a full or read-only disk); they are shown until the app closes.
 */
export function bannerLines(unseen: CrashNote[], unreadable: number, change: string | null, unsaved = 0): string[] {
  const lines: string[] = []
  const newest = unseen[0]
  if (newest) {
    lines.push(newest.where === 'main' ? 'The app closed unexpectedly last time.' : 'A part of the app stopped working last time.')
    if (newest.running === 'change' && change) lines.push(change)
    const saved = unseen.length - unsaved
    if (saved > 0) lines.push(`${saved === 1 ? 'A note was kept' : `${saved} notes were kept`} on this computer. Nothing was sent.`)
    if (unsaved > 0) {
      lines.push(
        `${unsaved === 1 ? 'A note' : `${unsaved} notes`} could not be saved on this computer, probably because the disk is full or read-only. ${unsaved === 1 ? 'It is' : 'They are'} shown until you close the app. Nothing was sent.`
      )
    }
  }
  if (unreadable > 0) lines.push(`${unreadable === 1 ? 'One note' : `${unreadable} notes`} could not be read, so ${unreadable === 1 ? 'it is' : 'they are'} left out.`)
  return lines
}

/** Text for the help bundle: every readable note, cleaned again, one after another. Never throws. */
export function notesText(notes: CrashNote[], names: string[]): string {
  try {
    const parts = notes.map((n) => {
      const body = [`${n.at} (${n.where}, ${n.running === 'change' ? 'a change was running' : 'nothing was running'})`, `App ${n.app}, ${n.system}`, cleanCrashText(n.message, { names }), cleanCrashText(n.stack, { names })]
      return body.filter((line) => line !== '').join('\n')
    })
    return parts.length > 0 ? parts.join('\n\n') + '\n' : 'No crash notes are kept on this computer.\n'
  } catch {
    return 'The crash notes could not be read, so they are left out.\n'
  }
}
