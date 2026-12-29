import { createHash } from 'node:crypto'
import { lstat, open, readdir, readFile } from 'node:fs/promises'
import { posix } from 'node:path'
import { XMLParser } from 'fast-xml-parser'
import { checkDrive } from './safety'
import { gamesPartitions } from './scan'
import type { Drive, Partition } from './types'

/*
 * Menu sounds of each EmulationStation theme on the card: the <sound> elements and the textlist "scrollSound"
 * property. The theme documentation says these files must be .wav. This file only reads the card, and checks a
 * replacement's header before the replacement is written (changes.ts does the write and the undo).
 * Each theme's sound files are inside that theme's folder; a path that leaves the folder is not followed.
 */

export const THEMES_FOLDER = 'themes'
/** A menu sound is a short clip. Anything larger is refused for replacement. */
export const MAX_SOUND_BYTES = 2 * 1024 * 1024
export const SOUND_LIMITS = {
  maxThemes: 200,
  maxXmlFiles: 300,
  maxXmlBytes: 512 * 1024,
  maxFolderDepth: 4,
  maxEntries: 2000,
  maxNodeDepth: 60
} as const

export type SoundKind = 'scroll' | 'back' | 'launch' | 'open' | 'other'
export type SoundStatus = 'ok' | 'missing' | 'not-wav' | 'unresolved'

export interface SoundEntry {
  /** Position in the list the window was given. The window sends this number back, never a path. */
  id: number
  theme: string
  /** The name the theme gives it (the element's name), or "<name> scroll sound" for a list's scroll sound. */
  label: string
  kind: SoundKind
  /** Theme-relative path, "/" separated. Null when it could not be worked out. */
  path: string | null
  bytes: number
  status: SoundStatus
  /** Plain words, shown when the entry is not ok. */
  reason: string | null
  /** The other labels that use the same file in this theme. Empty when used once. */
  alsoUsedBy: string[]
}

export interface ThemeSounds {
  theme: string
  /** ok: read. unreadable: a theme file could not be read, so this theme is not judged. */
  state: 'ok' | 'unreadable'
  sounds: SoundEntry[]
  notes: string[]
}

export interface SoundListing {
  state: 'ok' | 'no-themes' | 'refused'
  themes: ThemeSounds[]
  message: string | null
}

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  processEntities: false,
  htmlEntities: false,
  parseTagValue: false,
  trimValues: true,
  isArray: (name) => ['sound', 'textlist', 'view', 'element'].includes(name)
})

type Node = Record<string, unknown>

/** Sorts a sound by its label. Plain words: scroll, back, launch, open, or other. */
export function soundKind(label: string): SoundKind {
  const text = label.toLowerCase()
  if (/scroll/.test(text)) return 'scroll'
  if (/back|cancel/.test(text)) return 'back'
  if (/launch|start|game/.test(text)) return 'launch'
  if (/open|enter|select|menu|confirm|accept/.test(text)) return 'open'
  return 'other'
}

export const KIND_WORDS: Record<SoundKind, string> = {
  scroll: 'Scroll',
  back: 'Back',
  launch: 'Launch',
  open: 'Open menu or select',
  other: 'Other'
}

/**
 * Works out the menu sounds of one theme from its XML text and the list of files it holds.
 * `xml` maps each XML file's path (theme-relative, "/" separated) to its text. `files` lists every file in the
 * theme, same form. Pure: no disk access, so tests can use made-up themes. Ids are not set here.
 */
export function analyseSounds(theme: string, xml: Map<string, string>, files: Map<string, number>): ThemeSounds {
  const notes: string[] = []
  const unreadable: string[] = []
  const raw: { label: string; file: string; path: string | null; unresolved: string | null }[] = []

  for (const [file, text] of xml) {
    if (text === '') {
      unreadable.push(file)
      continue
    }
    if (/<!DOCTYPE|<!ENTITY/i.test(text)) {
      unreadable.push(file)
      continue
    }
    let doc: Node
    try {
      doc = parser.parse(text) as Node
    } catch {
      unreadable.push(file)
      continue
    }
    if (typeof doc.theme !== 'object' || doc.theme === null) continue
    collect(doc.theme as Node, file, raw, 0)
  }

  const byPath = new Map<string, string[]>()
  for (const item of raw) {
    if (item.path !== null) byPath.set(item.path, [...(byPath.get(item.path) ?? []), item.label])
  }

  const sounds: Omit<SoundEntry, 'id'>[] = []
  for (const item of raw.slice(0, SOUND_LIMITS.maxEntries)) {
    const kind = soundKind(item.label)
    if (item.path === null) {
      sounds.push({ theme, label: item.label, kind, path: null, bytes: 0, status: 'unresolved', reason: item.unresolved ?? "Couldn't work out which file this is.", alsoUsedBy: [] })
      continue
    }
    if (!/\.wav$/i.test(item.path)) {
      sounds.push({ theme, label: item.label, kind, path: item.path, bytes: 0, status: 'not-wav', reason: 'Not a .wav file. The theme documentation lists only .wav, so this one is left alone.', alsoUsedBy: [] })
      continue
    }
    const size = files.get(item.path)
    const others = (byPath.get(item.path) ?? []).filter((label) => label !== item.label)
    if (size === undefined) {
      sounds.push({ theme, label: item.label, kind, path: item.path, bytes: 0, status: 'missing', reason: "The file isn't on the card.", alsoUsedBy: others })
      continue
    }
    sounds.push({ theme, label: item.label, kind, path: item.path, bytes: size, status: 'ok', reason: null, alsoUsedBy: others })
  }

  if (sounds.length === 0) notes.push('No menu sound is named in this theme.')
  if (unreadable.length > 0) notes.push(`Not read (too big, has entities, or empty): ${unreadable.join(', ')}. Sounds in these files are not shown.`)
  if (raw.length > SOUND_LIMITS.maxEntries) notes.push(`Only the first ${SOUND_LIMITS.maxEntries} sounds are shown.`)
  return { theme, state: unreadable.length > 0 ? 'unreadable' : 'ok', sounds: sounds.map((s, i) => ({ ...s, id: i })) as SoundEntry[], notes }
}

interface Raw {
  label: string
  file: string
  path: string | null
  unresolved: string | null
}

function collect(node: Node, file: string, out: Raw[], depth: number): void {
  if (depth > SOUND_LIMITS.maxNodeDepth) return
  for (const [key, value] of Object.entries(node)) {
    if (key.startsWith('@_') || typeof value !== 'object' || value === null) continue
    for (const item of Array.isArray(value) ? value : [value]) {
      if (typeof item !== 'object' || item === null) continue
      const obj = item as Node
      if (key === 'sound') {
        const name = String(obj['@_name'] ?? '').trim() || 'unnamed sound'
        const resolved = resolvePath(file, textOf(obj.path))
        out.push({ label: name, file, path: resolved.path, unresolved: resolved.reason })
      }
      if (obj.scrollSound !== undefined) {
        const name = String(obj['@_name'] ?? '').trim() || 'list'
        const resolved = resolvePath(file, textOf(obj.scrollSound))
        out.push({ label: `${name} scroll sound`, file, path: resolved.path, unresolved: resolved.reason })
      }
      collect(obj, file, out, depth + 1)
    }
  }
}

/**
 * Turns a path in the XML into a theme-relative path. "." starts from the XML file's folder, "/" from the theme
 * folder, and ${themePath} is the theme folder. Anything else with "${" or a "~" is not worked out. A path that
 * leaves the theme folder gives null.
 */
export function resolvePath(file: string, raw: string | null): { path: string | null; reason: string | null } {
  if (raw === null) return { path: null, reason: 'The sound has no path.' }
  const start = raw.trim().replace(/\$\{themePath\}/g, '')
  if (start === '' || start.includes('\\') || /[\u0000-\u001f]/.test(start)) return { path: null, reason: "The path couldn't be read." }
  if (start.includes('${') || start.startsWith('~')) return { path: null, reason: 'The path uses a setting, so it could not be worked out.' }
  const rel = start.startsWith('/') ? posix.normalize(start.slice(1)) : posix.normalize(posix.join(posix.dirname(file), start))
  if (rel === '.' || rel === '' || rel.startsWith('/') || rel.split('/').includes('..')) {
    return { path: null, reason: 'The path leaves the theme folder, so it is not followed.' }
  }
  return { path: rel, reason: null }
}

function textOf(value: unknown): string | null {
  if (typeof value === 'string') return value
  if (typeof value === 'number') return String(value)
  if (Array.isArray(value)) return value.length === 1 ? textOf(value[0]) : null
  return null
}

/* ---- Checking a .wav header ---- */

/**
 * Null when the bytes are a plain PCM .wav (8 or 16 bit, mono or stereo, 8 kHz to 48 kHz) of a small size.
 * Otherwise the reason, in plain words. Only reads the header and the data size, never plays the file.
 */
export function checkWav(bytes: Uint8Array): string | null {
  if (bytes.length > MAX_SOUND_BYTES) return 'This file is too large for a menu sound. Choose a shorter one.'
  if (bytes.length < 44) return "This doesn't look like a .wav file. It is too short."
  const text = (from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to))
  if (text(0, 4) !== 'RIFF' || text(8, 12) !== 'WAVE') return "This doesn't look like a .wav file, so it was left out."
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let fmt: { format: number; channels: number; rate: number; bits: number } | null = null
  let hasData = false
  let at = 12
  while (at + 8 <= bytes.length) {
    const id = text(at, at + 4)
    const size = view.getUint32(at + 4, true)
    const body = at + 8
    if (id === 'fmt ') {
      if (size < 16 || body + 16 > bytes.length) return "The sound's format details are damaged."
      fmt = {
        format: view.getUint16(body, true),
        channels: view.getUint16(body + 2, true),
        rate: view.getUint32(body + 4, true),
        bits: view.getUint16(body + 14, true)
      }
    } else if (id === 'data') {
      if (size === 0) return 'This sound has no sound in it.'
      hasData = true
    }
    if (fmt && hasData) break
    at = body + size + (size % 2)
  }
  if (fmt === null) return "This .wav has no format details, so it was left out."
  if (!hasData) return 'This .wav has no sound data, so it was left out.'
  if (fmt.format !== 1) return 'Only plain (uncompressed PCM) .wav sounds are accepted. This one is another kind, so it was left out.'
  if (fmt.channels !== 1 && fmt.channels !== 2) return 'Only mono or stereo sounds are accepted, so this one was left out.'
  if (fmt.bits !== 8 && fmt.bits !== 16) return 'Only 8-bit or 16-bit sounds are accepted, so this one was left out.'
  if (fmt.rate < 8000 || fmt.rate > 48000) return 'Only sounds between 8 kHz and 48 kHz are accepted, so this one was left out.'
  return null
}

/** A short silent 16-bit mono .wav, used for "silence this sound". */
export function silentWav(): Uint8Array {
  const samples = 2205
  const data = samples * 2
  const out = new Uint8Array(44 + data)
  const view = new DataView(out.buffer)
  const put = (at: number, s: string) => [...s].forEach((c, i) => (out[at + i] = c.charCodeAt(0)))
  put(0, 'RIFF')
  view.setUint32(4, 36 + data, true)
  put(8, 'WAVE')
  put(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, 22050, true)
  view.setUint32(28, 22050 * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  put(36, 'data')
  view.setUint32(40, data, true)
  return out
}

export function sha256(data: Uint8Array): string {
  return createHash('sha256').update(data).digest('hex')
}

/* ---- The card ---- */

/** The one games partition's themes folder, or a plain reason why there isn't exactly one. Only reads. */
export function themesLocation(drive: Drive): { root: string; label: string | null } | { refused: string } {
  const safety = checkDrive(drive)
  if (!safety.ok) return { refused: safety.reason }
  const partitions: Partition[] = gamesPartitions(drive)
  if (partitions.length !== 1 || !partitions[0]!.mountPath) {
    return { refused: "The games partition couldn't be found, or the card has more than one. Nothing was read." }
  }
  return { root: partitions[0]!.mountPath!, label: partitions[0]!.label }
}

/** Every regular file under a folder, by path relative to it. Links are not followed. */
async function filesUnder(folder: string, rel: string, depth: number, out: Map<string, number>, xmlOut: string[]): Promise<void> {
  if (depth > SOUND_LIMITS.maxFolderDepth) return
  let entries
  try {
    entries = await readdir(rel ? `${folder}/${rel}` : folder, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue
    const child = rel ? `${rel}/${entry.name}` : entry.name
    if (entry.isSymbolicLink()) continue
    if (entry.isDirectory()) {
      await filesUnder(folder, child, depth + 1, out, xmlOut)
    } else if (entry.isFile()) {
      const info = await lstat(`${folder}/${child}`).catch(() => null)
      if (!info || !info.isFile()) continue
      out.set(child, info.size)
      if (/\.xml$/i.test(entry.name)) xmlOut.push(child)
    }
  }
}

/** Reads every theme folder under the card's themes folder. Only reads. A theme that can't be read is said so. */
export async function listThemeSounds(drive: Drive): Promise<SoundListing> {
  const where = themesLocation(drive)
  if ('refused' in where) return { state: 'refused', themes: [], message: where.refused }
  const folder = `${where.root}/${THEMES_FOLDER}`
  let entries
  try {
    const info = await lstat(folder)
    if (info.isSymbolicLink() || !info.isDirectory()) return { state: 'no-themes', themes: [], message: 'The themes folder is not a plain folder, so nothing was read.' }
    entries = await readdir(folder, { withFileTypes: true })
  } catch {
    return { state: 'no-themes', themes: [], message: 'There is no themes folder on the games partition.' }
  }
  const names = entries
    .filter((e) => e.isDirectory() && !e.isSymbolicLink() && !e.name.startsWith('.'))
    .map((e) => e.name)
    .sort()
  if (names.length === 0) return { state: 'no-themes', themes: [], message: 'No theme folders were found.' }

  const themes: ThemeSounds[] = []
  for (const name of names.slice(0, SOUND_LIMITS.maxThemes)) {
    const files = new Map<string, number>()
    const xmlFiles: string[] = []
    await filesUnder(`${folder}/${name}`, '', 0, files, xmlFiles)
    const xml = new Map<string, string>()
    for (const file of xmlFiles.slice(0, SOUND_LIMITS.maxXmlFiles)) {
      const size = files.get(file) ?? 0
      if (size > SOUND_LIMITS.maxXmlBytes) {
        xml.set(file, '')
        continue
      }
      xml.set(file, await readFile(`${folder}/${name}/${file}`, 'utf8').catch(() => ''))
    }
    themes.push(analyseSounds(name, xml, files))
  }
  const message = names.length > SOUND_LIMITS.maxThemes ? `Only the first ${SOUND_LIMITS.maxThemes} themes are listed.` : null
  return { state: 'ok', themes, message }
}

/** The bytes of one sound file, for playing on the computer. Only a checked, small, plain file is returned. */
export async function readSoundForPlay(drive: Drive, theme: string, path: string): Promise<{ bytes: Buffer } | { reason: string }> {
  const where = themesLocation(drive)
  if ('refused' in where) return { reason: where.refused }
  const abs = `${where.root}/${THEMES_FOLDER}/${theme}/${path}`
  try {
    const info = await lstat(abs)
    if (info.isSymbolicLink() || !info.isFile()) return { reason: 'That is not a plain file, so it is not played.' }
    if (info.size > MAX_SOUND_BYTES) return { reason: 'This sound is too large to play here.' }
    const handle = await open(abs, 'r')
    try {
      const buffer = Buffer.alloc(info.size)
      const { bytesRead } = await handle.read(buffer, 0, info.size, 0)
      return { bytes: buffer.subarray(0, bytesRead) }
    } finally {
      await handle.close()
    }
  } catch {
    return { reason: "The sound couldn't be read." }
  }
}
