import { createHash } from 'node:crypto'
import { lstat, readdir, readFile } from 'node:fs/promises'
import type { Dirent, Stats } from 'node:fs'
import { join } from 'node:path'
import { allConsoles, consoleName } from './consoles'
import { MAX_CHANGE_FILES, planFiles, planThemeFolder, type TextEdit } from './changes'
import { removeVideoTags, scanGameList } from './gamelist-edit'
import { checkDrive } from './safety'
import { gamesPartitions } from './scan'
import type { ChangePlan, Drive, Partition } from './types'

/*
 * Themes and video previews ("snaps") on the card. Reading here never changes the card. Changes go through
 * changes.ts (planThemeFolder, planFiles, applyPlan, applyEdits), so History can undo them.
 *
 * Themes: every folder in <games>/themes is listed, links included (a link is shown, never followed, never counted).
 * Sizes are the files inside, at any depth. Which theme is in use is read from es_settings.cfg, which lives on the
 * handheld's Linux part. A computer usually can't read that, so the app usually says it can't tell.
 *
 * Videos: each console's videos folder, and the <video> tags in its gamelist.xml.
 */

export type ReadDir = (abs: string) => Promise<Dirent[]>

export interface ReadOptions {
  /** Tests use this to make a folder unreadable on every system. */
  readDir?: ReadDir
}

export type ThemeStatus = 'ok' | 'empty' | 'link' | 'has-links' | 'unreadable' | 'too-many-files'

export interface ThemeRow {
  name: string
  status: ThemeStatus
  files: number
  bytes: number
  /** A picture at the top of the theme folder, which people can look at. */
  picture: boolean
  /** Plain sentences about this theme's state. */
  notes: string[]
}

export interface ThemeListing {
  themes: ThemeRow[]
  /** The name of the theme in use, or null when the computer can't tell. */
  inUse: string | null
  /** Plain sentence about the theme in use. Always set. */
  inUseNote: string
  /** Plain sentences about the folder as a whole. */
  notes: string[]
}

export const THEME_WALK_LIMIT = 20000
const MAX_THEME_DEPTH = 12
const PICTURE_NAME = /^(preview|screenshot|background)?[^/]*\.(png|jpe?g)$/i
const ES_SETTINGS_MAX_BYTES = 64 * 1024

/** The theme folders of a card, with sizes. Only reads. */
export async function listThemes(drive: Drive, options: ReadOptions = {}): Promise<ThemeListing> {
  const readDir = options.readDir ?? defaultReadDir
  const notes: string[] = []
  const safety = checkDrive(drive)
  if (!safety.ok) return { themes: [], inUse: null, inUseNote: "The computer can't tell which theme is in use.", notes: [safety.reason] }
  const partitions = gamesPartitions(drive)
  const root = partitions[0]?.mountPath
  if (partitions.length === 0 || !root) {
    return { themes: [], inUse: null, inUseNote: "The computer can't tell which theme is in use.", notes: ["The games partition couldn't be found."] }
  }
  const inUse = await readActiveTheme(root)
  const folder = join(root, 'themes')
  let entries: Dirent[]
  try {
    const info = await lstatOrNull(folder)
    if (info === null) {
      return { themes: [], inUse: inUse.name, inUseNote: inUse.note, notes: ['There is no themes folder on this card.'] }
    }
    if (info.isSymbolicLink() || !info.isDirectory()) {
      return { themes: [], inUse: inUse.name, inUseNote: inUse.note, notes: ['The themes folder is a link or not a folder, so it was not read.'] }
    }
    entries = await readDir(folder)
  } catch {
    return {
      themes: [],
      inUse: inUse.name,
      inUseNote: inUse.note,
      notes: ["The themes folder couldn't be read, so the themes on this card are not listed."]
    }
  }

  const rows: ThemeRow[] = []
  for (const entry of entries.slice(0, 500)) {
    if (entry.name.startsWith('.')) continue
    if (entry.isSymbolicLink()) {
      rows.push(linkRow(entry.name))
      continue
    }
    if (!entry.isDirectory()) continue
    const row = await measureTheme(join(folder, entry.name), entry.name, readDir)
    rows.push(row)
  }
  rows.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  if (entries.length > 500) notes.push('Only the first 500 folders in the themes folder are listed.')
  // Notes are collected only now, after every folder has been read.
  const flagged = rows.filter((r) => r.status === 'unreadable' || r.status === 'too-many-files' || r.status === 'has-links')
  if (flagged.length > 0) notes.push(`${flagged.length} theme${flagged.length === 1 ? '' : 's'} need a closer look. See the note under each.`)
  return { themes: rows, inUse: inUse.name, inUseNote: inUse.note, notes }
}

function linkRow(name: string): ThemeRow {
  return {
    name,
    status: 'link',
    files: 0,
    bytes: 0,
    picture: false,
    notes: ["It is not followed or counted, so it can't be set aside here."]
  }
}

async function measureTheme(abs: string, name: string, readDir: ReadDir): Promise<ThemeRow> {
  const walk = { files: 0, bytes: 0, links: 0, unreadable: 0, seen: 0, tooMany: false }
  await walkFolder(abs, 0, walk, readDir)
  let picture = false
  try {
    const top = await readDir(abs)
    picture = top.some((e) => e.isFile() && PICTURE_NAME.test(e.name))
  } catch {
    /* counted as unreadable above */
  }
  let status: ThemeStatus = 'ok'
  const notes: string[] = []
  if (walk.tooMany) {
    status = 'too-many-files'
    notes.push(`This theme has more than ${THEME_WALK_LIMIT.toLocaleString()} entries. Its size is not counted in full.`)
  } else if (walk.unreadable > 0) {
    status = 'unreadable'
    notes.push(`${walk.unreadable} part${walk.unreadable === 1 ? '' : 's'} of this theme couldn't be read, so its size may be too small.`)
  } else if (walk.links > 0) {
    status = 'has-links'
    notes.push(`${walk.links} link${walk.links === 1 ? '' : 's'} inside this theme ${walk.links === 1 ? 'is' : 'are'} not followed or counted. This theme can't be set aside.`)
  } else if (walk.files === 0) {
    status = 'empty'
    notes.push('This folder has no files.')
  }
  return { name, status, files: walk.files, bytes: walk.bytes, picture, notes }
}

interface Walk {
  files: number
  bytes: number
  links: number
  unreadable: number
  seen: number
  tooMany: boolean
}

async function walkFolder(abs: string, depth: number, walk: Walk, readDir: ReadDir): Promise<void> {
  if (walk.tooMany) return
  if (depth > MAX_THEME_DEPTH) {
    walk.unreadable++
    return
  }
  let entries: Dirent[]
  try {
    entries = await readDir(abs)
  } catch {
    walk.unreadable++
    return
  }
  for (const entry of entries) {
    walk.seen++
    if (walk.seen > THEME_WALK_LIMIT) {
      walk.tooMany = true
      return
    }
    const child = join(abs, entry.name)
    if (entry.isSymbolicLink()) {
      walk.links++
    } else if (entry.isDirectory()) {
      await walkFolder(child, depth + 1, walk, readDir)
    } else if (entry.isFile()) {
      try {
        const info = await lstatOrNull(child)
        if (info === null) walk.unreadable++
        else {
          walk.files++
          walk.bytes += info.size
        }
      } catch {
        walk.unreadable++
      }
    }
  }
}

/**
 * The theme in use, from es_settings.cfg at the top of the games partition. The file is usually on the handheld's
 * Linux part, so most cards don't have it here, and the answer is then "can't tell".
 */
export async function readActiveTheme(root: string): Promise<{ name: string | null; note: string }> {
  const cannotTell = "The computer can't tell which theme is in use. The menu's settings are on the handheld's Linux part, which this computer usually can't read."
  const path = join(root, 'es_settings.cfg')
  const info = await lstatOrNull(path).catch(() => null)
  if (info === null) return { name: null, note: cannotTell }
  if (info.isSymbolicLink() || !info.isFile() || info.size > ES_SETTINGS_MAX_BYTES) {
    return { name: null, note: "The menu's settings file couldn't be used, so the computer can't tell which theme is in use." }
  }
  const text = await readFile(path, 'utf8').catch(() => null)
  if (text === null) return { name: null, note: "The menu's settings file couldn't be read, so the computer can't tell which theme is in use." }
  const match = /<string\s+name="ThemeSet"\s+value="([^"]*)"/.exec(text)
  if (!match || match[1]!.trim() === '' || /[\\/\u0000-\u001f]/.test(match[1]!)) {
    return { name: null, note: "The menu's settings file has no usable theme name, so the computer can't tell which theme is in use." }
  }
  return { name: match[1]!.trim(), note: `The theme in use is ${match[1]!.trim()}, from the menu's settings file.` }
}

/**
 * Works out how to set one theme aside. Refuses, with the reason, when the theme is in use, when it is the only
 * theme, when it is a link or can't be read, or when it is too big for one change. Only reads.
 */
export async function planThemeSetAside(drive: Drive, themeName: string, options: ReadOptions = {}): Promise<ChangePlan> {
  const listing = await listThemes(drive, options)
  const row = listing.themes.find((t) => t.name === themeName)
  const refuse = (reason: string): ChangePlan => ({ id: '', title: '', steps: [], bytes: 0, skipped: [reason] })
  if (!row) return refuse('That theme is no longer on the card.')
  if (listing.themes.length <= 1) return refuse('This is the only theme on the card, so it stays.')
  if (listing.inUse === themeName) return refuse(`${themeName} is the theme in use, so it stays.`)
  if (row.status !== 'ok') {
    const why: Record<ThemeStatus, string> = {
      ok: '',
      empty: 'has no files, so there is nothing to set aside',
      link: 'is a link, so it is left alone',
      'has-links': 'holds links, so it is left alone',
      unreadable: "couldn't be read in full, so it is left alone",
      'too-many-files': 'is too big to check in full, so it is left alone'
    }
    return refuse(`${themeName} ${why[row.status]}.`)
  }
  if (row.files > MAX_CHANGE_FILES) {
    return refuse(
      `${themeName} has ${row.files.toLocaleString()} files. One change can hold at most ${MAX_CHANGE_FILES.toLocaleString()}, so it was not set aside.`
    )
  }
  return planThemeFolder(drive, themeName)
}

// ---- Videos ----

export type VideoStatus = 'ok' | 'none' | 'unreadable' | 'no-gamelist' | 'bad-gamelist' | 'too-many'

export interface ConsoleVideos {
  /** Console folder on the card, such as "gba". */
  folder: string
  name: string
  /** Set when the card has more than one games partition. */
  label: string | null
  videos: number
  bytes: number
  status: VideoStatus
  notes: string[]
}

const VIDEO = /\.(mp4|avi|mkv|webm|mov|m4v)$/i
const MAX_GAMELIST_BYTES = 20 * 1024 * 1024
const MAX_VIDEO_FILES = 100000

/** Every console folder that has a videos folder, with how many videos it holds. Only reads. */
export async function listConsoleVideos(drive: Drive, options: ReadOptions = {}): Promise<ConsoleVideos[]> {
  if (!checkDrive(drive).ok) return []
  const readDir = options.readDir ?? defaultReadDir
  const out: ConsoleVideos[] = []
  const partitions = gamesPartitions(drive)
  for (const partition of partitions) {
    if (!partition.mountPath) continue
    const folders = await folderNames(partition.mountPath, readDir)
    if (folders === null) continue
    for (const info of allConsoles()) {
      const folder = folders.get(info.folder)
      if (!folder) continue
      out.push(await consoleVideos(partition, folder, info.name, readDir))
    }
  }
  return out
}

async function consoleVideos(partition: Partition, folder: string, name: string, readDir: ReadDir): Promise<ConsoleVideos> {
  const base: ConsoleVideos = { folder, name, label: partition.label, videos: 0, bytes: 0, status: 'none', notes: [] }
  const dir = join(partition.mountPath!, folder, 'videos')
  const info = await lstatOrNull(dir).catch(() => null)
  if (info === null) return base
  if (info.isSymbolicLink() || !info.isDirectory()) {
    return { ...base, status: 'unreadable', notes: ['The videos folder is a link or not a folder, so it is left alone.'] }
  }
  let entries: Dirent[]
  try {
    entries = await readDir(dir)
  } catch {
    return { ...base, status: 'unreadable', notes: ["The videos folder couldn't be read, so it is left alone."] }
  }
  let links = 0
  let unreadable = 0
  let count = 0
  let bytes = 0
  for (const entry of entries) {
    if (!VIDEO.test(entry.name)) continue
    if (entry.isSymbolicLink()) {
      links++
      continue
    }
    if (!entry.isFile()) continue
    count++
    if (count > MAX_VIDEO_FILES) break
    const st = await lstatOrNull(join(dir, entry.name)).catch(() => null)
    if (st === null) unreadable++
    else bytes += st.size
  }
  const out: ConsoleVideos = { ...base, videos: count, bytes }
  if (count > MAX_VIDEO_FILES) return { ...out, status: 'too-many', notes: ['This folder holds too many videos to check in full.'] }
  if (count === 0) return out
  const notes: string[] = []
  if (links > 0) notes.push(`${links} link${links === 1 ? '' : 's'} in the videos folder ${links === 1 ? 'is' : 'are'} not followed or counted.`)
  if (unreadable > 0) notes.push(`${unreadable} video${unreadable === 1 ? '' : 's'} couldn't be read, so the size may be too small.`)
  const list = await gameListOf(partition.mountPath!, folder, readDir)
  if (list === null) return { ...out, status: 'no-gamelist', notes: [...notes, 'The game list is missing or too big, so these videos are left alone.'] }
  if (removeVideoTags(list.text, () => true) === null) {
    return { ...out, status: 'bad-gamelist', notes: [...notes, 'The game list does not read back cleanly, so these videos are left alone.'] }
  }
  return { ...out, status: 'ok', notes }
}

/** A console's plan: the videos to set aside and the game list edit that goes first. */
export interface VideoPlan {
  plan: ChangePlan
  /** The game list edit, or null when no entry names these videos. */
  edit: TextEdit | null
  label: string | null
  /** Plain sentences about anything not done. */
  skipped: string[]
}

/**
 * Works out how to set aside every video of one console, and remove the <video> tags that name them. The game list
 * edit must go first, so a failure never leaves a tag pointing at a file that is gone. Only reads.
 */
export async function planConsoleVideos(drive: Drive, folder: string, label: string | null, options: ReadOptions = {}): Promise<VideoPlan> {
  const readDir = options.readDir ?? defaultReadDir
  const empty = (reason: string): VideoPlan => ({
    plan: { id: '', title: '', steps: [], bytes: 0, skipped: [reason] },
    edit: null,
    label,
    skipped: [reason]
  })
  if (!checkDrive(drive).ok) return empty('The card could not be checked.')
  const partitions = gamesPartitions(drive)
  const partition = partitions.find((p) => p.label === label) ?? (partitions.length === 1 ? partitions[0] : undefined)
  if (!partition?.mountPath) return empty("The games partition couldn't be found.")
  const row = await consoleVideos(partition, folder, consoleName(folder), readDir)
  if (row.status === 'none') return empty('There are no videos to set aside here.')
  if (row.status !== 'ok') return empty(row.notes[row.notes.length - 1] ?? "These videos can't be set aside safely.")
  if (row.videos > MAX_CHANGE_FILES) {
    return empty(`This console has ${row.videos.toLocaleString()} videos. One change can hold at most ${MAX_CHANGE_FILES.toLocaleString()}, so none were set aside.`)
  }

  const names = await videoNames(partition.mountPath, folder, readDir)
  const prefix = partitions.length > 1 ? `${partition.label}/` : ''
  const ids = names.map((n) => `${prefix}${folder}/videos/${n}`)
  const plan = await planFiles(drive, ids, `Set aside ${row.name} videos`)
  if (plan.steps.length !== names.length) {
    return empty("Not every video could be set aside, so nothing was changed. Look at the card and try again.")
  }

  let edit: TextEdit | null = null
  const list = await gameListOf(partition.mountPath, folder, readDir)
  if (list === null) return empty('The game list is missing or too big, so these videos are left alone.')
  const wanted = new Set(names.map((n) => `videos/${n}`))
  const next = removeVideoTags(list.text, (v) => wanted.has(v))
  if (next === null) return empty('The game list does not read back cleanly, so nothing was changed.')
  if (next.removed > 0) {
    edit = {
      path: `${folder}/${list.name}`,
      next: Buffer.from(next.text, 'utf8'),
      expectSha: createHash('sha256').update(list.bytes).digest('hex')
    }
  }
  const skipped = [...plan.skipped]
  return { plan: { ...plan, title: `Set aside ${row.name} videos` }, edit, label: partition.label, skipped }
}

async function videoNames(root: string, folder: string, readDir: ReadDir): Promise<string[]> {
  const dir = join(root, folder, 'videos')
  const entries = await readDir(dir)
  const names: string[] = []
  for (const entry of entries) {
    if (!VIDEO.test(entry.name) || !entry.isFile()) continue
    names.push(entry.name)
  }
  return names.sort()
}

/** The game list of a console, as text with its bytes. Null when missing, too big, or not a plain file. */
async function gameListOf(root: string, folder: string, readDir: ReadDir): Promise<{ name: string; text: string; bytes: Buffer } | null> {
  const dir = join(root, folder)
  let entries: Dirent[]
  try {
    entries = await readDir(dir)
  } catch {
    return null
  }
  const match = entries.find((e) => e.name.toLowerCase() === 'gamelist.xml')
  if (!match || !match.isFile()) return null
  const abs = join(dir, match.name)
  const info = await lstatOrNull(abs).catch(() => null)
  if (info === null || info.isSymbolicLink() || !info.isFile() || info.size > MAX_GAMELIST_BYTES) return null
  const bytes = await readFile(abs).catch(() => null)
  if (bytes === null) return null
  const text = bytes.toString('utf8')
  if (scanGameList(text).length === 0 && !/<gameList[\s>]/.test(text)) return null
  return { name: match.name, text, bytes }
}

async function folderNames(root: string, readDir: ReadDir): Promise<Map<string, string> | null> {
  try {
    const out = new Map<string, string>()
    for (const entry of await readDir(root)) {
      if (entry.isDirectory()) out.set(entry.name.toLowerCase(), entry.name)
    }
    return out
  } catch {
    return null
  }
}

// ---- Shared helpers ----

async function defaultReadDir(abs: string): Promise<Dirent[]> {
  return readdir(abs, { withFileTypes: true })
}

/** The file's stats, or null when nothing is there. Other errors are thrown. */
async function lstatOrNull(path: string): Promise<Stats | null> {
  try {
    return await lstat(path)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return null
    throw error
  }
}

/** The most a theme.xml may be for the handheld to be asked to use it. */
const THEME_XML_MAX_BYTES = 1024 * 1024

/**
 * Whether a theme can be the one the handheld uses: a real folder on the card with a real, readable theme.xml. Only
 * reads. Used before a theme is chosen, so the handheld never gets a name it cannot use.
 */
export async function themeReady(drive: Drive, name: string): Promise<{ ok: true } | { ok: false; reason: string }> {
  const safety = checkDrive(drive)
  if (!safety.ok) return { ok: false, reason: safety.reason }
  const partitions = gamesPartitions(drive)
  const root = partitions[0]?.mountPath
  if (partitions.length === 0 || !root) return { ok: false, reason: "The games partition couldn't be found." }
  const unreadable = { ok: false as const, reason: `${name} couldn't be read, so it can't be used.` }
  const noXml = { ok: false as const, reason: `${name} has no theme.xml that the handheld can read, so it can't be used.` }
  try {
    const dir = join(root, 'themes', name)
    const folder = await lstatOrNull(dir)
    if (folder === null) return { ok: false, reason: `${name} is not on the card any more.` }
    if (!folder.isDirectory()) return { ok: false, reason: `${name} is not a theme folder, so it can't be used.` }
    const xml = join(dir, 'theme.xml')
    const info = await lstatOrNull(xml)
    if (info === null || !info.isFile() || info.size === 0 || info.size > THEME_XML_MAX_BYTES) return noXml
    await readFile(xml)
    return { ok: true }
  } catch {
    return unreadable
  }
}
