import { createHash } from 'node:crypto'
import { lstat, readFile } from 'node:fs/promises'
import { join, posix } from 'node:path'
import { collectGameFiles, type Item } from './backup'
import { consoleInfo } from './consoles'
import { listGamesIn } from './listing'
import { gamesPartitions } from './scan'
import type { Drive } from './types'

/*
 * Lists every save on each games partition, for the Saves tab and the save vault. Only reads.
 * The files come from the same collector the backup uses (collectGameFiles), so the two never disagree.
 */

/** What a save is, in plain terms. The Saves tab shows these as words. */
export type SaveKind = 'in-game' | 'save-state' | 'memory-card' | 'psp-save' | 'other'

/** One file of a save. `sha256` is null when the file couldn't be read. */
export interface SaveFile {
  /** Path inside the console folder, "/" separated, in the card's own case. */
  rel: string
  bytes: number
  sha256: string | null
  /** True for a 0-byte file, or one whose bytes are all zero. Such a file is never a good copy. */
  zero: boolean
  modifiedMs: number
}

/** One save: a game's save file (with its picture, for save states), or a PSP save folder. */
export interface SaveEntry {
  /** Stable identity: partition, console folder and save path, lower case. Used by the vault. */
  key: string
  partition: string
  /** The console folder's name on the card, such as "gba". */
  folder: string
  consoleName: string
  /** The save's path inside the console folder, without its extension (for PSP, the save folder). */
  group: string
  kind: SaveKind
  /** The game's title. Null when no game on the card matches this save. */
  game: string | null
  files: SaveFile[]
  bytes: number
  modifiedMs: number
  /** 'ok', 'empty' (every file is 0 bytes or all zero), or 'unreadable' (some file couldn't be read). */
  state: 'ok' | 'empty' | 'unreadable'
}

export interface SaveListing {
  saves: SaveEntry[]
  /** Partitions the listing read. `readable` is false when the partition folder itself couldn't be read. */
  partitions: { label: string; readable: boolean }[]
  /** Plain sentences, one per problem. */
  notes: string[]
  /** Paths the collector couldn't read, lower case, as "saves/label/folder/...". Used to tell missing from unreadable. */
  missed: string[]
}

/** Larger save files are not read whole. They are listed, but count as unreadable. */
export const MAX_SAVE_READ_BYTES = 16 * 1024 * 1024
/** A PARAM.SFO file is a few hundred bytes. Anything bigger is not one. */
const MAX_SFO_BYTES = 64 * 1024
const MAX_TITLE_CHARS = 200
const SAVE_STATE = /\.state(\.auto|\d+)?$/i

/** Lists every save on the card's games partitions. Only reads. */
export async function readSaves(drive: Drive): Promise<SaveListing> {
  const partitions = gamesPartitions(drive)
  const collected = await collectGameFiles(drive, { bios: false, settings: false })
  const missed = collected.missed.map((m) => m.toLowerCase())
  const titles = await titlesByStem(partitions)

  const groups = new Map<string, { item: Item[]; label: string; folder: string; group: string; stem: string; kind: SaveKind }>()
  for (const item of collected.items) {
    if (item.kind !== 'save') continue
    const parts = item.zipPath.split('/')
    const label = parts[1]!
    const folder = parts[2]!
    const rel = parts.slice(3)
    const { group, stem, kind } = groupOf(rel)
    const key = keyOf(label, folder, group)
    const entry = groups.get(key) ?? { item: [], label, folder, group, stem, kind }
    entry.item.push(item)
    groups.set(key, entry)
  }

  const saves: SaveEntry[] = []
  for (const [key, group] of groups) {
    const mount = partitions.find((p) => p.label === group.label)?.mountPath ?? null
    const consoleLabel = consoleInfo(group.folder)?.name ?? group.folder
    const files = await readFiles(group.item)
    const unreadable =
      files.some((f) => f.sha256 === null) ||
      missed.some((m) => pathUnder(m, `saves/${group.label}/${group.folder}/${group.group}`.toLowerCase()))
    const dirLower = posix.dirname(group.group) === '.' ? '' : posix.dirname(group.group).toLowerCase()
    let game: string | null = titles.get(titleKeyOf(group.label, group.folder, dirLower, group.stem.toLowerCase())) ?? null
    if (group.kind === 'psp-save' && mount) {
      const sfo = await sfoTitleOf(join(mount, group.folder, ...group.group.split('/')))
      game = sfo ?? group.stem
    }
    const bytes = files.reduce((sum, f) => sum + f.bytes, 0)
    const state: SaveEntry['state'] = unreadable ? 'unreadable' : files.every((f) => f.zero) ? 'empty' : 'ok'
    saves.push({
      key,
      partition: group.label,
      folder: group.folder,
      consoleName: consoleLabel,
      group: group.group,
      kind: group.kind,
      game,
      files,
      bytes,
      modifiedMs: files.reduce((max, f) => Math.max(max, f.modifiedMs), 0),
      state
    })
  }
  saves.sort((a, b) => a.consoleName.localeCompare(b.consoleName) || (a.game ?? a.group).localeCompare(b.game ?? b.group))
  return {
    saves,
    partitions: partitions.map((p) => ({ label: p.label ?? '', readable: !missed.includes(`saves/${p.label}`.toLowerCase()) })),
    notes: collected.missed.length > 0 ? ["Some saves couldn't be read, so they are not counted as missing."] : [],
    missed
  }
}

/** True when a save's folder can be trusted this time: its partition and console folder were read without error. */
export function folderReadable(listing: SaveListing, label: string, folder: string): boolean {
  // A partition that isn't on the card at all can't say anything about its saves.
  if (!listing.partitions.some((p) => p.readable && p.label.toLowerCase() === label.toLowerCase())) return false
  if (listing.missed.includes(`saves/${label}`.toLowerCase())) return false
  return !listing.missed.some((m) => pathUnder(m, `saves/${label}/${folder}`.toLowerCase()))
}

/** The save's identity. Partition, console folder and save path, in lower case. */
export function keyOf(label: string, folder: string, group: string): string {
  return `${label}/${folder}/${group}`.toLowerCase()
}

function pathUnder(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(prefix + '/')
}

/**
 * Which save a file belongs to, and what kind of save it is. A save's group is its folder, its game's stem and its
 * kind-suffix, so "Zelda.srm" and "Zelda.state1" are two saves, while "Zelda.state1" and "Zelda.state1.png" are one.
 * A PSP save is its whole SAVEDATA folder: every file inside it belongs to that one save.
 */
export function groupOf(rel: string[]): { group: string; stem: string; kind: SaveKind } {
  const lower = rel.map((p) => p.toLowerCase())
  const name = rel[rel.length - 1]!
  const dir = rel.slice(0, -1)
  if (lower[0] === 'psp') {
    for (let i = 1; i < rel.length - 2; i++) {
      if (lower[i] === 'savedata') {
        const group = rel.slice(0, i + 2).join('/')
        return { group, stem: rel[i + 1]!, kind: 'psp-save' }
      }
    }
  }
  const { stem, suffix } = splitSaveName(name)
  const kind = lower[0] === 'psp' && lower.slice(1, -1).includes('ppsspp_state') ? 'save-state' : kindOf(name)
  return { group: [...dir, stem + suffix].join('/'), stem, kind }
}

/**
 * Splits a save's file name into the stem the game is matched by, and the suffix that tells its kind of save apart.
 * A state's picture ("Zelda.state1.png") is the same save as the state ("Zelda.state1").
 */
export function splitSaveName(name: string): { stem: string; suffix: string } {
  let base = name
  if (/\.png$/i.test(base) && SAVE_STATE.test(base.slice(0, -4))) base = base.slice(0, -4)
  const state = SAVE_STATE.exec(base)
  if (state) return { stem: base.slice(0, state.index), suffix: base.slice(state.index).toLowerCase() }
  const dot = base.lastIndexOf('.')
  return dot > 0 ? { stem: base.slice(0, dot), suffix: base.slice(dot).toLowerCase() } : { stem: base, suffix: '' }
}

/** The game stem a save is matched by. "Zelda.state1.png" gives "Zelda". */
export function saveStem(name: string): string {
  return splitSaveName(name).stem
}

function kindOf(name: string): SaveKind {
  const lower = name.toLowerCase()
  if (/\.(mcr|mcd)$/.test(lower)) return 'memory-card'
  if (SAVE_STATE.test(lower.replace(/\.png$/, '')) || /\.state.*\.png$/.test(lower)) return 'save-state'
  if (/\.(srm|sav|dsv|dss|eep|sra|fla|mpk|rtc|nv|hi)$/.test(lower)) return 'in-game'
  return 'other'
}

/** Titles of games by partition, console folder, folder and file stem. Unreadable partitions are noted. */
async function titlesByStem(partitions: ReturnType<typeof gamesPartitions>): Promise<Map<string, string>> {
  const titles = new Map<string, string>()
  for (const partition of partitions) {
    let listing
    try {
      listing = await listGamesIn(partition.mountPath!, { titles: true })
    } catch {
      continue
    }
    for (const game of listing.games) {
      const rel = game.id.slice(game.consoleFolder.length + 1)
      const dir = posix.dirname(rel)
      const dirLower = dir === '.' ? '' : dir.toLowerCase()
      const stem = game.fileName.replace(/\.[^.]*$/, '').toLowerCase()
      const key = titleKeyOf(partition.label ?? '', game.consoleFolder, dirLower, stem)
      if (!titles.has(key)) titles.set(key, game.title)
    }
  }
  return titles
}

function titleKeyOf(label: string, folder: string, dirLower: string, stemLower: string): string {
  return `${label}|${folder.toLowerCase()}|${dirLower}|${stemLower}`
}

/** Reads each file of a save, hashing it. A file that can't be read gets a null hash and counts as unreadable. */
async function readFiles(items: Item[]): Promise<SaveFile[]> {
  // Two files whose names differ only in case cannot both be trusted on Windows or macOS, so both are unreadable.
  const rels = items.map((item) => item.zipPath.split('/').slice(3).join('/'))
  const lowerCount = new Map<string, number>()
  for (const rel of rels) lowerCount.set(rel.toLowerCase(), (lowerCount.get(rel.toLowerCase()) ?? 0) + 1)
  const out: SaveFile[] = []
  for (const [index, item] of items.entries()) {
    const rel = rels[index]!
    if ((lowerCount.get(rel.toLowerCase()) ?? 0) > 1) {
      out.push({ rel, bytes: item.size, sha256: null, zero: false, modifiedMs: 0 })
      continue
    }
    out.push(await readOne(item.abs, rel))
  }
  return out.sort((a, b) => a.rel.localeCompare(b.rel))
}

async function readOne(abs: string, rel: string): Promise<SaveFile> {
  const info = await lstat(abs).catch(() => null)
  if (!info?.isFile() || info.size > MAX_SAVE_READ_BYTES) {
    return { rel, bytes: info?.size ?? 0, sha256: null, zero: false, modifiedMs: info?.mtimeMs ?? 0 }
  }
  try {
    const data = await readFile(abs)
    const after = await lstat(abs).catch(() => null)
    if (!after || data.length !== info.size || after.size !== info.size) {
      return { rel, bytes: data.length, sha256: null, zero: false, modifiedMs: info.mtimeMs }
    }
    return {
      rel,
      bytes: data.length,
      sha256: createHash('sha256').update(data).digest('hex'),
      zero: data.length === 0 || data.every((b) => b === 0),
      modifiedMs: info.mtimeMs
    }
  } catch {
    return { rel, bytes: info.size, sha256: null, zero: false, modifiedMs: info.mtimeMs }
  }
}

/** The title in a PSP PARAM.SFO, read with bounds. Null when the file is missing, too big or not an SFO. */
async function sfoTitleOf(folderAbs: string): Promise<string | null> {
  const path = join(folderAbs, 'PARAM.SFO')
  const info = await lstat(path).catch(() => null)
  if (!info?.isFile() || info.size > MAX_SFO_BYTES) return null
  try {
    return readSfoTitle(await readFile(path))
  } catch {
    return null
  }
}

/** Reads TITLE from the bytes of a PARAM.SFO file. Every offset is checked, so a damaged file gives null. */
export function readSfoTitle(buf: Buffer): string | null {
  if (buf.length < 20 || buf.readUInt32LE(0) !== 0x46535000) return null
  const keyTable = buf.readUInt32LE(8)
  const dataTable = buf.readUInt32LE(12)
  const count = buf.readUInt32LE(16)
  if (count > 256) return null
  for (let i = 0; i < count; i++) {
    const base = 20 + i * 16
    if (base + 16 > buf.length) return null
    const keyOffset = buf.readUInt16LE(base)
    const length = buf.readUInt32LE(base + 4)
    const dataOffset = buf.readUInt32LE(base + 12)
    const keyStart = keyTable + keyOffset
    if (keyStart >= buf.length) return null
    const keyEnd = buf.indexOf(0, keyStart)
    if (keyEnd < 0 || keyEnd - keyStart > 64) return null
    if (buf.toString('latin1', keyStart, keyEnd) !== 'TITLE') continue
    const start = dataTable + dataOffset
    if (length > 512 || start + length > buf.length) return null
    const raw = buf.subarray(start, start + length)
    const nul = raw.indexOf(0)
    const text = raw.subarray(0, nul < 0 ? raw.length : nul).toString('utf8')
    const clean = text.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE_CHARS).trim()
    return clean.length > 0 ? clean : null
  }
  return null
}
