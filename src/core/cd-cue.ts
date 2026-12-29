import type { Segment, TrackPlan, TrackType } from './chd'
import { SECTOR_BYTES } from './chd'

/*
 * Reads a .cue sheet for the CD writer. Strict: anything this app doesn't know how to write is refused with a plain
 * sentence, never guessed. Only reads text; no file is opened here.
 *
 * Accepted: FILE "name" BINARY (one or more), TRACK nn MODE1/2352 | MODE2/2352 | AUDIO, INDEX 00 and INDEX 01,
 * PREGAP mm:ss:ff before INDEX 01 (a pregap that is not in the file), and text lines (REM, TITLE, PERFORMER,
 * SONGWRITER, CATALOG, ISRC), which are ignored.
 */

export interface CueFile {
  /** The name as the sheet writes it, with no folder part. */
  name: string
}

export interface CueTrack {
  number: number
  type: TrackType
  file: number
  /** Frame inside the file for INDEX 00, or null. */
  index0: number | null
  /** Frame inside the file for INDEX 01. */
  index1: number | null
  /** Frames of a PREGAP line (not in the file), or null. */
  pregap: number | null
}

export interface CueSheet {
  files: CueFile[]
  tracks: CueTrack[]
}

export type CueResult = { ok: true; sheet: CueSheet } | { ok: false; reason: string }

const MAX_CUE_BYTES = 256 * 1024
const MAX_TRACKS = 99
const TEXT_LINES = new Set(['REM', 'TITLE', 'PERFORMER', 'SONGWRITER', 'CATALOG', 'ISRC'])

/** A plain file name inside the folder the sheet is in. Folders, dots and links are refused. */
export function plainSheetName(name: string): boolean {
  if (name.length === 0 || name.length > 200) return false
  if (/[\\/\0-\x1f]/.test(name)) return false
  if (name === '.' || name === '..' || name.startsWith('.')) return false
  return true
}

/** Frames from mm:ss:ff, or null when the text isn't a valid time. */
export function parseMsf(text: string): number | null {
  const m = /^(\d{1,3}):(\d{2}):(\d{2})$/.exec(text)
  if (!m) return null
  const mm = Number(m[1])
  const ss = Number(m[2])
  const ff = Number(m[3])
  if (ss >= 60 || ff >= 75) return null
  return (mm * 60 + ss) * 75 + ff
}

export function parseCue(text: string): CueResult {
  if (Buffer.byteLength(text, 'utf8') > MAX_CUE_BYTES) return { ok: false, reason: 'The .cue sheet is too big to read.' }
  const files: CueFile[] = []
  const tracks: CueTrack[] = []
  let current: CueTrack | null = null
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/)
  for (const raw of lines) {
    const line = raw.trim()
    if (line === '') continue
    const word = line.split(/\s+/)[0]!.toUpperCase()
    if (TEXT_LINES.has(word)) continue
    if (word === 'FILE') {
      const m = /^FILE\s+(?:"([^"]*)"|(\S+))\s+(\S+)$/i.exec(line)
      if (!m) return { ok: false, reason: "A FILE line in the .cue sheet isn\'t written in a way this app reads." }
      const name = m[1] ?? m[2] ?? ''
      if (m[3]!.toUpperCase() !== 'BINARY') return { ok: false, reason: `The .cue sheet uses a ${m[3]} file type. Only BINARY files are converted.` }
      if (!plainSheetName(name)) return { ok: false, reason: 'A file name in the .cue sheet points outside its folder. Not converted.' }
      files.push({ name })
      current = null
      continue
    }
    if (word === 'TRACK') {
      const m = /^TRACK\s+(\d{1,3})\s+(\S+)$/i.exec(line)
      if (!m) return { ok: false, reason: "A TRACK line in the .cue sheet isn\'t written in a way this app reads." }
      const number = Number(m[1])
      const kind = m[2]!.toUpperCase()
      if (files.length === 0) return { ok: false, reason: 'A TRACK line comes before any FILE line. Not converted.' }
      const type: TrackType | null = kind === 'MODE1/2352' ? 'MODE1_RAW' : kind === 'MODE2/2352' ? 'MODE2_RAW' : kind === 'AUDIO' ? 'AUDIO' : null
      if (type === null) return { ok: false, reason: `Track ${number} is a kind this app doesn\'t convert (${m[2]}). Not converted.` }
      if (number !== tracks.length + 1 || number > MAX_TRACKS) return { ok: false, reason: 'The tracks in the .cue sheet are not numbered 1, 2, 3 in order. Not converted.' }
      current = { number, type, file: files.length - 1, index0: null, index1: null, pregap: null }
      tracks.push(current)
      continue
    }
    if (word === 'INDEX') {
      const m = /^INDEX\s+(\d{2})\s+(\d{1,3}:\d{2}:\d{2})$/i.exec(line)
      if (!m || !current) return { ok: false, reason: "An INDEX line in the .cue sheet isn\'t written in a way this app reads." }
      const at = parseMsf(m[2]!)
      if (at === null) return { ok: false, reason: 'An INDEX time in the .cue sheet is not a valid time. Not converted.' }
      if (m[1] === '00') {
        if (current.index0 !== null || current.index1 !== null) return { ok: false, reason: 'INDEX 00 comes in the wrong place in the .cue sheet. Not converted.' }
        current.index0 = at
      } else if (m[1] === '01') {
        if (current.index1 !== null) return { ok: false, reason: 'A track has two INDEX 01 lines. Not converted.' }
        current.index1 = at
      } else return { ok: false, reason: 'The .cue sheet has an INDEX this app doesn\'t read. Not converted.' }
      continue
    }
    if (word === 'PREGAP') {
      const m = /^PREGAP\s+(\d{1,3}:\d{2}:\d{2})$/i.exec(line)
      if (!m || !current) return { ok: false, reason: "A PREGAP line in the .cue sheet isn\'t written in a way this app reads." }
      if (current.pregap !== null || current.index1 !== null || current.index0 !== null) {
        return { ok: false, reason: 'A PREGAP line comes in the wrong place in the .cue sheet. Not converted.' }
      }
      const at = parseMsf(m[1]!)
      if (at === null) return { ok: false, reason: 'A PREGAP time in the .cue sheet is not a valid time. Not converted.' }
      current.pregap = at
      continue
    }
    return { ok: false, reason: `The .cue sheet has a line this app doesn\'t read (${word}). Not converted.` }
  }
  if (files.length === 0 || tracks.length === 0) return { ok: false, reason: 'The .cue sheet has no tracks. Not converted.' }
  const used = new Set(tracks.map((t) => t.file))
  if (files.some((_, i) => !used.has(i))) return { ok: false, reason: 'The .cue sheet names a file that no track uses. Not converted.' }
  return { ok: true, sheet: { files, tracks } }
}

/** Frames of each file, from its size: an error text when a file isn't a whole number of raw sectors. */
export function fileFrames(bytes: number): number | null {
  if (!Number.isSafeInteger(bytes) || bytes <= 0 || bytes % SECTOR_BYTES !== 0) return null
  return bytes / SECTOR_BYTES
}

export type PlanResult = { ok: true; tracks: TrackPlan[] } | { ok: false; reason: string }

/**
 * Works out each track's frames inside its file, from the sheet's times and the file sizes. A track runs from its
 * INDEX 00 (or INDEX 01 when there is none) to the next track's start in the same file, or to the end of the file.
 * An INDEX 00 pregap is part of the track's data; a PREGAP line is not (it is only recorded).
 */
export function planCue(sheet: CueSheet, sizes: number[]): PlanResult {
  if (sizes.length !== sheet.files.length) return { ok: false, reason: 'A file from the .cue sheet is missing.' }
  const frames = sizes.map(fileFrames)
  for (let i = 0; i < frames.length; i++) {
    if (frames[i] === null) return { ok: false, reason: `${sheet.files[i]!.name} is not a whole number of raw CD sectors. Not converted.` }
  }
  const perFile = new Map<number, CueTrack[]>()
  for (const t of sheet.tracks) perFile.set(t.file, [...(perFile.get(t.file) ?? []), t])
  const out = new Map<number, TrackPlan>()
  for (const [file, list] of perFile) {
    const total = frames[file]!
    const starts: number[] = []
    for (const t of list) {
      if (t.index1 === null) return { ok: false, reason: `Track ${t.number} has no INDEX 01. Not converted.` }
      if (t.index0 !== null && t.index0 > t.index1) return { ok: false, reason: `Track ${t.number} starts after its INDEX 01. Not converted.` }
      starts.push(t.index0 ?? t.index1)
    }
    if (starts[0] !== 0) return { ok: false, reason: 'The first track in a file does not start at the beginning of the file. Not converted.' }
    for (let i = 1; i < starts.length; i++) {
      if (starts[i]! <= starts[i - 1]!) return { ok: false, reason: 'The tracks in a file are not in order. Not converted.' }
    }
    for (let i = 0; i < list.length; i++) {
      const t = list[i]!
      // chdman can't read a PREGAP line on a track that has another track after it in the same file. Refused.
      if (t.pregap !== null && i + 1 < list.length) {
        return { ok: false, reason: `Track ${t.number} has a PREGAP line and another track after it in the same file. Not converted.` }
      }
      const start = starts[i]!
      const end = i + 1 < list.length ? starts[i + 1]! : total
      if (end > total) return { ok: false, reason: `Track ${t.number} runs past the end of its file. Not converted.` }
      if (end <= start) return { ok: false, reason: `Track ${t.number} is empty. Not converted.` }
      const filePregap = t.index0 !== null ? t.index1! - t.index0 : 0
      out.set(t.number, {
        number: t.number,
        type: t.type,
        frames: end - start,
        virtualPregap: t.pregap ?? 0,
        filePregap,
        segments: [{ file, start, frames: end - start } as Segment]
      })
    }
  }
  const tracks = sheet.tracks.map((t) => out.get(t.number)!)
  return { ok: true, tracks }
}
