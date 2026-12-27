import artIndexJson from '../../data/art/index.json'
import { describeName, REGIONS } from './duplicates'
import type { ArtReference } from './types'

/** One repository's list, as written by scripts/build-art-index.mjs. No pictures, only names. */
export interface ArtList {
  repo: string
  commit: string
  /** Every picture name without .png, sorted. Links are included here too. */
  names: string[]
  /** Picture name -> the real picture it points to, for symlinks. */
  links: Record<string, string>
}

interface Candidate {
  /** Real picture name, without .png. */
  name: string
  region: string | null
  /** Position in the preference order. Lower is better. */
  rank: number
}

/** A list prepared for matching. Built once per console. */
export interface ArtListIndex {
  repo: string
  commit: string
  /** Exact picture name -> real picture name. */
  exact: Map<string, string>
  /** Clean title + tags that make a copy different -> candidates, best first. */
  byTitle: Map<string, Candidate[]>
}

/** Folder on the card -> list file name in data/art. Only consoles with a list appear here. */
const LIST_FILES = artIndexJson as Record<string, string>

/** Loaders for each list file. A static map keeps the lists bundled for Vitest, the main build and the packaged app. */
const LOADERS: Record<string, () => Promise<unknown>> = {
  'Atari_-_2600.json': () => import('../../data/art/Atari_-_2600.json'),
  'Atari_-_5200.json': () => import('../../data/art/Atari_-_5200.json'),
  'Atari_-_7800.json': () => import('../../data/art/Atari_-_7800.json'),
  'Atari_-_Lynx.json': () => import('../../data/art/Atari_-_Lynx.json'),
  'Bandai_-_WonderSwan.json': () => import('../../data/art/Bandai_-_WonderSwan.json'),
  'Bandai_-_WonderSwan_Color.json': () => import('../../data/art/Bandai_-_WonderSwan_Color.json'),
  'Coleco_-_ColecoVision.json': () => import('../../data/art/Coleco_-_ColecoVision.json'),
  'GCE_-_Vectrex.json': () => import('../../data/art/GCE_-_Vectrex.json'),
  'Mattel_-_Intellivision.json': () => import('../../data/art/Mattel_-_Intellivision.json'),
  'Microsoft_-_MSX.json': () => import('../../data/art/Microsoft_-_MSX.json'),
  'Microsoft_-_MSX2.json': () => import('../../data/art/Microsoft_-_MSX2.json'),
  'NEC_-_PC_Engine_-_TurboGrafx_16.json': () => import('../../data/art/NEC_-_PC_Engine_-_TurboGrafx_16.json'),
  'NEC_-_PC_Engine_CD_-_TurboGrafx-CD.json': () => import('../../data/art/NEC_-_PC_Engine_CD_-_TurboGrafx-CD.json'),
  'NEC_-_PC_Engine_SuperGrafx.json': () => import('../../data/art/NEC_-_PC_Engine_SuperGrafx.json'),
  'Nintendo_-_Family_Computer_Disk_System.json': () => import('../../data/art/Nintendo_-_Family_Computer_Disk_System.json'),
  'Nintendo_-_Game_Boy.json': () => import('../../data/art/Nintendo_-_Game_Boy.json'),
  'Nintendo_-_Game_Boy_Advance.json': () => import('../../data/art/Nintendo_-_Game_Boy_Advance.json'),
  'Nintendo_-_Game_Boy_Color.json': () => import('../../data/art/Nintendo_-_Game_Boy_Color.json'),
  'Nintendo_-_Nintendo_64.json': () => import('../../data/art/Nintendo_-_Nintendo_64.json'),
  'Nintendo_-_Nintendo_DS.json': () => import('../../data/art/Nintendo_-_Nintendo_DS.json'),
  'Nintendo_-_Nintendo_Entertainment_System.json': () => import('../../data/art/Nintendo_-_Nintendo_Entertainment_System.json'),
  'Nintendo_-_Pokemon_Mini.json': () => import('../../data/art/Nintendo_-_Pokemon_Mini.json'),
  'Nintendo_-_Super_Nintendo_Entertainment_System.json': () => import('../../data/art/Nintendo_-_Super_Nintendo_Entertainment_System.json'),
  'Nintendo_-_Virtual_Boy.json': () => import('../../data/art/Nintendo_-_Virtual_Boy.json'),
  'SNK_-_Neo_Geo_Pocket.json': () => import('../../data/art/SNK_-_Neo_Geo_Pocket.json'),
  'SNK_-_Neo_Geo_Pocket_Color.json': () => import('../../data/art/SNK_-_Neo_Geo_Pocket_Color.json'),
  'Sega_-_32X.json': () => import('../../data/art/Sega_-_32X.json'),
  'Sega_-_Dreamcast.json': () => import('../../data/art/Sega_-_Dreamcast.json'),
  'Sega_-_Game_Gear.json': () => import('../../data/art/Sega_-_Game_Gear.json'),
  'Sega_-_Master_System_-_Mark_III.json': () => import('../../data/art/Sega_-_Master_System_-_Mark_III.json'),
  'Sega_-_Mega-CD_-_Sega_CD.json': () => import('../../data/art/Sega_-_Mega-CD_-_Sega_CD.json'),
  'Sega_-_Mega_Drive_-_Genesis.json': () => import('../../data/art/Sega_-_Mega_Drive_-_Genesis.json'),
  'Sega_-_SG-1000.json': () => import('../../data/art/Sega_-_SG-1000.json'),
  'Sega_-_Saturn.json': () => import('../../data/art/Sega_-_Saturn.json'),
  'Sony_-_PlayStation.json': () => import('../../data/art/Sony_-_PlayStation.json'),
  'Sony_-_PlayStation_Portable.json': () => import('../../data/art/Sony_-_PlayStation_Portable.json')
}

/** Characters that Libretro replaces with "_" in picture names: & * / : ` < > ? \ | and the double quote. */
const LIBRETRO_UNSAFE = /[&*/:`<>?\\|"]/g
const LIBRETRO_BASE = 'https://raw.githubusercontent.com/libretro-thumbnails'

/** The name Libretro gives a file: each character in LIBRETRO_UNSAFE becomes "_". */
export function libretroName(text: string): string {
  return text.replace(LIBRETRO_UNSAFE, '_')
}

/** Address of one picture in the Libretro collection. Each part is encoded, so &, #, %, + and accents survive. */
export function pictureUrl(repo: string, commit: string, name: string): string {
  return `${LIBRETRO_BASE}/${encodeURIComponent(repo)}/${encodeURIComponent(commit)}/Named_Snaps/${encodeURIComponent(name)}.png`
}

function isArtList(value: unknown): value is ArtList {
  if (typeof value !== 'object' || value === null) return false
  const v = value as Partial<ArtList>
  return (
    typeof v.repo === 'string' &&
    typeof v.commit === 'string' &&
    Array.isArray(v.names) &&
    v.names.every((n) => typeof n === 'string') &&
    typeof v.links === 'object' &&
    v.links !== null &&
    Object.values(v.links).every((n) => typeof n === 'string')
  )
}

/** Rank for choosing between regional copies: USA, World, Europe, Japan, then other regions, then no region. */
function rankOf(region: string | null): number {
  if (region === null) return REGIONS.length + 1
  const at = REGIONS.indexOf(region)
  return at < 0 ? REGIONS.length : at
}

function titleKeyOf(titleKey: string, differences: string[]): string {
  return [titleKey, ...differences].join('\u0000')
}

/** Prepares one list for matching. Each name is read with the duplicate rules, so tags and regions are known. */
export function indexList(list: ArtList): ArtListIndex {
  const exact = new Map<string, string>()
  const byTitle = new Map<string, Candidate[]>()
  const seenReal = new Set<string>()
  for (const name of list.names) {
    const real = list.links[name] ?? name
    exact.set(name, real)
    if (seenReal.has(real)) continue
    seenReal.add(real)
    // Libretro names have no extension, so ".png" is given to the duplicate rules to strip.
    const info = describeName(`${real}.png`, '')
    if (info.titleKey === '') continue
    const key = titleKeyOf(info.titleKey, info.differences)
    const bucket = byTitle.get(key) ?? []
    bucket.push({ name: real, region: info.region, rank: rankOf(info.region) })
    byTitle.set(key, bucket)
  }
  for (const candidates of byTitle.values()) {
    candidates.sort((a, b) => a.rank - b.rank || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  }
  return { repo: list.repo, commit: list.commit, exact, byTitle }
}

function reference(index: ArtListIndex, name: string, exact: boolean): ArtReference {
  return { name, url: pictureUrl(index.repo, index.commit, name), exact }
}

function stripExtension(fileName: string): string {
  const dot = fileName.lastIndexOf('.')
  return dot > 0 ? fileName.slice(0, dot) : fileName
}

function sameList(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i])
}

/**
 * Finds the picture for one game in one prepared list. Never guesses by similarity. In order:
 * 1. The exact file name without its extension (after Libretro's character rule).
 * 2. The same clean title and tags, with the same region. Exact.
 * 3. The same clean title and tags, in the preferred region order. Not exact: may be another region.
 * A name with a tag such as Hack, Beta, Proto or Demo only matches a game whose file has that same tag.
 */
export function matchInIndex(index: ArtListIndex, fileName: string, title: string, consoleFolder: string): ArtReference | null {
  const exactName = libretroName(stripExtension(fileName))
  const real = index.exact.get(exactName)
  if (real !== undefined) return reference(index, real, true)

  const file = describeName(fileName, consoleFolder)
  if (file.titleKey === '') return null
  // The title shown for the game must agree with the file name: same clean title and same tags. Otherwise it's a guess.
  const shown = describeName(`${title}.png`, '')
  if (shown.titleKey !== file.titleKey || !sameList(shown.differences, file.differences)) return null

  const candidates = index.byTitle.get(titleKeyOf(file.titleKey, file.differences))
  if (!candidates || candidates.length === 0) return null
  const region = file.region ?? shown.region
  const sameRegion = candidates.find((c) => c.region === region)
  if (sameRegion) return reference(index, sameRegion.name, true)
  return reference(index, candidates[0]!.name, false)
}

const indexes = new Map<string, Promise<ArtListIndex | null>>()

/** The prepared list for a console folder, loaded once. Null when the console has no list, or its list can't be read. */
export function artListFor(consoleFolder: string): Promise<ArtListIndex | null> {
  const folder = consoleFolder.toLowerCase()
  const file = LIST_FILES[folder]
  if (!file) return Promise.resolve(null)
  let found = indexes.get(file)
  if (!found) {
    found = loadList(file)
    indexes.set(file, found)
  }
  return found
}

async function loadList(file: string): Promise<ArtListIndex | null> {
  const loader = LOADERS[file]
  if (!loader) return null
  try {
    const module = (await loader()) as { default?: unknown }
    const data = module.default ?? module
    return isArtList(data) ? indexList(data) : null
  } catch {
    return null
  }
}

/** True when the console has a gameplay list. Ports and arcade consoles never do. */
export function hasArtList(consoleFolder: string): boolean {
  return LIST_FILES[consoleFolder.toLowerCase()] !== undefined
}

/**
 * The gameplay picture for one game, from the built-in list for its console. Null when the console has no
 * list, the game's name doesn't match one, or the console is "ports" (scripts have no in-game pictures).
 */
export async function findReference(consoleFolder: string, fileName: string, title: string): Promise<ArtReference | null> {
  if (consoleFolder.toLowerCase() === 'ports') return null
  const index = await artListFor(consoleFolder)
  if (!index) return null
  return matchInIndex(index, fileName, title, consoleFolder)
}
