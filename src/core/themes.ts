import { lstat, readdir, readFile } from 'node:fs/promises'
import { posix } from 'node:path'
import { XMLParser } from 'fast-xml-parser'

/*
 * Finds the full-screen background pictures of each EmulationStation theme on the card, so the handheld helper can
 * swap them. An image counts when it is an <image> in the "system" or "gamelist" view and either is named "background"
 * (sure: high when it is also full size at 0 0) or is full size at 0 0 (sure: medium). Nothing else is used.
 * Only reads. Never follows links, and never reads more than these limits allow.
 */

export type Sureness = 'high' | 'medium'

export interface ThemePlace {
  /** Relative to the theme folder, "/" separated. */
  path: string
  sure: Sureness
}

export interface ThemeScan {
  theme: string
  places: ThemePlace[]
  /** Plain sentences: what was found, what was skipped and why. */
  notes: string[]
}

export const THEME_LIMITS = {
  maxXmlBytes: 512 * 1024,
  maxXmlFiles: 300,
  maxFolderDepth: 4,
  maxIncludeDepth: 8,
  maxThemes: 200,
  maxPlaces: 200
} as const

const IMAGE_FILE = /\.(png|jpe?g)$/i
const VIEWS = new Set(['system', 'gamelist'])
const FULL = (x: number, y: number, w: number, h: number) =>
  Math.abs(x) < 1e-6 && Math.abs(y) < 1e-6 && Math.abs(w - 1) < 1e-6 && Math.abs(h - 1) < 1e-6

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  processEntities: false,
  htmlEntities: false,
  parseTagValue: false,
  trimValues: true,
  isArray: (name) => ['view', 'image', 'include', 'variables', 'sound'].includes(name)
})

type Node = Record<string, unknown>

/**
 * Works out the background places of one theme from its XML files and the picture files it holds.
 * `xml` maps each XML file's path (relative to the theme, "/" separated) to its text; `images` lists the picture files.
 * Pure: no disk access, so tests can use small made-up themes.
 */
export function analyseTheme(theme: string, xml: Map<string, string>, images: Set<string>): ThemeScan {
  const notes: string[] = []
  const found = new Map<string, Sureness>()
  const unresolved = new Set<string>()
  const unreadable = new Set<string>()

  for (const entry of xml.keys()) {
    const root = parseRoot(entry, xml, unreadable)
    if (root === null) continue
    const variables = new Map<string, string>()
    collectVariables(root, variables)
    walk(entry, root, 0, { xml, images, variables, found, unresolved, unreadable, visiting: new Set([entry]) })
  }

  const places = [...found.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .slice(0, THEME_LIMITS.maxPlaces)
    .map(([path, sure]) => ({ path, sure }))
  const high = places.filter((p) => p.sure === 'high').length
  const medium = places.length - high
  if (places.length === 0) notes.push('No background picture was found in the system or gamelist view.')
  else notes.push(`${places.length} background place${places.length === 1 ? '' : 's'}: ${high} sure, ${medium} likely.`)
  if (unreadable.size > 0) notes.push(`Not read (too big, has entities, or not well-formed): ${[...unreadable].join(', ')}.`)
  if (unresolved.size > 0) notes.push(`Paths that could not be worked out were skipped: ${[...unresolved].join(', ')}.`)
  return { theme, places, notes }
}

interface Walk {
  xml: Map<string, string>
  images: Set<string>
  variables: Map<string, string>
  found: Map<string, Sureness>
  unresolved: Set<string>
  unreadable: Set<string>
  visiting: Set<string>
}

function parseRoot(entry: string, xml: Map<string, string>, unreadable: Set<string>): Node | null {
  const text = xml.get(entry)
  if (text === undefined) return null
  if (/<!DOCTYPE|<!ENTITY/i.test(text) || byteLength(text) > THEME_LIMITS.maxXmlBytes) {
    unreadable.add(entry)
    return null
  }
  try {
    const doc = parser.parse(text) as Node
    const theme = doc.theme
    if (typeof theme !== 'object' || theme === null) {
      unreadable.add(entry)
      return null
    }
    return theme as Node
  } catch {
    unreadable.add(entry)
    return null
  }
}

function byteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength
}

function collectVariables(root: Node, out: Map<string, string>): void {
  for (const block of asArray(root.variables)) {
    if (typeof block !== 'object' || block === null) continue
    for (const [key, value] of Object.entries(block as Node)) {
      if (key.startsWith('@_')) continue
      const text = textOf(value)
      if (text !== null) out.set(key, text)
    }
  }
}

/** Follows <include> and reads every <view> of this file and of the files it includes. */
function walk(entry: string, root: Node, depth: number, state: Walk): void {
  const dir = posix.dirname(entry)
  for (const inc of asArray(root.include)) {
    const target = textOf(inc)
    if (target === null || depth >= THEME_LIMITS.maxIncludeDepth) continue
    const rel = resolveRelative(dir, target, state.variables, state.unresolved)
    if (rel === null || state.visiting.has(rel)) continue
    const text = state.xml.get(rel)
    if (text === undefined) continue
    const child = parseRoot(rel, state.xml, state.unreadable)
    if (child === null) continue
    collectVariables(child, state.variables)
    state.visiting.add(rel)
    walk(rel, child, depth + 1, state)
    state.visiting.delete(rel)
  }

  for (const view of asArray(root.view)) {
    if (typeof view !== 'object' || view === null) continue
    const names = String((view as Node)['@_name'] ?? '')
      .split(',')
      .map((s) => s.trim())
    if (!names.some((n) => VIEWS.has(n))) continue
    for (const image of asArray((view as Node).image)) {
      if (typeof image !== 'object' || image === null) continue
      considerImage(entry, image as Node, state)
    }
  }
}

function considerImage(entry: string, image: Node, state: Walk): void {
  const named = String(image['@_name'] ?? '') === 'background'
  const full = fullSize(image)
  if (!named && !full) return
  const pathText = textOf(image.path)
  if (pathText === null) return
  // A path worked out from a variable is never "sure".
  const sure: Sureness = named && full && !pathText.includes('${') ? 'high' : 'medium'
  const rel = resolveRelative(posix.dirname(entry), pathText, state.variables, state.unresolved)
  if (rel === null) return
  if (!IMAGE_FILE.test(rel) || !state.images.has(rel)) {
    state.unresolved.add(pathText.slice(0, 120))
    return
  }
  const previous = state.found.get(rel)
  if (previous === undefined || (previous === 'medium' && sure === 'high')) state.found.set(rel, sure)
}

function fullSize(image: Node): boolean {
  const pos = textOf(image.pos)
  const size = textOf(image.size)
  if (pos === null || size === null) return false
  const p = pos.split(/\s+/).map(Number)
  const s = size.split(/\s+/).map(Number)
  if (p.length !== 2 || s.length !== 2 || [...p, ...s].some((n) => !Number.isFinite(n))) return false
  return FULL(p[0]!, p[1]!, s[0]!, s[1]!)
}

/**
 * Turns a path from the XML into a theme-relative path. ${name} is replaced from <variables>; ${themePath} is the
 * theme folder. A leading "/" means the theme folder. Anything that would leave the theme gives null.
 */
function resolveRelative(dir: string, raw: string, variables: Map<string, string>, unresolved: Set<string>): string | null {
  const start = raw.trim()
  if (start === '' || start.includes('\\') || /[\u0000-\u001f]/.test(start)) return null
  let unknown = false
  const text = start.replace(/\$\{([^}]*)\}/g, (_m, name: string) => {
    if (name === 'themePath') return ''
    const value = variables.get(name)
    if (value === undefined) unknown = true
    return value ?? ''
  })
  if (unknown || text.includes('${')) {
    unresolved.add(start.slice(0, 120))
    return null
  }
  const rel = text.startsWith('/') ? posix.normalize(text.slice(1)) : posix.normalize(posix.join(dir, text))
  if (rel === '.' || rel === '' || rel.startsWith('/') || rel.split('/').includes('..')) return null
  return rel
}

function asArray(value: unknown): unknown[] {
  if (value === undefined || value === null) return []
  return Array.isArray(value) ? value : [value]
}

function textOf(value: unknown): string | null {
  if (typeof value === 'string') return value
  if (typeof value === 'number') return String(value)
  if (Array.isArray(value)) return value.length === 1 ? textOf(value[0]) : null
  return null
}

/* ---- Music a theme names ---- */

export interface ThemeSound {
  /** "directory": a folder of music. "bgsound": one music file, played on its own. */
  kind: 'directory' | 'bgsound'
  /** Relative to the theme folder, "/" separated. */
  path: string
}

/**
 * The music a theme names in its "system" view: <sound name="directory"> (a folder) and <sound name="bgsound"> (one
 * file), following <include>s. Only reads the XML text given. Paths that leave the theme or use unknown variables are
 * left out. Pure: no disk access.
 */
export function analyseThemeSounds(xml: Map<string, string>): ThemeSound[] {
  const out: ThemeSound[] = []
  const unresolved = new Set<string>()
  const unreadable = new Set<string>()
  for (const entry of xml.keys()) {
    const root = parseRoot(entry, xml, unreadable)
    if (root === null) continue
    const variables = new Map<string, string>()
    collectVariables(root, variables)
    collectSounds(entry, root, 0, { xml, variables, unresolved, unreadable, out, visiting: new Set([entry]) })
  }
  const seen = new Set<string>()
  return out.filter((s) => {
    const key = `${s.kind}\t${s.path}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  }).slice(0, 50)
}

interface SoundWalk {
  xml: Map<string, string>
  variables: Map<string, string>
  unresolved: Set<string>
  unreadable: Set<string>
  out: ThemeSound[]
  visiting: Set<string>
}

function collectSounds(entry: string, root: Node, depth: number, state: SoundWalk): void {
  const dir = posix.dirname(entry)
  for (const inc of asArray(root.include)) {
    const target = textOf(inc)
    if (target === null || depth >= THEME_LIMITS.maxIncludeDepth) continue
    const rel = resolveRelative(dir, target, state.variables, state.unresolved)
    if (rel === null || state.visiting.has(rel)) continue
    const child = parseRoot(rel, state.xml, state.unreadable)
    if (child === null) continue
    collectVariables(child, state.variables)
    state.visiting.add(rel)
    collectSounds(rel, child, depth + 1, state)
    state.visiting.delete(rel)
  }
  for (const view of asArray(root.view)) {
    if (typeof view !== 'object' || view === null) continue
    const names = String((view as Node)['@_name'] ?? '').split(',').map((s) => s.trim())
    if (!names.includes('system')) continue
    for (const sound of asArray((view as Node).sound)) {
      if (typeof sound !== 'object' || sound === null) continue
      const kind = String((sound as Node)['@_name'] ?? '')
      if (kind !== 'directory' && kind !== 'bgsound') continue
      const pathText = textOf((sound as Node).path)
      if (pathText === null) continue
      const rel = resolveRelative(dir, pathText, state.variables, state.unresolved)
      if (rel !== null) state.out.push({ kind, path: rel })
    }
  }
}

/** The text of every XML file in a theme folder (not followed through links). Only reads. */
export async function readThemeXml(folder: string): Promise<Map<string, string>> {
  const xml = new Map<string, string>()
  await gather(folder, '', 0, xml, new Set<string>(), [])
  return xml
}

/* ---- The card ---- */

/** Scans every theme folder inside `themesFolder`. Only reads. A theme with an unreadable folder is reported, not guessed at. */
export async function scanThemes(themesFolder: string): Promise<ThemeScan[]> {
  let entries
  try {
    const info = await lstat(themesFolder)
    if (!info.isDirectory() || info.isSymbolicLink()) return []
    entries = await readdir(themesFolder, { withFileTypes: true })
  } catch {
    return []
  }
  const out: ThemeScan[] = []
  const folders = entries
    .filter((e) => e.isDirectory() && !e.name.startsWith('.') && !e.name.includes('\t') && !e.name.includes('\n'))
    .map((e) => e.name)
    .sort()
    .slice(0, THEME_LIMITS.maxThemes)
  for (const name of folders) {
    out.push(await scanOneTheme(name, join2(themesFolder, name)))
  }
  return out
}

async function scanOneTheme(name: string, folder: string): Promise<ThemeScan> {
  const xml = new Map<string, string>()
  const images = new Set<string>()
  const skipped: string[] = []
  await gather(folder, '', 0, xml, images, skipped)
  const scan = analyseTheme(name, xml, images)
  if (skipped.length > 0) scan.notes.push(`Links or extra files were skipped: ${skipped.slice(0, 5).join(', ')}.`)
  return scan
}

async function gather(
  folder: string,
  rel: string,
  depth: number,
  xml: Map<string, string>,
  images: Set<string>,
  skipped: string[]
): Promise<void> {
  if (depth > THEME_LIMITS.maxFolderDepth) return
  let entries
  try {
    entries = await readdir(join2(folder, rel), { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue
    const childRel = rel ? `${rel}/${entry.name}` : entry.name
    if (entry.isSymbolicLink()) {
      skipped.push(childRel)
      continue
    }
    if (entry.isDirectory()) {
      await gather(folder, childRel, depth + 1, xml, images, skipped)
    } else if (entry.isFile()) {
      if (/\.xml$/i.test(entry.name)) {
        if (xml.size >= THEME_LIMITS.maxXmlFiles) continue
        const info = await lstat(join2(folder, childRel)).catch(() => null)
        if (!info || info.size > THEME_LIMITS.maxXmlBytes) {
          xml.set(childRel, '')
          continue
        }
        xml.set(childRel, await readFile(join2(folder, childRel), 'utf8').catch(() => ''))
      } else if (IMAGE_FILE.test(entry.name)) {
        images.add(childRel)
      }
    }
  }
}

function join2(a: string, b: string): string {
  if (b === '') return a
  return `${a.replace(/[\\/]+$/, '')}/${b}`
}

/* ---- themes.conf ---- */

/** The text of themes.conf for these scans. Names or paths with a tab or line break are left out. */
export function themesConf(scans: ThemeScan[]): string {
  const lines = [
    '# RK3326 Studio: theme backgrounds. Written by the app; the handheld helper reads it at every start.',
    'format\t1'
  ]
  for (const scan of scans) {
    if (!safeField(scan.theme)) continue
    for (const place of scan.places) {
      if (!safeField(place.path)) continue
      lines.push(`place\t${scan.theme}\t${place.sure}\t${place.path}`)
    }
  }
  return lines.join('\n') + '\n'
}

function safeField(value: string): boolean {
  return value.length > 0 && !/[\t\r\n\u0000]/.test(value)
}
