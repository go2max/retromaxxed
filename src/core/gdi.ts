import { fileFrames, plainSheetName, type PlanResult } from './cd-cue'
import type { TrackPlan } from './chd'

/*
 * Dreamcast GD-ROM sheets (.gdi): reads the sheet and works out each track's frames and the gap that chdman puts
 * after a track. Pure: it only checks numbers and names. The file reads are in disc-shrink.ts.
 *
 * A sheet is a line with the track count, then one line per track:
 *   number  start-frame  type  sector-size  file-name  file-offset
 * type 4 is a data track, type 0 is an audio track. Only raw 2352-byte sectors and offset 0 are read here.
 *
 * Layout rules, as chdman 0.264 writes them (checked in the tests against chdman itself):
 *   - the single-density area is frames 0 to 44999; track 1 starts at 0 and ends at or before frame 45000;
 *   - every later track starts in the high-density area, at frame 45000 or after;
 *   - track 2 starts at frame 45000. Track 1 is padded with zero frames up to it (chdman's PAD), and the pad counts
 *     in track 1's frames. Tracks after track 2 follow each other with no gap.
 * Sources for these facts: MAME src/lib/util/cdrom.h (gdi_area, the high-density start at frame 45000) and
 * src/tools/chdman.cpp (the sheet, the padding), both BSD-3-Clause. Written from those facts, not copied.
 */

export const SINGLE_DENSITY_END = 45000
const MAX_TRACKS = 99
const SECTOR = 2352
const LINE = /^(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+("([^"]*)"|\S+)\s+(\d+)$/

export interface GdiTrack {
  number: number
  /** First frame of the track on the disc. */
  start: number
  /** Type 4 (data) or 0 (audio), as the sheet gives it. */
  kind: 'data' | 'audio'
  /** File name inside the folder the sheet is in. */
  name: string
}

export interface GdiSheet {
  tracks: GdiTrack[]
}

export type GdiResult = { ok: true; sheet: GdiSheet } | { ok: false; reason: string }

/** Reads a .gdi sheet. Refuses what it does not know, and says why. */
export function parseGdi(text: string): GdiResult {
  const lines = text
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== '')
  if (lines.length === 0) return { ok: false, reason: 'The .gdi sheet is empty.' }
  if (!/^\d+$/.test(lines[0]!)) return { ok: false, reason: 'The .gdi sheet does not start with a track count.' }
  const count = Number(lines[0])
  if (count < 1 || count > MAX_TRACKS) return { ok: false, reason: `The .gdi sheet lists ${count} tracks, which this app does not read.` }
  if (lines.length !== count + 1) return { ok: false, reason: `The .gdi sheet lists ${count} tracks but has ${lines.length - 1} track lines.` }
  const tracks: GdiTrack[] = []
  for (let i = 0; i < count; i++) {
    const m = LINE.exec(lines[i + 1]!)
    if (!m) return { ok: false, reason: `Track line ${i + 1} of the .gdi sheet has a form this app doesn't read.` }
    const number = Number(m[1])
    const start = Number(m[2])
    const type = Number(m[3])
    const sector = Number(m[4])
    const name = m[6] ?? m[5]!
    const offset = Number(m[7])
    if (number !== i + 1) return { ok: false, reason: 'The tracks in the .gdi sheet are not numbered 1, 2, 3 in order.' }
    if (type !== 4 && type !== 0) return { ok: false, reason: `Track ${number} has a type this app doesn't read.` }
    if (sector !== SECTOR) return { ok: false, reason: `Track ${number} has ${sector}-byte sectors. Only raw 2352-byte sectors are read here.` }
    if (offset !== 0) return { ok: false, reason: `Track ${number} starts inside its file, not at the beginning. Not read here.` }
    if (!plainSheetName(name)) return { ok: false, reason: `Track ${number} names a file this app won't open.` }
    tracks.push({ number, start, kind: type === 4 ? 'data' : 'audio', name })
  }
  const names = new Set(tracks.map((t) => t.name.toLowerCase()))
  if (names.size !== tracks.length) return { ok: false, reason: 'Two tracks of the .gdi sheet use the same file. Not read here.' }
  return { ok: true, sheet: { tracks } }
}

/**
 * Works out each track's frames inside its file, the gap after it, and the plan the writer needs. sizes are the track
 * files' sizes, in the sheet's order. Pure.
 */
export function planGdi(sheet: GdiSheet, sizes: number[]): PlanResult {
  if (sizes.length !== sheet.tracks.length) return { ok: false, reason: 'A track file from the .gdi sheet is missing.' }
  const frames: number[] = []
  for (let i = 0; i < sizes.length; i++) {
    const f = fileFrames(sizes[i]!)
    if (f === null) return { ok: false, reason: `${sheet.tracks[i]!.name} is not a whole number of raw CD sectors. Not converted.` }
    frames.push(f)
  }
  const tracks = sheet.tracks
  if (tracks[0]!.start !== 0 || tracks[0]!.kind !== 'data') return { ok: false, reason: 'Track 1 must be a data track at the start of the disc. Not converted.' }
  if (frames[0]! > SINGLE_DENSITY_END) return { ok: false, reason: 'Track 1 runs into the high-density area. Not converted.' }
  const out: TrackPlan[] = []
  for (let i = 0; i < tracks.length; i++) {
    const t = tracks[i]!
    if (i > 0 && t.start < SINGLE_DENSITY_END) {
      return { ok: false, reason: `Track ${t.number} starts before the high-density area (frame ${SINGLE_DENSITY_END}). Not converted.` }
    }
    if (i === 1 && t.start !== SINGLE_DENSITY_END) {
      return { ok: false, reason: `Track 2 must start at frame ${SINGLE_DENSITY_END}, the start of the high-density area. Not converted.` }
    }
    const end = t.start + frames[i]!
    let gap = 0
    if (i + 1 < tracks.length) {
      const next = tracks[i + 1]!.start
      if (i === 0) {
        // The only gap read is track 1's pad up to the high-density area (chdman's PAD). Anything else is refused:
        // a gap between later tracks could be a track file cut short, and that can't be told from a gap.
        if (next < end) return { ok: false, reason: `Track 2 starts inside track 1. Not converted.` }
        gap = next - end
      } else if (next !== end) {
        return { ok: false, reason: `Track ${i + 2} doesn't follow track ${i + 1} directly. A gap there can't be told from a track cut short. Not converted.` }
      }
    }
    out.push({
      number: t.number,
      type: t.kind === 'audio' ? 'AUDIO' : 'MODE1_RAW',
      frames: frames[i]! + gap,
      virtualPregap: 0,
      filePregap: 0,
      gap,
      segments: [{ file: i, start: 0, frames: frames[i]! }]
    })
  }
  return { ok: true, tracks: out }
}
