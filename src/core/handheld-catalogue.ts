import catalogueJson from '../../data/handheld-settings.json'

/*
 * The emulator settings the handheld app can change. One list, in data/handheld-settings.json. The desktop app
 * offers these and writes only their ids and values. The handheld script is built from the same list, so the card
 * can never name a file, key or value of its own.
 */

/**
 * The files a setting may name. "retroarch" means both RetroArch folders (32-bit and 64-bit). "ppsspp" means PPSSPP's
 * ppsspp.ini and ppsspp.ini.sdl on the games cards (the launcher copies one over the other at each start).
 * "rewind_core", "shape_core" and "shader_core" mean RetroArch's per-core override files for the cores the boot script lists.
 * Those settings are written by the boot script itself, not by the generic table, so these file names have no paths of their own.
 */
export const SETTING_FILES = ['retroarch', 'es_settings', 'ppsspp', 'mupen64plus', 'flycast', 'rewind_core', 'shape_core', 'shader_core'] as const
export type SettingFile = (typeof SETTING_FILES)[number]

export interface SettingChoice {
  value: string
  label: string
}

export interface SettingEntry {
  id: string
  name: string
  help: string
  group: string
  file: SettingFile
  key: string
  /**
   * "ra": RetroArch's key = "value" lines. "es": EmulationStation's XML lines, which need a tag.
   * "ini": PPSSPP's Key = value lines, which only count inside their section (see `section`).
   */
  style: 'ra' | 'es' | 'ini'
  /** Only for style "es": the XML tag the value is written with. */
  tag?: 'bool' | 'string' | 'int'
  /** Only for style "ini": the [Section] the key must be in. Other sections are never touched. */
  section?: string
  values: SettingChoice[]
}

export interface SettingsCatalogue {
  format: number
  /** The RetroArch and EmulationStation settings. */
  settings: SettingEntry[]
  /** The PSP (PPSSPP) settings. Kept in their own list so the RetroArch list above stays exactly as it was. */
  psp?: SettingEntry[]
  /** The standalone N64 (Mupen64Plus) settings: mupen64plus.cfg, changed only inside their [Section]. */
  n64?: SettingEntry[]
  /** The standalone Dreamcast (Flycast) settings: emu.cfg, changed only inside [config]. */
  dreamcast?: SettingEntry[]
  /** The screen shape per console (RetroArch's per-core override files). Shown in their own section on the Handheld tab. */
  shape?: SettingEntry[]
  /** Menu sound and music settings in es_settings.cfg (EmulationStation's own names, such as audio.persystem). */
  sound?: SettingEntry[]
  /** The menu mode (EmulationStation's UIMode in es_settings.cfg). Applied by its own step in the boot script. */
  ui?: SettingEntry[]
  /**
   * The screen effect per console. Its values are not in the catalogue: they are the presets the handheld found in
   * RetroArch's shader folders, listed on the card at each start. So "values" is empty here, and the desktop checks each
   * choice against that list. The boot script keeps the same four consoles in its own table.
   */
  effect?: SettingEntry[]
}

/** The lists of ini settings, after the RetroArch list. Each is its own list so earlier tests keep their counts. */
const INI_LISTS = ['psp', 'n64', 'dreamcast'] as const
/**
 * The lists of ordinary settings after the main list. "ui" is EmulationStation's menu mode, which the boot script handles
 * itself.
 */
const RA_LISTS = ['shape', 'sound', 'ui', 'effect'] as const
/** The lists whose entries take their values from the card, not from this file. */
const CARD_VALUE_LISTS: readonly string[] = ['effect']
/** The files an ini setting may name. */
const INI_FILES: readonly string[] = ['ppsspp', 'mupen64plus', 'flycast']

const ID = /^[a-z][a-z0-9_]{0,39}$/
const KEY = /^[A-Za-z0-9_]{1,60}$/
const VALUE = /^[A-Za-z0-9._-]{1,40}$/
const SECTION = /^[A-Za-z0-9_.-]{1,40}$/
const INI_KEY = /^[A-Za-z0-9_.]{1,60}$/
const TAGS = ['bool', 'string', 'int']

/** Every problem with a catalogue, in plain words. An empty list means it is well formed. */
export function catalogueProblems(catalogue: unknown): string[] {
  const problems: string[] = []
  const c = catalogue as Partial<SettingsCatalogue> | null
  if (!c || c.format !== 1 || !Array.isArray(c.settings) || [...INI_LISTS, ...RA_LISTS].some((name) => c[name] !== undefined && !Array.isArray(c[name]))) {
    return ['The catalogue must have format 1 and a list of settings.']
  }
  const ids = new Set<string>()
  const all = [...c.settings, ...INI_LISTS.flatMap((name) => c[name] ?? []), ...RA_LISTS.flatMap((name) => c[name] ?? [])]
  for (const entry of all as Partial<SettingEntry>[]) {
    const where = `Setting "${String(entry?.id)}"`
    if (typeof entry?.id !== 'string' || !ID.test(entry.id)) problems.push(`${where}: the id must be lower-case letters, digits and _.`)
    else if (ids.has(entry.id)) problems.push(`${where}: the id is used twice.`)
    else ids.add(entry.id)
    if (typeof entry?.name !== 'string' || entry.name.trim() === '') problems.push(`${where}: needs a plain name.`)
    if (typeof entry?.help !== 'string' || entry.help.trim() === '' || /[\r\n]/.test(entry.help)) problems.push(`${where}: needs a one-line help text.`)
    if (typeof entry?.group !== 'string' || entry.group.trim() === '') problems.push(`${where}: needs a group.`)
    if (!(SETTING_FILES as readonly string[]).includes(entry?.file as string)) problems.push(`${where}: the file must be one of ${SETTING_FILES.join(', ')}.`)
    const keyOk = typeof entry?.key === 'string' && (entry.style === 'ini' || entry.style === 'es' ? INI_KEY : KEY).test(entry.key)
    if (!keyOk) problems.push(`${where}: the key must be a plain word.`)
    if (entry?.style !== 'ra' && entry?.style !== 'es' && entry?.style !== 'ini') problems.push(`${where}: the style must be ra, es or ini.`)
    if (entry?.style === 'es' && !TAGS.includes(entry.tag as string)) problems.push(`${where}: an es setting needs a tag: bool, string or int.`)
    if (entry?.style !== 'es' && entry.tag !== undefined) problems.push(`${where}: only an es setting has a tag.`)
    if (entry?.style === 'ini' && (typeof entry.section !== 'string' || !SECTION.test(entry.section))) problems.push(`${where}: an ini setting needs a section name, such as Graphics.`)
    if (entry?.style !== 'ini' && entry?.section !== undefined) problems.push(`${where}: only an ini setting has a section.`)
    if (entry?.style === 'ini' && !INI_FILES.includes(entry.file as string)) problems.push(`${where}: an ini setting must use ${INI_FILES.join(', ')}.`)
    if (CARD_VALUE_LISTS.some((name) => (c[name as 'effect'] ?? []).includes(entry as SettingEntry))) {
      if (!Array.isArray(entry?.values) || entry.values.length !== 0) problems.push(`${where}: its values come from the handheld, so the list must be empty here.`)
    } else if (!Array.isArray(entry?.values) || entry.values.length < 2) {
      problems.push(`${where}: needs at least two values.`)
    } else {
      const seen = new Set<string>()
      for (const choice of entry.values) {
        if (typeof choice?.value !== 'string' || !VALUE.test(choice.value)) problems.push(`${where}: a value is not a plain word or number.`)
        else if (seen.has(choice.value)) problems.push(`${where}: value "${choice.value}" is listed twice.`)
        else seen.add(choice.value)
        if (typeof choice?.label !== 'string' || choice.label.trim() === '') problems.push(`${where}: a value has no label.`)
      }
    }
  }
  return problems
}

const parsed = catalogueJson as SettingsCatalogue
const problems = catalogueProblems(parsed)
if (problems.length > 0) throw new Error(`data/handheld-settings.json is not valid: ${problems.join(' ')}`)

/** The RetroArch and EmulationStation settings, checked when the app starts. */
export const SETTINGS_CATALOGUE: SettingEntry[] = parsed.settings

/** The PSP (PPSSPP) settings. */
export const PSP_SETTINGS: SettingEntry[] = parsed.psp ?? []

/** The standalone N64 (Mupen64Plus) settings. */
export const N64_SETTINGS: SettingEntry[] = parsed.n64 ?? []

/** The standalone Dreamcast (Flycast) settings. */
export const DREAMCAST_SETTINGS: SettingEntry[] = parsed.dreamcast ?? []

/** The screen shape per console: one setting for each RetroArch core the boot script knows. */
export const SHAPE_SETTINGS: SettingEntry[] = parsed.shape ?? []

/** The menu's music setting: only the music folder of the console, or one pool. */
export const SOUND_SETTINGS: SettingEntry[] = parsed.sound ?? []

/** The menu mode: Full, Kiosk or Kid. Shown on the Handheld tab with its own warning, never in the emulator list. */
export const UI_SETTINGS: SettingEntry[] = parsed.ui ?? []

/** The screen effect per console. Values come from the handheld's shader folders, not from this list. */
export const EFFECT_SETTINGS: SettingEntry[] = parsed.effect ?? []

/** The RetroArch, EmulationStation and PSP settings, in the order the screen shows them. */
export const ALL_SETTINGS: SettingEntry[] = [...SETTINGS_CATALOGUE, ...PSP_SETTINGS]

/** Every setting the handheld app can change, including the standalone N64 and Dreamcast ones. Used for the table and the screen. */
export const EVERY_SETTING: SettingEntry[] = [
  ...ALL_SETTINGS, ...N64_SETTINGS, ...DREAMCAST_SETTINGS, ...SHAPE_SETTINGS, ...SOUND_SETTINGS, ...UI_SETTINGS
]

/** The entry with this id, or undefined. Only ids in the catalogue are ever used. */
export function settingById(id: string): SettingEntry | undefined {
  return EVERY_SETTING.find((entry) => entry.id === id)
}

/** True when this value is one of the choices of this setting. */
export function isChoice(entry: SettingEntry, value: unknown): value is string {
  return typeof value === 'string' && entry.values.some((choice) => choice.value === value)
}

/** The longest preset name the app will carry: a path inside RetroArch's shader folder, with at most three parts. */
export const EFFECT_NAME_MAX = 120
const EFFECT_NAME_CHARS = /^[A-Za-z0-9][A-Za-z0-9 ._/-]*$/

/**
 * A preset's path inside RetroArch's shader folder, such as "crt/crt-geom.glslp": letters, digits, space, dot, dash and
 * "/" only; no "..", no empty part, no part that starts with a dot, at most three parts, and a .glslp or .slangp name.
 * Names from the card are checked with this before anything is shown, saved or written.
 */
export function isEffectName(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > EFFECT_NAME_MAX || !EFFECT_NAME_CHARS.test(value)) return false
  if (value.includes('..') || value.includes('//') || value.endsWith('/')) return false
  if (!/\.(glslp|slangp)$/.test(value)) return false
  const parts = value.split('/')
  return parts.length <= 3 && parts.every((part) => part !== '' && !part.startsWith('.') && !part.endsWith(' '))
}

/** The ids of the screen-effect settings, in the order the screen shows them. */
export const EFFECT_IDS: string[] = EFFECT_SETTINGS.map((entry) => entry.id)
