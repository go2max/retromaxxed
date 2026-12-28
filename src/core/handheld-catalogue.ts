import catalogueJson from '../../data/handheld-settings.json'

/*
 * The emulator settings the handheld app can change. One list, in data/handheld-settings.json. The desktop app
 * offers these and writes only their ids and values. The handheld script is built from the same list, so the card
 * can never name a file, key or value of its own.
 */

/**
 * The files a setting may name. "retroarch" means both RetroArch folders (32-bit and 64-bit). "ppsspp" means PPSSPP's
 * ppsspp.ini and ppsspp.ini.sdl on the games cards (the launcher copies one over the other at each start).
 * "rewind_core" means RetroArch's per-core override files for the cores the boot script lists. Those settings are
 * written by the boot script itself, not by the generic table, so this file name has no paths of its own.
 */
export const SETTING_FILES = ['retroarch', 'es_settings', 'ppsspp', 'rewind_core'] as const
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
}

const ID = /^[a-z][a-z0-9_]{0,39}$/
const KEY = /^[A-Za-z0-9_]{1,60}$/
const VALUE = /^[A-Za-z0-9._-]{1,40}$/
const SECTION = /^[A-Za-z0-9_.]{1,40}$/
const TAGS = ['bool', 'string', 'int']

/** Every problem with a catalogue, in plain words. An empty list means it is well formed. */
export function catalogueProblems(catalogue: unknown): string[] {
  const problems: string[] = []
  const c = catalogue as Partial<SettingsCatalogue> | null
  if (!c || c.format !== 1 || !Array.isArray(c.settings) || (c.psp !== undefined && !Array.isArray(c.psp))) {
    return ['The catalogue must have format 1 and a list of settings.']
  }
  const ids = new Set<string>()
  for (const entry of [...c.settings, ...(c.psp ?? [])] as Partial<SettingEntry>[]) {
    const where = `Setting "${String(entry?.id)}"`
    if (typeof entry?.id !== 'string' || !ID.test(entry.id)) problems.push(`${where}: the id must be lower-case letters, digits and _.`)
    else if (ids.has(entry.id)) problems.push(`${where}: the id is used twice.`)
    else ids.add(entry.id)
    if (typeof entry?.name !== 'string' || entry.name.trim() === '') problems.push(`${where}: needs a plain name.`)
    if (typeof entry?.help !== 'string' || entry.help.trim() === '' || /[\r\n]/.test(entry.help)) problems.push(`${where}: needs a one-line help text.`)
    if (typeof entry?.group !== 'string' || entry.group.trim() === '') problems.push(`${where}: needs a group.`)
    if (!(SETTING_FILES as readonly string[]).includes(entry?.file as string)) problems.push(`${where}: the file must be one of ${SETTING_FILES.join(', ')}.`)
    if (typeof entry?.key !== 'string' || !KEY.test(entry.key)) problems.push(`${where}: the key must be a plain word.`)
    if (entry?.style !== 'ra' && entry?.style !== 'es' && entry?.style !== 'ini') problems.push(`${where}: the style must be ra, es or ini.`)
    if (entry?.style === 'es' && !TAGS.includes(entry.tag as string)) problems.push(`${where}: an es setting needs a tag: bool, string or int.`)
    if (entry?.style !== 'es' && entry.tag !== undefined) problems.push(`${where}: only an es setting has a tag.`)
    if (entry?.style === 'ini' && (typeof entry.section !== 'string' || !SECTION.test(entry.section))) problems.push(`${where}: an ini setting needs a section name, such as Graphics.`)
    if (entry?.style !== 'ini' && entry?.section !== undefined) problems.push(`${where}: only an ini setting has a section.`)
    if (entry?.style === 'ini' && entry.file !== 'ppsspp') problems.push(`${where}: an ini setting must use the ppsspp file.`)
    if (!Array.isArray(entry?.values) || entry.values.length < 2) {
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

/** Every setting the handheld app can change, in the order the screen shows them. */
export const ALL_SETTINGS: SettingEntry[] = [...SETTINGS_CATALOGUE, ...PSP_SETTINGS]

/** The entry with this id, or undefined. Only ids in the catalogue are ever used. */
export function settingById(id: string): SettingEntry | undefined {
  return ALL_SETTINGS.find((entry) => entry.id === id)
}

/** True when this value is one of the choices of this setting. */
export function isChoice(entry: SettingEntry, value: unknown): value is string {
  return typeof value === 'string' && entry.values.some((choice) => choice.value === value)
}
