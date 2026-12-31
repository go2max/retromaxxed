import { createHash, randomBytes } from 'node:crypto'
import { lstat, mkdir, open, readdir, readFile, rename, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import appSource from '../../handheld/app.sh?raw'
import { duplicateAwkDefinitions, duplicateLanguagesShell, duplicateRegionsShell } from './handheld-duplicates'
import { LANGUAGE_CHOICES } from './game-release'
import { REGIONS } from './duplicates'
import bootSource from '../../handheld/payload/boot.sh?raw'
import gameEndSource from '../../handheld/payload/game-end.sh?raw'
import gameStartSource from '../../handheld/payload/game-start.sh?raw'
import saveTypes from '../../data/save-types.json'
import { EFFECT_IDS, EVERY_SETTING, isChoice, isEffectName, settingById } from './handheld-catalogue'
import { parseHelpLevel, type HelpLevel } from './help-level'
import { AUTOSAVE_CHOICE, type AutosaveValue } from './autosave-offer'
import type {
  BackgroundPicture,
  EffectList,
  EffectOption,
  HandheldOutcome,
  HandheldSettings,
  HandheldStatus,
  ThemeBackgrounds
} from './handheld-types'
import { allConsoles, consoleInfo, consoleName } from './consoles'
import { checkDrive } from './safety'
import { gamesPartitions, scanGames, withGamesPartition } from './scan'
import { scanThemes, themesConf, type ThemeScan } from './themes'
import { isThemeName } from './theme-name'
import { MAX_WIFI_CHECK_BYTES, parseWifiCheck, WIFI_CHECK_FILE, wifiView, type WifiView } from './wifi-check'
import type { ConsoleSummary, Drive } from './types'
import { applyHandheldEdits, type TextEdit } from './changes'

/*
 * The handheld side of the app: the helper that goes on the card's Tools menu, its settings file, and the background
 * pictures. Everything is inside the games partition: tools/, rk3326-studio/ and themes/. Nothing else is touched.
 * Files are written to a temporary name, read back, then renamed. Only a file that carries our name is replaced.
 */

/** The version of the helper and of the scripts it installs. The scripts carry the same number on their "Version" line. */
export const HELPER_VERSION = '1.0.0'
export const HELPER_FILE = 'RetroMaxxed.sh'
const MARKER = 'RetroMaxxed'
/** The entry and marker before 1.0.0. A card written by 0.1.0 still has them, so both count as ours. */
export const LEGACY_HELPER_FILE = 'RK3326 Studio.sh'
const LEGACY_MARKER = 'RK3326 Studio'
const TOOLS = 'tools'

/** True when a tool file is the handheld app's own (the current name or the name from before 1.0.0). */
export function isOurHelper(text: string): boolean {
  return text.includes(MARKER) || text.includes(LEGACY_MARKER)
}

/**
 * Reads the handheld app's entry in the tools folder: the current file, or the one a 0.1.0 card has when the current one
 * is not there. A file that is there but not ours is returned as it is, never replaced by the other name.
 */
async function readHelperFile(toolsDir: string): Promise<Read> {
  const current = await readFileSafely(join(toolsDir, HELPER_FILE), MAX_HELPER_BYTES)
  if (current.kind !== 'missing') return current
  return readFileSafely(join(toolsDir, LEGACY_HELPER_FILE), MAX_HELPER_BYTES)
}
export const FOLDER = 'rk3326-studio'
const SETTINGS = 'settings.conf'
const STATUS = 'helper.json'
const THEMES_CONF = 'themes.conf'
const BACKGROUNDS = 'backgrounds'
const ARCHIVE = join('.rk3326-studio', 'archive', 'backgrounds')
const MAX_SETTINGS_BYTES = 4096
const MAX_STATUS_BYTES = 4096
const MAX_HELPER_BYTES = 512 * 1024
const MAX_THEMES_CONF_BYTES = 256 * 1024
const MAX_PICTURE_BYTES = 2 * 1024 * 1024
const MAX_PICTURES = 500
const PICTURE_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,139}\.(png|jpe?g)$/i
const SHA256 = /^[0-9a-f]{64}$/
/** Zone names only: letters, digits, _ + - and /, no "..", no leading or trailing "/". The handheld checks the rest. */
const ZONE_NAME = /^[A-Za-z0-9_+][A-Za-z0-9_+/-]{0,79}$/
/** The helper's own state folder on the card, and the file that keeps the last time seen at the end of a game. */
const STATE_FOLDER = 'state'
const CLOCK_SEEN = 'clock-seen.txt'
const SETTINGS_NOTE = '# RetroMaxxed settings. Read at every start. Plain key=value lines; nothing here is run.'

export const DEFAULT_SETTINGS: HandheldSettings = {
  startupVolume: null,
  timeZone: null,
  backgrounds: 'off',
  screensaver: false,
  recordGames: false,
  saveCopies: false,
  setClock: false
}

/** Set when a path on the card is a link, a special file, or otherwise not something this app will touch. */
class Unsafe extends Error {}

/* ---- The bundled helper ---- */

/**
 * The helper for the Tools menu: its template with the three scripts it installs written in, as heredocs.
 * Built from the files in handheld/ at build time, so the copy on the card is exactly the one that is tested.
 */
/** The placeholder in the scripts in handheld/ that is replaced by HELPER_VERSION when the app is built. */
export const VERSION_MARK = '@@HELPER_VERSION@@'

/**
 * The moment the app was started, in seconds. The helper refuses a saved clock time more than five years after it.
 * The code has no build date of its own, so this is the closest it can get; the five-year margin covers the difference.
 */
export const BUILD_EPOCH = Math.floor(Date.now() / 1000)
/** The placeholder in the boot script that is replaced by BUILD_EPOCH. */
export const BUILD_EPOCH_MARK = '@@BUILD_EPOCH@@'

/** Each screen of the app: one file in handheld/screens, joined in the order of its name. */
const screenSources: Record<string, string> = import.meta.glob('../../handheld/screens/*.sh', {
  query: '?raw',
  import: 'default',
  eager: true
}) as Record<string, string>

function withVersion(text: string): string {
  return text.split(VERSION_MARK).join(HELPER_VERSION)
}

/** The screens, in file-name order, as one block of the app. */
export function screensBlock(): string {
  return Object.keys(screenSources)
    .sort()
    .map((key) => lf(screenSources[key]!).replace(/\n+$/, ''))
    .join('\n\n')
}

/**
 * The handheld app: its script with the screens and the three scripts it installs written in, as heredocs.
 * Built from the files in handheld/ at build time, so the copy on the card is exactly the one that is tested.
 * Each screen file adds one entry line; see docs/handheld-helper.md "Adding a screen".
 */
export function buildApp(): string {
  const screensMarker = '#@@SCREENS@@'
  const marker = '#@@PAYLOADS@@'
  const template = withVersion(lf(appSource))
  if (template.split(screensMarker).length !== 2) throw new Error('The app has no single screens marker.')
  if (template.split(marker).length !== 2) throw new Error('The app has no single payload marker.')
  const tableMarker = '#@@HANDHELD_TABLE@@'
  const foldersMarker = '#@@CONSOLE_FOLDERS@@'
  const bootText = withVersion(lf(bootSource)).split(BUILD_EPOCH_MARK).join(String(BUILD_EPOCH))
  if (bootText.split(tableMarker).length !== 2) throw new Error('The boot script has no single settings table marker.')
  if (bootText.split(foldersMarker).length !== 2) throw new Error('The boot script has no single console folders marker.')
  const extensionsMarker = '#@@SAVE_EXTENSIONS@@'
  if (bootText.split(extensionsMarker).length !== 2) throw new Error('The boot script has no single save extensions marker.')
  if (bootText.split(DUPLICATE_MARK).length !== 2) throw new Error('The boot script has no single duplicate tables marker.')
  const blocks = [
    ['PAYLOAD_BOOT', bootText.replace(tableMarker, () => handheldTable()).replace(foldersMarker, () => consoleFoldersTable()).replace(extensionsMarker, () => saveExtensionsLine()).replace(DUPLICATE_MARK, () => duplicateAwkDefinitions())],
    ['PAYLOAD_GAME_START', gameStartSource],
    ['PAYLOAD_GAME_END', gameEndSource]
  ].map(([name, body]) => {
    const text = (name === 'PAYLOAD_BOOT' ? body! : withVersion(lf(body!))).replace(/\n+$/, '')
    const end = `RK3326_STUDIO_EOF_${name}`
    if (text.split('\n').includes(end)) throw new Error(`${name} contains its own end marker.`)
    return `${name}=$(cat <<'${end}'\n${text}\n${end}\n)`
  })
  // Functions, not strings: the scripts contain "$'" sequences that a string replacement would expand.
  return template
    .replace(screensMarker, () => screensWithDuplicates())
    .replace(marker, () => blocks.join('\n'))
}

/** The save-file endings the boot script copies, from data/save-types.json: one shell line. Names have no spaces or quotes. */
export function saveExtensionsLine(): string {
  const endings = saveTypes.extensions.filter((ext) => /^\.[a-z0-9.]+$/.test(ext))
  if (endings.length !== saveTypes.extensions.length) throw new Error('A save extension in data/save-types.json is not plain.')
  return `SAVE_EXTENSIONS='${endings.join(' ')}'`
}

/** The placeholder in the boot script and the screens that is replaced by the duplicate tables (see handheld-duplicates.ts). */
const DUPLICATE_MARK = '#@@DUPLICATE_DEFINITIONS@@'

/** The screens, with the duplicate tables and the region list written in. Each marker must appear once in the screens. */
function screensWithDuplicates(): string {
  const text = withVersion(screensBlock())
  const regionsMark = '#@@DUPLICATE_REGIONS@@'
  const languagesMark = '#@@DUPLICATE_LANGUAGES@@'
  if (text.split(DUPLICATE_MARK).length !== 2) throw new Error('The screens have no single duplicate tables marker.')
  if (text.split(regionsMark).length !== 2) throw new Error('The screens have no single region list marker.')
  if (text.split(languagesMark).length !== 2) throw new Error('The screens have no single language list marker.')
  return text
    .replace(DUPLICATE_MARK, () => duplicateAwkDefinitions())
    .replace(regionsMark, () => duplicateRegionsShell())
    .replace(languagesMark, () => duplicateLanguagesShell())
}

/**
 * The emulator settings as a fixed table for the boot script: one row per setting, fields joined by "|". Built from
 * data/handheld-settings.json, so the script on the card has no file, key or value of its own.
 */
export function handheldTable(): string {
  const rows = EVERY_SETTING.map((entry) =>
    // An ini setting's style carries its section: "ini:Graphics". Section names have no "|" in them (the catalogue checks).
    [entry.id, entry.file, entry.key, entry.style === 'ini' ? `ini:${entry.section}` : entry.style, entry.tag ?? '-', entry.values.map((choice) => choice.value).join(' ')].join('|')
  )
  return ['HANDHELD_TABLE=(', ...rows.map((row) => `  '${row}'`), ')'].join('\n')
}

/** The same as buildApp: kept under its earlier name for the code that already calls it. */
export function buildHelper(): string {
  return buildApp()
}

function lf(text: string): string {
  return text.replace(/\r\n?/g, '\n')
}

/* ---- Settings ---- */

export interface ParsedSettings {
  settings: HandheldSettings
  removeRequested: boolean
}

/** What the full read adds: the emulator settings the card asks for, and lines this version does not know. */
export interface ParsedFull extends ParsedSettings {
  /** Only catalogue ids with a listed value. */
  choices: Record<string, string>
  /** Kept exactly as they are when the settings are saved. */
  kept: string[]
  /** The console list the app wrote: null when the card has no "hidden" line, so the app has not set it. */
  menu: ConsoleMenuLines
  /** The answer to "How much should the app do for you?", as the card has it. Null when missing or unknown: not answered. */
  helpLevel: HelpLevel | null
  /** The theme the handheld should use at its next start, or null for the menu's own theme. */
  theme: string | null
  /** The region and language the duplicate rules use, as the card has them. Null for a line that is not there. */
  duplicates: DuplicateChoices | null
}

/**
 * The region and language for the "Find duplicates" rules, from this computer. A value is a name from the duplicate
 * rules' own lists; '' means the person chose "no preference"; null means the card has no line, so the handheld asks.
 */
export interface DuplicateChoices {
  region: string | null
  language: string | null
}

const KNOWN_KEYS = new Set(['format', 'volume', 'brightness', 'timezone', 'backgrounds', 'screensaver', 'recordGames', 'saveCopies', 'saveCopiesRemove', 'clock', 'remove', 'hidden', 'sort', 'theme', 'help', 'region', 'language'])
/** The clock line: the computer's time in UTC, as whole seconds. Only digits, 1 to 12 of them. */
const CLOCK_VALUE = /^[0-9]{1,12}$/

/** A zone name as the card may hold it: the same shape the handheld accepts, and no "..". */
export function isZoneName(value: unknown): value is string {
  return typeof value === 'string' && ZONE_NAME.test(value) && !value.includes('..') && !value.includes('//') && !value.endsWith('/')
}
const CHOICE_LINE = /^set\.([a-z][a-z0-9_]{0,39})=(.*)$/
/** A screen-effect line: effect.<console id>=<preset name>. The name is checked with isEffectName. */
const EFFECT_LINE = /^effect\.([a-z][a-z0-9_]{0,39})=(.*)$/
/** The list the handheld writes at each start: screen-effects.txt in the card's rk3326-studio folder. */
export const EFFECT_FILE = 'screen-effects.txt'
const MAX_EFFECT_LIST_BYTES = 64 * 1024
const MAX_EFFECT_OPTIONS = 300
export { isThemeName } from './theme-name'

/** Reads the settings the way the helper does: line by line, nothing run. Bad values keep the default. */
export function parseSettings(text: string): ParsedSettings {
  const { settings, removeRequested } = parseFull(text)
  return { settings, removeRequested }
}

/** As parseSettings, and also the emulator settings and the lines this version does not know. */
export function parseFull(text: string): ParsedFull {
  const settings: HandheldSettings = { ...DEFAULT_SETTINGS }
  let removeRequested = false
  const choices: Record<string, string> = {}
  const kept: string[] = []
  const menu: ConsoleMenuLines = { hidden: null, sort: null }
  let helpLevel: HelpLevel | null = null
  let theme: string | null = null
  let region: string | null = null
  let language: string | null = null
  let duplicatesOnCard = false
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\r$/, '')
    if (line.trim() === '' || line.startsWith('#')) continue
    const choice = CHOICE_LINE.exec(line)
    if (choice) {
      const entry = settingById(choice[1]!)
      if (entry && isChoice(entry, choice[2])) choices[entry.id] = choice[2]
      else kept.push(line)
      continue
    }
    const effect = EFFECT_LINE.exec(line)
    if (effect) {
      if (EFFECT_IDS.includes(effect[1]!) && isEffectName(effect[2])) choices[effect[1]!] = effect[2]
      else kept.push(line)
      continue
    }
    const eq = line.indexOf('=')
    if (eq <= 0) {
      kept.push(line)
      continue
    }
    const key = line.slice(0, eq)
    const value = line.slice(eq + 1)
    if (!KNOWN_KEYS.has(key)) kept.push(line)
    if (key === 'volume' && (value === '' || /^(\d|\d\d|100)$/.test(value))) {
      settings.startupVolume = value === '' ? null : Number(value)
    } else if (key === 'brightness' && (value === '' || /^(2\d|[3-9]\d|100)$/.test(value))) {
      settings.startupBrightness = value === '' ? null : Number(value)
    } else if (key === 'timezone' && (value === '' || isZoneName(value))) {
      settings.timeZone = value === '' ? null : value
    } else if (key === 'backgrounds' && (value === 'off' || value === 'every-start' || value === 'every-day')) {
      settings.backgrounds = value
    } else if (key === 'screensaver' && (value === '0' || value === '1')) {
      settings.screensaver = value === '1'
    } else if (key === 'recordGames' && (value === '0' || value === '1')) {
      settings.recordGames = value === '1'
    } else if (key === 'saveCopies' && (value === '0' || value === '1')) {
      settings.saveCopies = value === '1'
    } else if (key === 'clock' && CLOCK_VALUE.test(value)) {
      settings.setClock = true
    } else if (key === 'remove' && value === '1') {
      removeRequested = true
    } else if (key === 'hidden') {
      menu.hidden = folderList(value)
    } else if (key === 'sort' && (SORT_CHOICES as readonly string[]).includes(value)) {
      menu.sort = value as SortChoice
    } else if (key === 'theme' && isThemeName(value)) {
      theme = value
    } else if (key === 'help') {
      helpLevel = parseHelpLevel(value)
    } else if (key === 'region' && (value === '' || (REGIONS as string[]).includes(value))) {
      region = value
      duplicatesOnCard = true
    } else if (key === 'language' && (value === '' || (LANGUAGE_CHOICES as string[]).includes(value))) {
      language = value
      duplicatesOnCard = true
    }
  }
  const duplicates = duplicatesOnCard ? { region: region ?? null, language: language ?? null } : null
  return { settings, removeRequested, choices, kept, menu, theme, helpLevel, duplicates }
}

/** The settings file for these values. A removal request is kept when `removeRequested` is set. */
export function formatSettings(
  settings: HandheldSettings,
  removeRequested: boolean,
  choices: Record<string, string> = {},
  kept: string[] = [],
  menu: ConsoleMenuLines = { hidden: null, sort: null },
  nowSeconds: number = Math.floor(Date.now() / 1000),
  theme: string | null = null,
  helpLevel: HelpLevel | null = null,
  removeCopies: boolean = false,
  duplicates: DuplicateChoices | null = null
): string {
  const lines = [
    SETTINGS_NOTE,
    'format=1',
    `volume=${settings.startupVolume === null ? '' : String(settings.startupVolume)}`,
    `timezone=${settings.timeZone ?? ''}`,
    `backgrounds=${settings.backgrounds}`,
    `screensaver=${settings.screensaver ? 1 : 0}`,
    `recordGames=${settings.recordGames ? 1 : 0}`,
    `saveCopies=${settings.saveCopies ? 1 : 0}`
  ]
  // The starting brightness. Written only when chosen: a card without the line keeps the handheld's own brightness.
  if (settings.startupBrightness !== null && settings.startupBrightness !== undefined) lines.push(`brightness=${settings.startupBrightness}`)
  // The theme the handheld should use. Left out when the person chose the menu's own theme.
  if (theme !== null) lines.push(`theme=${theme}`)
  // The answer to the first question. Written only when there is one: an unknown value on the card stays "not answered".
  if (helpLevel !== null) lines.push(`help=${helpLevel}`)
  // Asked for when the save copies are turned off and the person chose to remove them. The handheld removes its folder.
  if (removeCopies && !settings.saveCopies) lines.push('saveCopiesRemove=1')
  // Written at each save while the choice is on: the computer's time, which is the one to set the handheld's clock to.
  if (settings.setClock) lines.push(`clock=${nowSeconds}`)
  if (removeRequested) lines.push('remove=1')
  for (const entry of EVERY_SETTING) {
    const value = choices[entry.id]
    if (value !== undefined && isChoice(entry, value)) lines.push(`set.${entry.id}=${value}`)
  }
  for (const id of EFFECT_IDS) {
    const value = choices[id]
    if (value !== undefined && isEffectName(value)) lines.push(`effect.${id}=${value}`)
  }
  if (menu.hidden !== null) lines.push(`hidden=${menu.hidden.join(';')}`)
  if (menu.sort !== null) lines.push(`sort=${menu.sort}`)
  // The region and language for the duplicate rules. A line is written only for a value the card has or the computer gave.
  if (duplicates !== null && duplicates.region !== null) lines.push(`region=${duplicates.region}`)
  if (duplicates !== null && duplicates.language !== null) lines.push(`language=${duplicates.language}`)
  lines.push(...kept)
  return lines.join('\n') + '\n'
}

/**
 * Checks choices from the window: catalogue ids with their listed values, and screen-effect ids with a preset name.
 * A preset name is also checked against the card's list when it is saved. Returns null when any is not valid.
 */
function validChoices(value: unknown): Record<string, string> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const out: Record<string, string> = {}
  for (const [id, choice] of Object.entries(value as Record<string, unknown>)) {
    if (EFFECT_IDS.includes(id)) {
      if (!isEffectName(choice)) return null
    } else {
      const entry = settingById(id)
      if (!entry || !isChoice(entry, choice)) return null
    }
    out[id] = choice as string
  }
  return out
}

/** The list the handheld wrote at its last start. null when it has not written one, or it cannot be read as ours. */
export function parseEffectList(text: string): EffectList | null {
  const lines = text.split('\n').map((line) => line.replace(/\r$/, ''))
  if (!lines.includes('format=1')) return null
  const options: EffectOption[] = []
  let skipped = 0
  let folders = 0
  for (const line of lines) {
    const skippedLine = /^skipped=([0-9]{1,6})$/.exec(line)
    if (skippedLine) {
      skipped = Number(skippedLine[1])
      continue
    }
    const foldersLine = /^folders=([0-2])$/.exec(line)
    if (foldersLine) {
      folders = Number(foldersLine[1])
      continue
    }
    if (!line.startsWith('effect=')) continue
    const [name = '', passes = '', builds = ''] = line.slice('effect='.length).split('|')
    if (!isEffectName(name)) {
      skipped += 1
      continue
    }
    const shown = /^[0-9]{1,4}$/.test(passes) ? Number(passes) : null
    const where = builds.split(' ').filter((b): b is '64' | '32' => b === '64' || b === '32')
    if (where.length === 0) {
      skipped += 1
      continue
    }
    if (options.length >= MAX_EFFECT_OPTIONS) {
      skipped += 1
      continue
    }
    options.push({ name, passes: shown, builds: [...new Set(where)] })
  }
  return { folders, options, skipped }
}

function validSettings(value: unknown): HandheldSettings | null {
  if (typeof value !== 'object' || value === null) return null
  const s = value as Record<string, unknown>
  const volume = s.startupVolume
  if (!(volume === null || (Number.isInteger(volume) && (volume as number) >= 0 && (volume as number) <= 100))) return null
  const brightness = s.startupBrightness
  if (!(brightness === undefined || brightness === null || (Number.isInteger(brightness) && (brightness as number) >= 20 && (brightness as number) <= 100))) return null
  if (s.backgrounds !== 'off' && s.backgrounds !== 'every-start' && s.backgrounds !== 'every-day') return null
  if (typeof s.screensaver !== 'boolean' || typeof s.recordGames !== 'boolean' || typeof s.saveCopies !== 'boolean') return null
  if (!(s.timeZone === null || isZoneName(s.timeZone))) return null
  if (typeof s.setClock !== 'boolean') return null
  return {
    startupVolume: volume as number | null,
    startupBrightness: (brightness ?? null) as number | null,
    timeZone: s.timeZone,
    backgrounds: s.backgrounds,
    screensaver: s.screensaver,
    recordGames: s.recordGames,
    saveCopies: s.saveCopies,
    setClock: s.setClock
  }
}

/* ---- The card ---- */

type Card = { ok: true; root: string } | { ok: false; reason: string }

/** The one games partition of the card, or the plain reason it can't be used. */
export async function cardFor(drive: Drive): Promise<Card> {
  const safety = checkDrive(drive)
  if (!safety.ok) return { ok: false, reason: safety.reason }
  const partitions = gamesPartitions(await withGamesPartition(drive))
  if (partitions.length === 0) return { ok: false, reason: 'No games partition (EASYROMS) was found on this card.' }
  if (partitions.length > 1) return { ok: false, reason: 'This card has more than one games partition, so the handheld app cannot choose one.' }
  const root = partitions[0]!.mountPath
  if (!root) return { ok: false, reason: 'The games partition is not mounted.' }
  return { ok: true, root }
}

type Kind = 'missing' | 'folder' | 'file' | 'link' | 'other'

async function kindOf(path: string): Promise<Kind> {
  try {
    const info = await lstat(path)
    if (info.isSymbolicLink()) return 'link'
    if (info.isDirectory()) return 'folder'
    if (info.isFile()) return 'file'
    return 'other'
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return 'missing'
    throw error
  }
}

/** Makes sure a folder exists and is a real folder. Refuses links and anything else. */
export async function ensureFolder(path: string): Promise<void> {
  const kind = await kindOf(path)
  if (kind === 'missing') {
    await mkdir(path)
    return
  }
  if (kind !== 'folder') throw new Unsafe()
}

type Read =
  | { kind: 'missing' }
  /** Too big to be ours. Nothing is read from it. */
  | { kind: 'big' }
  | { kind: 'file'; text: string; version: string }

export async function readFileSafely(path: string, limit: number): Promise<Read> {
  const kind = await kindOf(path)
  if (kind === 'missing') return { kind: 'missing' }
  if (kind !== 'file') throw new Unsafe()
  const info = await lstat(path)
  if (info.size > limit) return { kind: 'big' }
  const bytes = await readFile(path)
  if (bytes.length > limit) return { kind: 'big' }
  return { kind: 'file', text: bytes.toString('utf8'), version: sha256(bytes) }
}

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/** Reasons a write can fail, in the words the outcomes use. */
function reasonOf(error: unknown): 'card-full' | 'card-removed' | 'other' {
  if (error instanceof Unsafe) return 'other'
  const code = (error as NodeJS.ErrnoException | undefined)?.code
  if (code === 'ENOSPC' || code === 'EDQUOT') return 'card-full'
  if (code === 'ENOENT' || code === 'EIO' || code === 'ENXIO' || code === 'ENODEV') return 'card-removed'
  return 'other'
}

/**
 * Writes `bytes` as `dir/name`. Replaces only a plain file (never a link). Writes to a temporary name first,
 * reads it back, then renames it over the old file. Throws when something is not right; nothing half-written is left.
 */
export async function writeFileSafely(dir: string, name: string, bytes: Buffer): Promise<void> {
  const target = join(dir, name)
  const kind = await kindOf(target)
  if (kind !== 'missing' && kind !== 'file') throw new Unsafe()
  const temp = join(dir, `.rk3326-${randomBytes(6).toString('hex')}.tmp`)
  try {
    const handle = await open(temp, 'wx')
    try {
      await handle.writeFile(bytes)
      await handle.sync()
    } finally {
      await handle.close()
    }
    if (!(await readFile(temp)).equals(bytes)) throw new Unsafe()
    if ((await kindOf(target)) !== kind) throw new Unsafe()
    await rename(temp, target)
  } catch (error) {
    await unlink(temp).catch(() => {})
    throw error
  }
  if (!(await readFile(target)).equals(bytes)) throw new Unsafe()
}

/* ---- Reading the card ---- */

/** Looks at the card and says what the helper has, what it is set to, and which pictures and themes it can use. Only reads it, except that it keeps themes.conf up to date. */
export async function readHandheld(drive: Drive, options: { refreshThemes: boolean } = { refreshThemes: true }): Promise<HandheldStatus> {
  const notes: string[] = []
  try {
    const card = await cardFor(drive)
    if (!card.ok) return emptyStatus([card.reason])

    const studio = join(card.root, FOLDER)
    let settings: HandheldSettings = { ...DEFAULT_SETTINGS }
    let version: string | null = null
    let removeRequested = false
    let choices: Record<string, string> = {}
    const settingsFile = await readFileSafely(join(studio, SETTINGS), MAX_SETTINGS_BYTES)
    if (settingsFile.kind === 'file') {
      const parsed = parseFull(settingsFile.text)
      settings = parsed.settings
      removeRequested = parsed.removeRequested
      choices = parsed.choices
      version = settingsFile.version
    } else if (settingsFile.kind === 'big') {
      notes.push('The settings file is too big to be ours, so the handheld app does nothing with it. Saving settings will replace it.')
    }

    const tool = await readHelperFile(join(card.root, TOOLS))
    let helper: HandheldStatus['helper'] = 'not-installed'
    if (tool.kind === 'file' && isOurHelper(tool.text)) {
      const toolVersion = /^# Version: (\S+)/m.exec(tool.text)?.[1] ?? null
      const statusVersion = await readStatusVersion(studio)
      if (toolVersion !== HELPER_VERSION) helper = 'outdated'
      else if (statusVersion !== HELPER_VERSION) helper = 'waiting'
      else helper = 'ready'
    } else if (tool.kind === 'file') {
      notes.push(`${HELPER_FILE} is in the tools folder but is not ours, so it is left alone.`)
    }

    const pictures = await listPictures(join(studio, BACKGROUNDS))
    const scans = await scanThemes(join(card.root, 'themes'))
    const themes: ThemeBackgrounds[] = scans.map((scan) => ({ theme: scan.theme, places: scan.places.length }))
    for (const scan of scans) notes.push(themeNote(scan))

    if (helper === 'not-installed') notes.push('The RetroMaxxed entry is not on the card yet. Use the desktop app to add it.')
    if (helper === 'outdated') notes.push('The handheld app on the card is older than the desktop app. Use the desktop app to update it.')
    if (helper === 'waiting') notes.push('The handheld app is on the card. Open RetroMaxxed once from the Tools menu on the handheld.')
    if (removeRequested) notes.push('Removal is waiting. Open RetroMaxxed from the Tools menu on the handheld.')
    if (settings.backgrounds !== 'off' && pictures.length === 0) notes.push('Backgrounds are on, but there are no pictures yet.')

    // The only write in here. A card that has just been opened is only looked at, so the caller can leave it out.
    if (options.refreshThemes) await refreshThemesConf(studio, scans, notes)
    const effects = await readEffectList(studio)
    const wifi = await readWifi(studio)
    return { helper, settings, choices, effects, version, backgrounds: pictures, themes, notes, wifi }
  } catch {
    return emptyStatus(['The card could not be read safely. Nothing was changed.'])
  }
}

/**
 * The facts the check-up list needs from the handheld app's report on the card (#356): the clock settings and whether
 * in-game saves are only written on closing. Null when there is no settings report: the question is "not asked".
 * Read only. The same file and the same reader as readHandheld.
 */
export interface HandheldReport {
  helperOnCard: boolean
  setClock: boolean
  timeZone: string | null
  /** True when the report says autosave=0 (saves only on closing); false when it says an interval; null when it says nothing. */
  savesOnClose: boolean | null
}

/** The autosave reading from helper.json: a whole number of seconds, or null when missing or not a number. */
export function autosaveOf(text: string): number | null {
  try {
    const value = (JSON.parse(text) as { autosave?: unknown }).autosave
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 999_999 ? value : null
  } catch {
    return null
  }
}

export async function readHandheldReport(drive: Drive): Promise<HandheldReport | null> {
  try {
    const card = await cardFor(drive)
    if (!card.ok) return null
    const settingsFile = await readFileSafely(join(card.root, FOLDER, SETTINGS), MAX_SETTINGS_BYTES)
    if (settingsFile.kind !== 'file') return null
    const parsed = parseFull(settingsFile.text)
    const tool = await readHelperFile(join(card.root, TOOLS))
    // The handheld writes its autosave reading into helper.json at each start (boot.sh, autosave_reading), only when
    // both RetroArch configs agree. A missing or unreadable reading is null: not known.
    const status = await readFileSafely(join(card.root, FOLDER, STATUS), MAX_STATUS_BYTES)
    const autosave = status.kind === 'file' ? autosaveOf(status.text) : null
    return {
      helperOnCard: tool.kind === 'file' && isOurHelper(tool.text),
      setClock: parsed.settings.setClock,
      timeZone: parsed.settings.timeZone,
      savesOnClose: autosave === null ? null : autosave === 0,
    }
  } catch {
    return null
  }
}

function emptyStatus(notes: string[]): HandheldStatus {
  return { helper: 'not-installed', settings: { ...DEFAULT_SETTINGS }, choices: {}, effects: null, version: null, backgrounds: [], themes: [], notes, wifi: { kind: 'not-checked' } }
}

/** The screen effects the handheld listed, read from its folder on the card. null when there is no list. */
async function readEffectList(studio: string): Promise<EffectList | null> {
  const file = await readFileSafely(join(studio, EFFECT_FILE), MAX_EFFECT_LIST_BYTES)
  return file.kind === 'file' ? parseEffectList(file.text) : null
}

/** Only the Wi-Fi check, for the card's header. Reads two small files and changes nothing. */
export async function readWifiCheck(drive: Drive): Promise<WifiView> {
  try {
    const card = await cardFor(drive)
    if (!card.ok) return { kind: 'not-checked' }
    return await readWifi(join(card.root, FOLDER))
  } catch {
    return wifiView('bad', null)
  }
}

/** The Wi-Fi check the handheld wrote, judged against the card's last start (helper.json "time"). Unreadable is never "none". */
async function readWifi(studio: string): Promise<WifiView> {
  try {
    const check = await readFileSafely(join(studio, WIFI_CHECK_FILE), MAX_WIFI_CHECK_BYTES)
    if (check.kind === 'missing') return { kind: 'not-checked' }
    if (check.kind !== 'file') return wifiView('bad', null)
    const file = parseWifiCheck(check.text)
    const status = await readFileSafely(join(studio, STATUS), MAX_STATUS_BYTES)
    let startTime: string | null = null
    if (status.kind === 'file') {
      const data = JSON.parse(status.text) as unknown
      const time = typeof data === 'object' && data !== null ? (data as Record<string, unknown>).time : undefined
      startTime = typeof time === 'string' ? time : null
    }
    return wifiView(file ?? 'bad', startTime)
  } catch {
    return wifiView('bad', null)
  }
}

function themeNote(scan: ThemeScan): string {
  const count = scan.places.length
  if (count === 0) return `Theme "${scan.theme}": no background pictures can be swapped. ${scan.notes.join(' ')}`
  return `Theme "${scan.theme}": ${count} background place${count === 1 ? '' : 's'}. ${scan.notes.join(' ')}`
}

async function readStatusVersion(studio: string): Promise<string | null> {
  try {
    const file = await readFileSafely(join(studio, STATUS), MAX_STATUS_BYTES)
    if (file.kind !== 'file') return null
    const data = JSON.parse(file.text) as unknown
    if (typeof data !== 'object' || data === null) return null
    const version = (data as Record<string, unknown>).version
    return typeof version === 'string' ? version : null
  } catch {
    return null
  }
}

/** Background pictures in the card's folder, by name. Only plain picture files; links are never listed. */
async function listPictures(dir: string): Promise<BackgroundPicture[]> {
  let entries
  try {
    if ((await kindOf(dir)) !== 'folder') return []
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return []
  }
  const names = entries
    .filter((e) => e.isFile() && !e.name.startsWith('.') && PICTURE_NAME.test(e.name))
    .map((e) => e.name)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  const out: BackgroundPicture[] = []
  for (const name of names) {
    if (out.length >= MAX_PICTURES) break
    const info = await lstat(join(dir, name)).catch(() => null)
    if (!info || !info.isFile() || info.size === 0 || info.size > MAX_PICTURE_BYTES) continue
    // The app's own pictures are stored as bg-<random>-<name>; the name shown is the part the person chose.
    out.push({ id: name, name: name.replace(/\.[^.]+$/, '').replace(/^bg-[0-9a-f]{12}-/, ''), size: info.size })
  }
  return out
}

/** Keeps themes.conf in step with the themes on the card. Only when the studio folder is there already. */
async function refreshThemesConf(studio: string, scans: ThemeScan[], notes: string[]): Promise<void> {
  try {
    if ((await kindOf(studio)) !== 'folder') return
    const text = themesConf(scans)
    const bytes = Buffer.from(text, 'utf8')
    if (bytes.length > MAX_THEMES_CONF_BYTES) {
      notes.push('There are too many theme backgrounds to list. Some are not used.')
      return
    }
    const current = await readFileSafely(join(studio, THEMES_CONF), MAX_THEMES_CONF_BYTES)
    if (current.kind === 'file' && current.version === sha256(bytes)) return
    await writeFileSafely(studio, THEMES_CONF, bytes)
  } catch {
    notes.push('The theme list could not be saved for the handheld.')
  }
}

/* ---- Changing the card ---- */

/** Runs a change on the card and turns the result into an outcome. Nothing is reported as done unless it was. */
export async function writeCard(drive: Drive, action: (root: string) => Promise<void>): Promise<HandheldOutcome> {
  try {
    const card = await cardFor(drive)
    if (!card.ok) return { status: 'failed', reason: 'not-supported' }
    await action(card.root)
    return { status: 'done' }
  } catch (error) {
    if (error instanceof Changed) return { status: 'changed' }
    if (error instanceof Refused) return { status: 'failed', reason: error.reason }
    return { status: 'failed', reason: reasonOf(error) }
  }
}

/** The settings on the card are not the ones that were read. */
export class Changed extends Error {}

/** A change the app will not make, with the plain reason it gives the person. */
export class Refused extends Error {
  constructor(readonly reason: 'settings-unreadable' | 'all-hidden' | 'games-unreadable' | 'effect-not-listed') {
    super(reason)
  }
}

/**
 * Copies the helper into the tools folder, and makes the settings file if there isn't one. The helper then runs once
 * from the Tools menu on the handheld. A different file with the same name is never replaced.
 */
export async function installHelper(drive: Drive, helpLevel: HelpLevel | null = null, autosave: AutosaveValue | null = null): Promise<HandheldOutcome> {
  return writeCard(drive, async (root) => {
    const tools = join(root, TOOLS)
    const studio = join(root, FOLDER)
    await ensureFolder(tools)
    const existing = await readFileSafely(join(tools, HELPER_FILE), MAX_HELPER_BYTES)
    if (existing.kind === 'file' && !isOurHelper(existing.text)) throw new Unsafe()
    await ensureFolder(studio)
    await ensureFolder(join(studio, BACKGROUNDS)).catch(() => {})
    if ((await kindOf(join(studio, SETTINGS))) === 'missing') {
      const choices: Record<string, string> = autosave === null ? {} : { [AUTOSAVE_CHOICE]: autosave }
      await writeFileSafely(studio, SETTINGS, Buffer.from(formatSettings(DEFAULT_SETTINGS, false, choices, [], undefined, undefined, null, helpLevel, false), 'utf8'))
    } else if (helpLevel !== null || autosave !== null) {
      // An older card's settings get the answer too, and everything else in them is kept as it is. A save setting is
      // added only when the card has none: a choice already there wins. A settings file that can't be read is left alone.
      const current = await readFileSafely(join(studio, SETTINGS), MAX_SETTINGS_BYTES)
      if (current.kind === 'file') {
        const parsed = parseFull(current.text)
        const addAutosave = autosave !== null && parsed.choices[AUTOSAVE_CHOICE] === undefined
        const helpChanged = helpLevel !== null && parsed.helpLevel !== helpLevel
        if (helpChanged || addAutosave) {
          const choices = addAutosave ? { ...parsed.choices, [AUTOSAVE_CHOICE]: autosave } : parsed.choices
          await writeFileSafely(studio, SETTINGS, Buffer.from(formatSettings(parsed.settings, parsed.removeRequested, choices, parsed.kept, parsed.menu, undefined, parsed.theme, helpLevel ?? parsed.helpLevel, false, parsed.duplicates), 'utf8'))
        }
      }
    }
    const scans = await scanThemes(join(root, 'themes'))
    const themeText = Buffer.from(themesConf(scans), 'utf8')
    if (themeText.length <= MAX_THEMES_CONF_BYTES) await writeFileSafely(studio, THEMES_CONF, themeText)
    await writeFileSafely(tools, HELPER_FILE, Buffer.from(buildHelper(), 'utf8'))
    // A 0.1.0 entry (RK3326 Studio.sh) is replaced in this same step, so the Tools menu never shows two. It is removed
    // only when it is ours; a file that isn't ours is left alone.
    const legacy = await readFileSafely(join(tools, LEGACY_HELPER_FILE), MAX_HELPER_BYTES)
    if (legacy.kind === 'file' && isOurHelper(legacy.text)) await removeFileIfThere(join(tools, LEGACY_HELPER_FILE))
  })
}

/**
 * Asks the helper to remove itself and everything it changed, the next time it runs from the Tools menu.
 * Nothing is removed here. If the helper is not on the card, there is nothing to ask for.
 */
export async function requestRemoval(drive: Drive): Promise<HandheldOutcome> {
  return writeCard(drive, async (root) => {
    const tool = await readHelperFile(join(root, TOOLS))
    if (tool.kind !== 'file' || !isOurHelper(tool.text)) return
    const studio = join(root, FOLDER)
    await ensureFolder(studio)
    const current = await readFileSafely(join(studio, SETTINGS), MAX_SETTINGS_BYTES)
    const parsed = current.kind === 'file' ? parseFull(current.text) : null
    if (parsed?.removeRequested) return
    const settings = parsed?.settings ?? { ...DEFAULT_SETTINGS }
    await writeFileSafely(
      studio,
      SETTINGS,
      Buffer.from(formatSettings(settings, true, parsed?.choices, parsed?.kept, parsed?.menu, undefined, parsed?.theme ?? null, parsed?.helpLevel ?? null, false, parsed?.duplicates ?? null), 'utf8')
    )
  })
}

/**
 * The region and language written on save. The card's own answer stays; a value the card does not have yet comes from
 * this computer, when it knows one (the computer's country and language, as the desktop's rules read them).
 */
export function duplicateLinesToKeep(card: DuplicateChoices | null, computed: DuplicateChoices | null): DuplicateChoices | null {
  const region = card?.region ?? computed?.region ?? null
  const language = card?.language ?? computed?.language ?? null
  return region === null && language === null ? null : { region, language }
}

/**
 * Saves the settings. `version` must be the one from the last read, or the save is refused as changed. A removal
 * request already on the card is kept. `choices` are the emulator settings; leave it out to keep the card's own.
 * Lines this version does not know are kept as they are.
 */
export async function saveSettings(
  drive: Drive,
  settings: HandheldSettings,
  version: string | null,
  choices?: Record<string, string>,
  helpLevel?: HelpLevel | null,
  removeCopies: boolean = false,
  computed: DuplicateChoices | null = null
): Promise<HandheldOutcome> {
  const valid = validSettings(settings)
  if (valid === null) return { status: 'failed', reason: 'invalid' }
  const chosen = choices === undefined ? undefined : validChoices(choices)
  if (choices !== undefined && chosen === null) return { status: 'failed', reason: 'invalid' }
  if (version !== null && (typeof version !== 'string' || !SHA256.test(version))) return { status: 'failed', reason: 'invalid' }
  const card = await cardFor(drive).catch(() => null)
  if (!card?.ok) return { status: 'failed', reason: 'not-supported' }
  try {
    const studio = join(card.root, FOLDER)
    await ensureFolder(studio)
    const current = await readFileSafely(join(studio, SETTINGS), MAX_SETTINGS_BYTES)
    const currentVersion = current.kind === 'file' ? current.version : null
    if (currentVersion !== version) return { status: 'changed' }
    const parsed = current.kind === 'file' ? parseFull(current.text) : null
    const next = chosen === undefined || chosen === null ? parsed?.choices ?? {} : chosen
    // A screen effect can only be one the handheld listed at its last start. Any other name is refused, nothing is written.
    const listed = await readEffectList(studio)
    for (const id of EFFECT_IDS) {
      const name = next[id]
      if (name !== undefined && !listed?.options.some((option) => option.name === name)) return { status: 'failed', reason: 'effect-not-listed' }
    }
    const bytes = Buffer.from(
      formatSettings(valid, parsed?.removeRequested ?? false, next, parsed?.kept ?? [], parsed?.menu, undefined, parsed?.theme ?? null, helpLevel ?? parsed?.helpLevel ?? null, removeCopies === true, duplicateLinesToKeep(parsed?.duplicates ?? null, computed)),
      'utf8'
    )
    const edits: TextEdit[] = [{ path: `${FOLDER}/${SETTINGS}`, next: bytes, expectSha: version }]
    // Turning the clock choice off removes the last-seen time as well, so nothing is left behind. It is in the same change.
    if (!valid.setClock) {
      const clock = await readFileSafely(join(studio, STATE_FOLDER, CLOCK_SEEN), MAX_SETTINGS_BYTES)
      if (clock.kind === 'file') edits.push({ path: `${FOLDER}/${STATE_FOLDER}/${CLOCK_SEEN}`, next: Buffer.alloc(0), expectSha: clock.version, remove: true })
    }
    return await applyAsHandheld(drive, 'Saved handheld settings', edits)
  } catch (error) {
    return { status: 'failed', reason: reasonOf(error) }
  }
}

/** Writes handheld files as one change in History (undo puts them back). The window sees the same plain outcomes as before. */
async function applyAsHandheld(drive: Drive, title: string, edits: TextEdit[]): Promise<HandheldOutcome> {
  const outcome = await applyHandheldEdits(drive, { title, edits })
  if (outcome.status === 'done') return { status: 'done' }
  if (outcome.status === 'failed' && outcome.reason === 'changed-since-preview') return { status: 'changed' }
  if (outcome.status === 'failed' && (outcome.reason === 'no-room' || outcome.reason === 'card-removed')) {
    return { status: 'failed', reason: outcome.reason === 'no-room' ? 'card-full' : 'card-removed' }
  }
  return { status: 'failed', reason: 'other' }
}

/**
 * Sets the theme the handheld uses at its next start, or the menu's own theme when `name` is null. Only the theme
 * line changes; every other line is kept. The handheld checks that the theme is still on the card before it uses it.
 */
export async function saveTheme(drive: Drive, name: string | null): Promise<HandheldOutcome> {
  if (name !== null && !isThemeName(name)) return { status: 'failed', reason: 'invalid' }
  return writeCard(drive, async (root) => {
    const studio = join(root, FOLDER)
    await ensureFolder(studio)
    const current = await readFileSafely(join(studio, SETTINGS), MAX_SETTINGS_BYTES)
    if (current.kind === 'big') throw new Refused('settings-unreadable')
    const parsed = current.kind === 'file' ? parseFull(current.text) : null
    const settings = parsed?.settings ?? DEFAULT_SETTINGS
    await writeFileSafely(
      studio,
      SETTINGS,
      Buffer.from(formatSettings(settings, parsed?.removeRequested ?? false, parsed?.choices ?? {}, parsed?.kept ?? [], parsed?.menu, undefined, name, parsed?.helpLevel ?? null, false, parsed?.duplicates ?? null), 'utf8')
    )
  })
}

/**
 * The theme the card asks the handheld to use. `readable` is false when the card's settings could not be read, so
 * the answer is "can't tell" rather than "none". Reads only.
 */
export async function chosenTheme(drive: Drive): Promise<{ name: string | null; readable: boolean }> {
  const card = await cardFor(drive).catch(() => null)
  if (card === null || !card.ok) return { name: null, readable: false }
  try {
    const current = await readFileSafely(join(card.root, FOLDER, SETTINGS), MAX_SETTINGS_BYTES)
    if (current.kind === 'missing') return { name: null, readable: true }
    if (current.kind !== 'file') return { name: null, readable: false }
    return { name: parseFull(current.text).theme, readable: true }
  } catch {
    return { name: null, readable: false }
  }
}

/** The desktop's SSH request file (rk3326-studio/ssh-request.txt). Same safe write as the settings file. */
export const SSH_REQUEST_FILE = 'ssh-request.txt'
export const SSH_ANSWER_FILE = 'ssh-answer.txt'
const SSH_FILE_LIMIT = 1024

export async function saveSshRequest(drive: Drive, text: string): Promise<HandheldOutcome> {
  if (Buffer.byteLength(text, 'utf8') > SSH_FILE_LIMIT) return { status: 'failed', reason: 'invalid' }
  return writeCard(drive, async (root) => {
    const studio = join(root, FOLDER)
    await ensureFolder(studio)
    await writeFileSafely(studio, SSH_REQUEST_FILE, Buffer.from(text, 'utf8'))
    // Every request removes the old answer, so an answer that is there later is for this request.
    await removeFileIfThere(join(studio, SSH_ANSWER_FILE))
  })
}

/** Writes the RetroAchievements request (retroachievements-request.txt). Its text is never logged or recorded by this code. */
export async function saveRetroRequest(drive: Drive, text: string): Promise<HandheldOutcome> {
  if (Buffer.byteLength(text, 'utf8') > 1024) return { status: 'failed', reason: 'invalid' }
  return writeCard(drive, async (root) => {
    const studio = join(root, FOLDER)
    await ensureFolder(studio)
    await writeFileSafely(studio, 'retroachievements-request.txt', Buffer.from(text, 'utf8'))
  })
}

/**
 * Reads one small SSH file the handheld or this app wrote: its text, null when it is not there, or "bad" when it is
 * not a plain small file. Reads only.
 */
export async function readSshText(drive: Drive, name: string): Promise<string | null | 'bad'> {
  try {
    const card = await cardFor(drive)
    if (!card.ok) return 'bad'
    const read = await readFileSafely(join(card.root, FOLDER, name), SSH_FILE_LIMIT)
    if (read.kind === 'missing') return null
    if (read.kind !== 'file') return 'bad'
    return read.text
  } catch {
    return 'bad'
  }
}

/** Adds a picture for the helper to use. `bytes` must already be sized by the app: PNG or JPEG, at most 2 MB. */
export async function addBackground(drive: Drive, name: string, bytes: Uint8Array): Promise<HandheldOutcome> {
  const kind = pictureKind(bytes)
  if (kind === null || bytes.byteLength > MAX_PICTURE_BYTES) return { status: 'failed', reason: 'invalid' }
  const clean = String(name ?? '').replace(/\.[^.]*$/, '').replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40)
  const fileName = `bg-${randomBytes(6).toString('hex')}-${clean || 'picture'}.${kind}`
  return writeCard(drive, async (root) => {
    const studio = join(root, FOLDER)
    const dir = join(studio, BACKGROUNDS)
    await ensureFolder(studio)
    await ensureFolder(dir)
    const count = (await readdir(dir)).length
    if (count >= MAX_PICTURES) throw new Unsafe()
    await writeNew(dir, fileName, Buffer.from(bytes))
  })
}

/** Moves a picture out of the helper's list into the archive, where it can be found again. Nothing is deleted. */
export async function removeBackground(drive: Drive, id: string): Promise<HandheldOutcome> {
  if (typeof id !== 'string' || !PICTURE_NAME.test(id)) return { status: 'failed', reason: 'invalid' }
  return writeCard(drive, async (root) => {
    const dir = join(root, FOLDER, BACKGROUNDS)
    if ((await kindOf(join(dir, id))) !== 'file') throw new Unsafe()
    const archive = join(root, ARCHIVE)
    let folder = root
    for (const part of ARCHIVE.split(/[\\/]/)) {
      folder = join(folder, part)
      await ensureFolder(folder)
    }
    let target = join(archive, id)
    if ((await kindOf(target)) !== 'missing') {
      const dot = id.lastIndexOf('.')
      target = join(archive, `${id.slice(0, dot)}-${randomBytes(3).toString('hex')}${id.slice(dot)}`)
    }
    await rename(join(dir, id), target)
  })
}

/** A picture's type from its first bytes: PNG or JPEG, or null for anything else. */
function pictureKind(bytes: Uint8Array): 'png' | 'jpg' | null {
  if (bytes.byteLength < 8) return null
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'png'
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpg'
  return null
}

/** Removes a plain file when it is there. A link or a folder is refused, and nothing is removed then. */
async function removeFileIfThere(path: string): Promise<void> {
  const kind = await kindOf(path)
  if (kind === 'missing') return
  if (kind !== 'file') throw new Unsafe()
  await unlink(path)
}

/** Writes a file under a new random name. Never replaces anything. */
async function writeNew(dir: string, name: string, bytes: Buffer): Promise<void> {
  const target = join(dir, name)
  const temp = join(dir, `.rk3326-${randomBytes(6).toString('hex')}.tmp`)
  try {
    const handle = await open(temp, 'wx')
    try {
      await handle.writeFile(bytes)
      await handle.sync()
    } finally {
      await handle.close()
    }
    if (!(await readFile(temp)).equals(bytes)) throw new Unsafe()
    if ((await kindOf(target)) !== 'missing') throw new Unsafe()
    await rename(temp, target)
  } catch (error) {
    await unlink(temp).catch(() => {})
    throw error
  }
}

/* ---- Collections: one list per collection the handheld shows in its menu (see boot.sh, "Collections") ---- */

const COLLECTIONS = 'collections'
const LIST_SUFFIX = '.list'
const COLLECTION_NOTES_FILE = 'collections-notes.txt'
export const MAX_LIST_BYTES = 512 * 1024
export const MAX_LISTS = 50
const MAX_NOTES_BYTES = 8 * 1024
/** A collection's file name: no path parts, no commas, no control characters, no leading dot. Checked again on save. */
const LIST_NAME = /^[^./\\:*?"<>|,\u0000-\u001f\u007f-\u009f][^/\\:*?"<>|,\u0000-\u001f\u007f-\u009f]{0,159}$/

/** One list file as it is on the card. `text` is null when it could not be read safely or is too big. */
export interface CollectionFile {
  name: string
  text: string | null
  version: string | null
}

export type CollectionsRead =
  | { ok: true; files: CollectionFile[]; notes: string; tooMany: boolean }
  | { ok: false; reason: string }

/** Reads every list the app wrote, and the notes the handheld left. Nothing is changed. */
export async function readCollectionFiles(drive: Drive): Promise<CollectionsRead> {
  try {
    const card = await cardFor(drive)
    if (!card.ok) return { ok: false, reason: card.reason }
    const dir = join(card.root, FOLDER, COLLECTIONS)
    const kind = await kindOf(dir)
    const files: CollectionFile[] = []
    let tooMany = false
    if (kind === 'folder') {
      const names = (await readdir(dir)).filter((n) => n.endsWith(LIST_SUFFIX) && !n.startsWith('.')).sort()
      tooMany = names.length > MAX_LISTS
      for (const entry of names.slice(0, MAX_LISTS)) {
        const name = entry.slice(0, -LIST_SUFFIX.length)
        try {
          const file = await readFileSafely(join(dir, entry), MAX_LIST_BYTES)
          if (file.kind === 'file') files.push({ name, text: file.text, version: file.version })
          else files.push({ name, text: null, version: null })
        } catch {
          files.push({ name, text: null, version: null })
        }
      }
    } else if (kind !== 'missing') {
      return { ok: false, reason: 'The collections folder on the card is not a normal folder, so nothing was read from it.' }
    }
    const notesFile = await readFileSafely(join(card.root, FOLDER, COLLECTION_NOTES_FILE), MAX_NOTES_BYTES).catch(() => ({ kind: 'missing' as const }))
    const notes = notesFile.kind === 'file' ? notesFile.text : ''
    return { ok: true, files, notes, tooMany }
  } catch {
    return { ok: false, reason: 'The card could not be read safely. Nothing was changed.' }
  }
}

/**
 * Writes one list as `collections/<name>.list`. `version` is the one the screen last read for this list, or null for
 * a new one. A new list never replaces a file, including one whose name differs only in capitals.
 */
export async function saveCollectionList(drive: Drive, name: string, text: string, version: string | null): Promise<HandheldOutcome> {
  const bytes = Buffer.from(text, 'utf8')
  if (!LIST_NAME.test(name) || bytes.length > MAX_LIST_BYTES) return { status: 'failed', reason: 'invalid' }
  if (version !== null && !SHA256.test(version)) return { status: 'failed', reason: 'invalid' }
  const card = await cardFor(drive).catch(() => null)
  if (!card?.ok) return { status: 'failed', reason: 'not-supported' }
  try {
    const dir = join(card.root, FOLDER, COLLECTIONS)
    await ensureFolder(join(card.root, FOLDER))
    await ensureFolder(dir)
    const file = `${name}${LIST_SUFFIX}`
    const current = await readFileSafely(join(dir, file), MAX_LIST_BYTES)
    if (version === null) {
      if (current.kind !== 'missing') return { status: 'changed' }
      if ((await readdir(dir)).some((n) => n.toLowerCase() === file.toLowerCase())) return { status: 'changed' }
    } else if (current.kind !== 'file' || current.version !== version) {
      return { status: 'changed' }
    }
    return await applyAsHandheld(drive, `Saved collection: ${name}`, [{ path: `${FOLDER}/${COLLECTIONS}/${file}`, next: bytes, expectSha: version }])
  } catch (error) {
    return { status: 'failed', reason: reasonOf(error) }
  }
}

/**
 * Takes a list off the card as one change in History. The saved copy stays there, and Undo puts the list back.
 * The handheld removes the collection it made from that list at its next start.
 */
export async function archiveCollectionList(drive: Drive, name: string, version: string): Promise<HandheldOutcome> {
  if (!LIST_NAME.test(name) || !SHA256.test(version)) return { status: 'failed', reason: 'invalid' }
  const card = await cardFor(drive).catch(() => null)
  if (!card?.ok) return { status: 'failed', reason: 'not-supported' }
  try {
    const dir = join(card.root, FOLDER, COLLECTIONS)
    const file = `${name}${LIST_SUFFIX}`
    const current = await readFileSafely(join(dir, file), MAX_LIST_BYTES)
    if (current.kind !== 'file' || current.version !== version) return { status: 'changed' }
    return await applyAsHandheld(drive, `Removed collection: ${name}`, [
      { path: `${FOLDER}/${COLLECTIONS}/${file}`, next: Buffer.alloc(0), expectSha: version, remove: true }
    ])
  } catch (error) {
    return { status: 'failed', reason: reasonOf(error) }
  }
}

/**
 * Whether this card holds the handheld app (tools/RetroMaxxed.sh). The handheld reads collections only from the
 * system card, so a games-only card's lists show there only once the app is on the system card.
 */
export async function helperOnCard(drive: Drive): Promise<boolean> {
  try {
    const card = await cardFor(drive)
    if (!card.ok) return false
    const tool = await readHelperFile(join(card.root, TOOLS))
    return tool.kind === 'file' && isOurHelper(tool.text)
  } catch {
    return false
  }
}

/* ---- Consoles to show or hide, and their order ---- */

/** The sort orders the menu supports, as its SortSystems values. "none" is the menu's own order (an empty value). */
export const SORT_CHOICES = ['none', 'alpha', 'manufacturer', 'hardware', 'releaseDate'] as const
export type SortChoice = (typeof SORT_CHOICES)[number]
/** The two lines the app keeps for the menu. null means the line is not on the card. */
export interface ConsoleMenuLines {
  hidden: string[] | null
  sort: SortChoice | null
}
/** A console folder name as the menu uses it: lower case, no dots or slashes. */
const FOLDER_NAME = /^[a-z0-9][a-z0-9_-]{0,39}$/
const MAX_HIDDEN = 200

export interface ConsoleMenuRow {
  folder: string
  name: string
  games: number
  /** Hidden by the list the app saved. Consoles hidden on the handheld only are not known here. */
  hidden: boolean
}

export type ConsoleMenuStatus =
  | {
      status: 'ok'
      /** Consoles that have games on the card, by name. */
      rows: ConsoleMenuRow[]
      /** Known consoles with no games on the card. The menu already hides these. */
      withoutGames: string[]
      /** Every folder the saved list hides, including ones with no games. */
      hidden: string[]
      /** True when the card's settings file has a console list from the app. */
      saved: boolean
      sort: SortChoice | null
      version: string | null
      notes: string[]
    }
  | { status: 'failed'; reason: 'not-supported' | 'games-unreadable' }

/** Folder names from a settings value: known consoles only, each once, in order. Anything else is dropped. */
function folderList(value: string): string[] {
  const names = new Set<string>()
  for (const part of value.split(';')) {
    if (FOLDER_NAME.test(part) && consoleInfo(part)) names.add(part)
  }
  return [...names].sort()
}

/** The folder names from a window's list, or null when any is not a known console or the list is too long. */
function validHidden(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > MAX_HIDDEN) return null
  for (const name of value) {
    if (typeof name !== 'string' || !FOLDER_NAME.test(name) || !consoleInfo(name)) return null
  }
  return folderList((value as string[]).join(';'))
}

/** The console list and sort order the card has, with the game count of every console on it. Only reads. */
export async function readConsoleMenu(drive: Drive): Promise<ConsoleMenuStatus> {
  try {
    const card = await cardFor(drive)
    if (!card.ok) return { status: 'failed', reason: 'not-supported' }
    const notes: string[] = []
    const settingsFile = await readFileSafely(`${card.root}/${FOLDER}/${SETTINGS}`, MAX_SETTINGS_BYTES)
    let menu: ConsoleMenuLines = { hidden: null, sort: null }
    let version: string | null = null
    if (settingsFile.kind === 'file') {
      menu = parseFull(settingsFile.text).menu
      version = settingsFile.version
    } else if (settingsFile.kind === 'big') {
      notes.push('The settings file is too big to be ours, so the console list cannot be read from it.')
    } else {
      notes.push('The handheld app is not on this card yet. Add it above, then save this list.')
    }
    // A count that fails must not look like "no games": the screen says it couldn't be read instead.
    let summaries: ConsoleSummary[]
    try {
      summaries = await scanGames(card.root)
    } catch {
      return { status: 'failed', reason: 'games-unreadable' }
    }
    const hidden = new Set(menu.hidden ?? [])
    const rows: ConsoleMenuRow[] = summaries.map((s) => ({ folder: s.folder, name: consoleName(s.folder), games: s.games, hidden: hidden.has(s.folder) }))
    rows.sort((a, b) => a.name.localeCompare(b.name))
    const counted = new Set(summaries.map((s) => s.folder))
    const withoutGames = allConsoles().map((c) => c.folder).filter((f) => !counted.has(f))
    return {
      status: 'ok',
      rows,
      withoutGames,
      hidden: menu.hidden ?? [],
      saved: menu.hidden !== null || menu.sort !== null,
      sort: menu.sort,
      version,
      notes
    }
  } catch {
    return { status: 'failed', reason: 'not-supported' }
  }
}

/**
 * Saves which consoles the menu hides and its sort order. `hidden` is the full list of folders to hide; `version` is
 * the one from the last read. `withGames` is the list of consoles that have games, from readConsoleMenu, counted
 * before the card is locked; null when that count failed. Refuses, and changes nothing, when the settings can't be
 * read, when the count is missing, or when no console with games would be left showing. Other settings lines are kept.
 */
export async function saveConsoleMenu(drive: Drive, hidden: unknown, sort: unknown, version: unknown, withGames: unknown): Promise<HandheldOutcome> {
  const list = validHidden(hidden)
  if (list === null || typeof sort !== 'string' || !(SORT_CHOICES as readonly string[]).includes(sort)) {
    return { status: 'failed', reason: 'invalid' }
  }
  if (version !== null && (typeof version !== 'string' || !SHA256.test(version))) return { status: 'failed', reason: 'invalid' }
  if (withGames !== null && validHidden(withGames) === null) return { status: 'failed', reason: 'invalid' }
  return writeCard(drive, async (root) => {
    const studio = `${root}/${FOLDER}`
    const settingsPath = `${studio}/${SETTINGS}`
    if ((await kindOf(studio)) !== 'folder') throw new Refused('settings-unreadable')
    const current = await readFileSafely(settingsPath, MAX_SETTINGS_BYTES)
    if (current.kind !== 'file') throw new Refused('settings-unreadable')
    if (current.version !== version) throw new Changed()
    // The menu hides consoles with no games, so only consoles with games count as "showing". The boot script checks too.
    if (withGames === null) throw new Refused('games-unreadable')
    const hiddenNow = new Set(list)
    if (!(validHidden(withGames) as string[]).some((folder) => !hiddenNow.has(folder))) throw new Refused('all-hidden')
    const parsed = parseFull(current.text)
    await writeFileSafely(
      studio,
      SETTINGS,
      Buffer.from(
        formatSettings(parsed.settings, parsed.removeRequested, parsed.choices, parsed.kept, { hidden: list, sort: sort as SortChoice }, undefined, parsed.theme, parsed.helpLevel, false, parsed.duplicates),
        'utf8'
      )
    )
  })
}

/** The folder list for the boot script: every known console folder, space-separated, in one line. */
export function consoleFoldersTable(): string {
  const folders = allConsoles().map((c) => c.folder).filter((f) => FOLDER_NAME.test(f))
  return `CONSOLE_FOLDERS=' ${folders.join(' ')} '`
}
