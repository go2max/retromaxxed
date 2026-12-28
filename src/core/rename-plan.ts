import { posix } from 'node:path'
import { scanGameList } from './gamelist-edit'
import { isSaveFileName } from './saves'
import { splitSaveName } from './save-list'

/*
 * Works out a rename of one game, and everything tied to its old name, as a preview. Pure: it reads nothing
 * and writes nothing. Applying it needs one change record that holds both the moves and the text edits, with
 * one Undo, which changes.ts does not have yet (see the work log).
 *
 * All paths are relative to the console folder, with "/" separators.
 */

/** How the checksum check matched the file. Only a whole-file match may rename. */
export type MatchKind = 'whole-file' | 'header-skipped' | 'archive-record'

export interface RenameInput {
  /** True for arcade sets, which depend on files beside each other. Never renamed here. */
  arcade: boolean
  /** The game's path inside the console folder, for example "USA/Game.sfc". */
  file: string
  /** The name the checksum list gives, without its extension. */
  newStem: string
  /**
   * Where the new name comes from. 'checksum': the list matched this file's bytes, and matchedAs says how.
   * 'number-prefix': the new name is this file's own name with its number taken off (a separate reason,
   * not a checksum match). matchedAs is not read then.
   */
  nameFrom?: 'checksum' | 'number-prefix'
  matchedAs?: MatchKind
  /** Every file path inside the console folder (the card's own names). */
  files: string[]
  /** Text of gamelist.xml in the console folder, or null when there is none. */
  gamelist: string | null
  /** Text of each .cue, .gdi or .m3u in the folder, keyed by its path. */
  sheets: Map<string, string>
}

export interface RenameMove {
  from: string
  to: string
}

export interface RenameEdit {
  /** The text file changed, as a path inside the console folder. */
  path: string
  before: string
  after: string
}

export interface RenamePlan {
  ok: boolean
  /** Plain sentences, one per reason the rename is refused. Empty when ok. */
  refusals: string[]
  moves: RenameMove[]
  edits: RenameEdit[]
  /** Things looked at and left alone, in plain words. */
  notes: string[]
}

/** Folders where pictures and videos for games are kept. Matched by name only. */
const MEDIA_FOLDERS = new Set(['images', 'videos', 'media', 'manuals', 'downloaded_images'])
const SHEET = /\.(cue|gdi|m3u)$/i
const MAX_NAME_LENGTH = 200
/** Characters FAT and exFAT forbid, plus & ' which gamelist.xml writes awkwardly. */
const FORBIDDEN = /[\\/:*?"<>|&'\u0000-\u001f\u007f]/
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i
const MEDIA_TAG = /<(image|video|marquee|thumbnail|manual)>([^<]*)<\/\1>/g

/** The slice of a text, used to read one entry. */
function text(source: string, start: number, end: number): string {
  return source.slice(start, end)
}

function refused(reason: string): RenamePlan {
  return { ok: false, refusals: [reason], moves: [], edits: [], notes: [] }
}

/** Why a name can't be used on the card, or null when it can. The name is given without its extension. */
export function stemRefusal(stem: string): string | null {
  if (typeof stem !== 'string' || stem.trim().length === 0) return 'The new name is empty.'
  if (stem.length > MAX_NAME_LENGTH) return `The new name is longer than ${MAX_NAME_LENGTH} characters.`
  if (FORBIDDEN.test(stem)) return 'The new name has a character the card does not allow (\\ / : * ? " < > | & \' or a control character).'
  if (stem !== stem.trim() || stem.endsWith('.')) return 'The new name can not start or end with a space, or end with a dot.'
  if (stem.startsWith('.')) return 'The new name can not start with a dot.'
  if (RESERVED.test(stem.split('.')[0]!)) return `${stem} is a name the card reserves.`
  return null
}

function safeRelative(path: unknown): path is string {
  if (typeof path !== 'string' || path.length === 0) return false
  if (path.startsWith('/') || path.includes('\\') || path.includes('\u0000')) return false
  return path.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..')
}

function splitName(path: string): { dir: string; base: string; ext: string; stem: string } {
  const base = posix.basename(path)
  const ext = posix.extname(base)
  return { dir: posix.dirname(path), base, ext, stem: base.slice(0, base.length - ext.length) }
}

/** The path in a sheet or gamelist.xml, with "./" and "\" removed, so it can be compared with a card path. */
function normal(path: string): string {
  return path.replace(/\\/g, '/').replace(/^(\.\/)+/, '')
}

/**
 * Plans renaming one game to `newStem`. Refuses, with reasons, unless every check passes. A plan that is ok lists
 * every move and text edit, and undo for all of them is one change (not built yet).
 */
export function planRename(input: RenameInput): RenamePlan {
  if (input.arcade) return refused('This is an arcade set. Arcade sets are not renamed here.')
  if (input.nameFrom !== undefined && input.nameFrom !== 'checksum' && input.nameFrom !== 'number-prefix') {
    return refused('The new name has no known source, so nothing is renamed.')
  }
  if (!safeRelative(input.file)) return refused('The file has a path this app will not change.')
  if ((input.nameFrom ?? 'checksum') === 'checksum' && input.matchedAs !== 'whole-file') {
    return refused('Only an exact match of the whole file can be renamed. This one matched after a header was skipped or from an archive record.')
  }
  if (!Array.isArray(input.files)) return refused("The folder's files couldn't be listed.")
  for (const f of input.files) {
    if (!safeRelative(f)) return refused('A file in this folder has a path this app will not change.')
  }
  if (!input.files.includes(input.file)) return refused('That file is no longer in the folder.')

  let stem = input.newStem
  const old = splitName(input.file)
  // A name typed with the old extension keeps that extension once, without doubling it.
  if (old.ext && stem.toLowerCase().endsWith(old.ext.toLowerCase())) stem = stem.slice(0, stem.length - old.ext.length)
  const stemProblem = stemRefusal(stem)
  if (stemProblem) return refused(stemProblem)

  if (SHEET.test(old.base)) {
    return refused(`${old.base} is a sheet for a multi-file game. Renaming sheets is not handled yet.`)
  }

  const target = posix.join(old.dir, stem + old.ext)
  if (target === input.file) return refused('The file already has this name.')
  if (target.toLowerCase() === input.file.toLowerCase()) {
    return refused('The new name only differs in capitals. The card can not tell these apart, so this is refused.')
  }

  const lowerNames = new Map<string, string>()
  for (const f of input.files) lowerNames.set(f.toLowerCase(), f)
  const takenBy = (path: string): string | undefined => lowerNames.get(path.toLowerCase())

  // Any other file with the old stem that is not a save would be left behind as a different game.
  const stemLower = old.stem.toLowerCase()
  const sameStemElse = input.files.filter((f) => {
    if (f === input.file) return false
    const s = splitName(f)
    return s.dir === old.dir && s.stem.toLowerCase() === stemLower && !isSaveFileName(s.base)
  })
  if (sameStemElse.length > 0) {
    return refused(`${posix.basename(sameStemElse[0]!)} has the same name in this folder, so the game is not renamed.`)
  }

  // Multi-file games: a sheet that names this file means the game has other parts.
  for (const [path, text] of input.sheets) {
    const base = posix.basename(input.file).toLowerCase()
    if (!/\.(cue|gdi)$/i.test(path)) continue
    const names = text.split(/\r?\n/).some((line) => line.toLowerCase().includes(base))
    if (names) return refused(`${old.base} is part of a multi-file game (${posix.basename(path)}). Every part has to be renamed together, which is not handled yet.`)
  }

  const moves: RenameMove[] = [{ from: input.file, to: target }]
  const notes: string[] = []
  const refusals: string[] = []
  const isMediaPath = (f: string): boolean => f.split('/').slice(0, -1).some((p) => MEDIA_FOLDERS.has(p))

  // Stems of the other games in this folder. A save is only ever this game's when its own stem is this game's stem.
  const gameStems = new Set<string>()
  for (const f of input.files) {
    if (f === input.file || isSaveFileName(posix.basename(f)) || isMediaPath(f)) continue
    gameStems.add(splitName(f).stem.toLowerCase())
  }

  // Saves and savestates: only those whose stem (as splitSaveName reads it) is exactly this game's stem.
  for (const f of input.files) {
    const s = splitName(f)
    if (s.dir !== old.dir || f === input.file || !isSaveFileName(s.base)) continue
    const owner = splitSaveName(s.base).stem.toLowerCase()
    if (owner === stemLower) {
      // The rest of the name, for example ".srm", ".state1" or ".state1.png", keeps its own capitals.
      moves.push({ from: f, to: posix.join(old.dir, stem + s.base.slice(old.stem.length)) })
      continue
    }
    const related = s.base.toLowerCase().startsWith(stemLower) && /^[._ ]/.test(s.base.slice(old.stem.length))
    if (!related) continue
    if (gameStems.has(owner)) {
      notes.push(`${s.base} belongs to another game, so it stays where it is.`)
      continue
    }
    refusals.push(`${s.base} may be a save of this game, and it is not clear whose it is, so nothing is renamed.`)
  }
  if (refusals.length > 0) return { ok: false, refusals, moves: [], edits: [], notes }

  // Pictures and videos: the same stem under a media folder. Kept where they are when another game or another
  // gamelist entry uses them too, and this game's tag keeps pointing at them.
  const entries = input.gamelist !== null ? scanGameList(input.gamelist) : []
  if (input.gamelist !== null && entries.length === 0 && /<game[\s>]/.test(input.gamelist)) {
    return refused("gamelist.xml couldn't be read, so no game is renamed. Check the file on the computer first.")
  }
  const otherUses = new Set<string>()
  for (const entry of entries) {
    if (normal(entry.path) === input.file) continue
    for (const m of text(input.gamelist!, entry.start, entry.end).matchAll(MEDIA_TAG)) otherUses.add(normal(m[2]!).toLowerCase())
  }
  const sameStemOtherFolder = input.files.some((f) => {
    const sf = splitName(f)
    return f !== input.file && !isSaveFileName(sf.base) && !isMediaPath(f) && sf.stem.toLowerCase() === stemLower && sf.dir.toLowerCase() !== old.dir.toLowerCase()
  })
  const keptPictures = new Set<string>()
  for (const f of input.files) {
    if (f === input.file || !isMediaPath(f)) continue
    const s = splitName(f)
    if (s.stem.toLowerCase() !== stemLower) continue
    if (sameStemOtherFolder || otherUses.has(f.toLowerCase())) {
      keptPictures.add(f.toLowerCase())
      notes.push(`${s.base} is also used by another game or entry, so it stays where it is.`)
      continue
    }
    moves.push({ from: f, to: posix.join(s.dir, stem + s.ext) })
  }

  for (const m of moves) {
    const hit = takenBy(m.to)
    if (hit !== undefined && !moves.some((other) => other.from === hit)) {
      refusals.push(`${posix.basename(m.to)} is already in use, so nothing is renamed.`)
    }
  }
  if (refusals.length > 0) return { ok: false, refusals, moves: [], edits: [], notes: [] }

  const edits: RenameEdit[] = []

  // gamelist.xml: the entry's path, and any picture or video tag that uses the old stem.
  if (input.gamelist !== null) {
    const text = input.gamelist
    let next = text
    const pending: { start: number; end: number; value: string }[] = []
    for (const entry of entries) {
      if (normal(entry.path) !== input.file) continue
      if (!entry.pathTag || entry.pathTag.innerStart === null || entry.pathTag.innerEnd === null) {
        return refused('A gamelist.xml entry for this game has no path tag, so it is not renamed.')
      }
      const inner = text.slice(entry.pathTag.innerStart, entry.pathTag.innerEnd)
      if (!inner.endsWith(old.base)) return refused("A gamelist.xml entry's path doesn't match the file name, so it is not renamed.")
      pending.push({
        start: entry.pathTag.innerStart,
        end: entry.pathTag.innerEnd,
        value: inner.slice(0, inner.length - old.base.length) + target.split('/').pop()!
      })
      // Picture and video tags inside the same entry.
      const body = text.slice(entry.start, entry.end)
      for (const m of body.matchAll(MEDIA_TAG)) {
        const value = m[2]!
        if (keptPictures.has(normal(value).toLowerCase())) continue
        const valueBase = posix.basename(value)
        const valueExt = posix.extname(valueBase)
        const valueStem = valueBase.slice(0, valueBase.length - valueExt.length)
        if (valueStem.toLowerCase() !== stemLower) continue
        const innerStart = entry.start + m.index! + m[0].indexOf('>') + 1
        const dirPart = value.slice(0, value.length - valueBase.length)
        pending.push({ start: innerStart, end: innerStart + value.length, value: dirPart + stem + valueExt })
      }
    }
    if (pending.length === 0) notes.push('No gamelist.xml entry names this game, so the file is renamed without one.')
    for (const p of pending.sort((a, b) => b.start - a.start)) next = next.slice(0, p.start) + p.value + next.slice(p.end)
    if (pending.length > 0) edits.push({ path: 'gamelist.xml', before: text, after: next })
  } else {
    notes.push('There is no gamelist.xml in this folder, so no entry is changed.')
  }

  // .m3u playlists that list this file by path.
  for (const [path, text] of input.sheets) {
    if (!/\.m3u$/i.test(path)) continue
    // Split on "\n" only, so a "\r" at each line end stays where it is.
    const lines = text.split('\n')
    let changed = false
    const out = lines.map((line) => {
      const trimmed = line.trim()
      if (normal(trimmed) !== input.file) return line
      changed = true
      const lead = line.slice(0, line.indexOf(trimmed))
      const tail = line.slice(lead.length + trimmed.length)
      return lead + trimmed.slice(0, trimmed.length - old.base.length) + target.split('/').pop()! + tail
    })
    if (changed) edits.push({ path, before: text, after: out.join('\n') })
  }
  return { ok: true, refusals: [], moves, edits, notes }
}
