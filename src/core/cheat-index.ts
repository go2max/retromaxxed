import cheatIndexJson from '../../data/cheats/index.json'
import { libretroName } from './art-index'
import { describeName } from './duplicates'
import { stripExtension } from './listing'
import type { CheatListRef } from './types'

/** One system's list of cheat names, as written by scripts/build-cheat-index.mjs. No codes, only names. */
export interface SystemList {
  folder: string
  commit: string
  names: string[]
}

/** Console folder on the card -> index file in data/cheats. Only consoles with a cheat list appear here. */
const INDEX_FILES = cheatIndexJson as Record<string, string>

/** Loaders for each index file. A static map keeps the lists bundled for Vitest, the main build and the packaged app. */
const LOADERS: Record<string, () => Promise<unknown>> = {
  'Atari_-_2600.json': () => import('../../data/cheats/Atari_-_2600.json'),
  'Atari_-_5200.json': () => import('../../data/cheats/Atari_-_5200.json'),
  'Atari_-_7800.json': () => import('../../data/cheats/Atari_-_7800.json'),
  'Atari_-_Lynx.json': () => import('../../data/cheats/Atari_-_Lynx.json'),
  'Bandai_-_WonderSwan.json': () => import('../../data/cheats/Bandai_-_WonderSwan.json'),
  'Bandai_-_WonderSwan_Color.json': () => import('../../data/cheats/Bandai_-_WonderSwan_Color.json'),
  'Coleco_-_ColecoVision.json': () => import('../../data/cheats/Coleco_-_ColecoVision.json'),
  'Mattel_-_Intellivision.json': () => import('../../data/cheats/Mattel_-_Intellivision.json'),
  'Microsoft_-_MSX.json': () => import('../../data/cheats/Microsoft_-_MSX.json'),
  'Microsoft_-_MSX2.json': () => import('../../data/cheats/Microsoft_-_MSX2.json'),
  'NEC_-_PC_Engine_-_TurboGrafx_16.json': () => import('../../data/cheats/NEC_-_PC_Engine_-_TurboGrafx_16.json'),
  'NEC_-_PC_Engine_CD_-_TurboGrafx-CD.json': () => import('../../data/cheats/NEC_-_PC_Engine_CD_-_TurboGrafx-CD.json'),
  'NEC_-_PC_Engine_SuperGrafx.json': () => import('../../data/cheats/NEC_-_PC_Engine_SuperGrafx.json'),
  'Nintendo_-_Family_Computer_Disk_System.json': () => import('../../data/cheats/Nintendo_-_Family_Computer_Disk_System.json'),
  'Nintendo_-_Game_Boy.json': () => import('../../data/cheats/Nintendo_-_Game_Boy.json'),
  'Nintendo_-_Game_Boy_Advance.json': () => import('../../data/cheats/Nintendo_-_Game_Boy_Advance.json'),
  'Nintendo_-_Game_Boy_Color.json': () => import('../../data/cheats/Nintendo_-_Game_Boy_Color.json'),
  'Nintendo_-_Nintendo_64.json': () => import('../../data/cheats/Nintendo_-_Nintendo_64.json'),
  'Nintendo_-_Nintendo_Entertainment_System.json': () => import('../../data/cheats/Nintendo_-_Nintendo_Entertainment_System.json'),
  'Nintendo_-_Super_Nintendo_Entertainment_System.json': () => import('../../data/cheats/Nintendo_-_Super_Nintendo_Entertainment_System.json'),
  'Nintendo_-_Virtual_Boy.json': () => import('../../data/cheats/Nintendo_-_Virtual_Boy.json'),
  'SNK_-_Neo_Geo_Pocket.json': () => import('../../data/cheats/SNK_-_Neo_Geo_Pocket.json'),
  'SNK_-_Neo_Geo_Pocket_Color.json': () => import('../../data/cheats/SNK_-_Neo_Geo_Pocket_Color.json'),
  'Sega_-_32X.json': () => import('../../data/cheats/Sega_-_32X.json'),
  'Sega_-_Dreamcast.json': () => import('../../data/cheats/Sega_-_Dreamcast.json'),
  'Sega_-_Game_Gear.json': () => import('../../data/cheats/Sega_-_Game_Gear.json'),
  'Sega_-_Master_System_-_Mark_III.json': () => import('../../data/cheats/Sega_-_Master_System_-_Mark_III.json'),
  'Sega_-_Mega-CD_-_Sega_CD.json': () => import('../../data/cheats/Sega_-_Mega-CD_-_Sega_CD.json'),
  'Sega_-_Mega_Drive_-_Genesis.json': () => import('../../data/cheats/Sega_-_Mega_Drive_-_Genesis.json'),
  'Sega_-_SG-1000.json': () => import('../../data/cheats/Sega_-_SG-1000.json'),
  'Sega_-_Saturn.json': () => import('../../data/cheats/Sega_-_Saturn.json'),
  'Sony_-_PlayStation.json': () => import('../../data/cheats/Sony_-_PlayStation.json'),
}

/** Trailing device in brackets, with or without version text: "(Game Genie)", "(GameShark v3)", "(Pro Action Replay)". */
const DEVICE_TAIL = /\s*\(((?:Pro\s+)?Action\s*Replay|Game\s*Genie|GameShark|Code\s*Breaker|Xploder)(?:\s[^()]*)?\)\s*$/i
const DEVICE_NAMES: Record<string, string> = {
  'actionreplay': 'Action Replay',
  'proactionreplay': 'Pro Action Replay',
  'gamegenie': 'Game Genie',
  'gameshark': 'GameShark',
  'codebreaker': 'Code Breaker',
  'xploder': 'Xploder'
}

/** Splits a list name into the name without its device tag, and the device when there is one. */
export function splitDevice(name: string): { base: string; device: string | null } {
  const match = DEVICE_TAIL.exec(name)
  if (!match) return { base: name, device: null }
  const key = match[1]!.toLowerCase().replace(/\s+/g, '')
  return { base: name.slice(0, match.index).trim(), device: DEVICE_NAMES[key] ?? null }
}

/** Where a list lives in the Libretro collection. Each part is encoded. */
export function cheatListUrl(commit: string, folder: string, name: string): string {
  return `https://raw.githubusercontent.com/libretro/libretro-database/${encodeURIComponent(commit)}/cht/${encodeURIComponent(folder)}/${encodeURIComponent(`${name}.cht`)}`
}

interface Entry {
  /** Full name in the collection, without .cht. */
  name: string
  /** Name without the device tag. */
  base: string
  device: string | null
  region: string | null
  /** Key of the clean title and the tags that make a copy different. */
  titleKey: string
}

/** One system's list of cheat names, prepared for matching. Built once per system. */
export interface PreparedIndex {
  folder: string
  commit: string
  /** Name without its device -> lists. Used for exact file-name matches. */
  byBase: Map<string, Entry[]>
  /** Clean title and differences -> lists. Used for title matches. */
  byTitle: Map<string, Entry[]>
}

const MAX_LISTS = 8
const indexes = new Map<string, Promise<PreparedIndex | null>>()

/** Whether a console has a cheat index. Consoles without one never get cheats. */
export function hasCheatIndex(consoleFolder: string): boolean {
  return INDEX_FILES[consoleFolder.toLowerCase()] !== undefined
}

/** Prepares one system's names for matching. Used by findCheatLists, and by tests with small lists. */
export function indexCheatList(list: SystemList): PreparedIndex {
  const byBase = new Map<string, Entry[]>()
  const byTitle = new Map<string, Entry[]>()
  for (const name of list.names) {
    const { base, device } = splitDevice(name)
    if (base === '') continue
    // The duplicate rules read a ".cht" name the same way as a game file: the ending is removed, tags are read.
    const info = describeName(`${base}.cht`, '')
    const entry: Entry = { name, base, device, region: info.region, titleKey: titleKeyOf(info.titleKey, info.differences) }
    push(byBase, libretroName(base), entry)
    if (info.titleKey !== '') push(byTitle, entry.titleKey, entry)
  }
  return { folder: list.folder, commit: list.commit, byBase, byTitle }
}

function push(map: Map<string, Entry[]>, key: string, entry: Entry): void {
  const bucket = map.get(key)
  if (bucket) bucket.push(entry)
  else map.set(key, [entry])
}

function titleKeyOf(titleKey: string, differences: string[]): string {
  return [titleKey, ...differences].join('\u0000')
}

function isList(value: unknown): value is SystemList {
  if (typeof value !== 'object' || value === null) return false
  const v = value as Partial<SystemList>
  return typeof v.folder === 'string' && typeof v.commit === 'string' && Array.isArray(v.names) && v.names.every((n) => typeof n === 'string')
}

function loadIndex(file: string): Promise<PreparedIndex | null> {
  let found = indexes.get(file)
  if (!found) {
    found = readIndex(file)
    indexes.set(file, found)
  }
  return found
}

async function readIndex(file: string): Promise<PreparedIndex | null> {
  const loader = LOADERS[file]
  if (!loader) return null
  try {
    const module = (await loader()) as { default?: unknown }
    const data = module.default ?? module
    return isList(data) ? indexCheatList(data) : null
  } catch {
    return null
  }
}

/** Compares two sets of tags for equality. Both lists are sorted already. */
function sameTags(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i])
}

/**
 * Every public cheat list for one game, best first, at most 8. Only reads.
 * In order: lists whose name is the file name after Libretro's character rule (exact), then lists with the same
 * clean title and tags, in the same region (exact), then the same clean title and tags in another region (not exact).
 * A name is never matched by similarity. Tags such as Hack, Beta, Proto, Demo and Unl must match on both sides.
 */
export async function findCheatLists(consoleFolder: string, fileName: string, title: string): Promise<CheatListRef[]> {
  const file = INDEX_FILES[consoleFolder.toLowerCase()]
  if (!file || typeof fileName !== 'string' || fileName === '') return []
  const index = await loadIndex(file)
  return index ? matchCheatIndex(index, consoleFolder, fileName, title) : []
}

/** The matching lists for one game in one prepared system. Only reads. See findCheatLists for the rules. */
export function matchCheatIndex(index: PreparedIndex, consoleFolder: string, fileName: string, title: string): CheatListRef[] {
  if (typeof fileName !== 'string' || fileName === '') return []
  const ranked: { entry: Entry; exact: boolean; rank: number }[] = []
  const seen = new Set<string>()
  const add = (entry: Entry, exact: boolean, rank: number) => {
    if (seen.has(entry.name)) return
    seen.add(entry.name)
    ranked.push({ entry, exact, rank })
  }

  for (const entry of index.byBase.get(libretroName(stripExtension(fileName))) ?? []) add(entry, true, 0)

  const fileInfo = describeName(fileName, consoleFolder)
  const shown = typeof title === 'string' && title.trim() !== '' ? describeName(`${title.trim()}.cht`, '') : null
  const keys = new Set<string>()
  if (fileInfo.titleKey !== '') keys.add(titleKeyOf(fileInfo.titleKey, fileInfo.differences))
  // The title shown for the game counts too, but only when it carries the same tags as the file name.
  if (shown && shown.titleKey !== '' && sameTags(shown.differences, fileInfo.differences)) {
    keys.add(titleKeyOf(shown.titleKey, shown.differences))
  }
  const region = fileInfo.region ?? shown?.region ?? null
  for (const key of keys) {
    for (const entry of index.byTitle.get(key) ?? []) add(entry, entry.region === region, entry.region === region ? 1 : 2)
  }

  ranked.sort((a, b) => a.rank - b.rank || (a.entry.name < b.entry.name ? -1 : a.entry.name > b.entry.name ? 1 : 0))
  return ranked.slice(0, MAX_LISTS).map(({ entry, exact }) => ({
    name: entry.name,
    device: entry.device,
    url: cheatListUrl(index.commit, index.folder, entry.name),
    exact
  }))
}
