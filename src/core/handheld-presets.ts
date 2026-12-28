import presetJson from '../../data/handheld-presets.json'
import { EVERY_SETTING, isChoice, settingById, type SettingEntry } from './handheld-catalogue'

/*
 * Speed presets for the emulator settings on the Handheld tab. A preset is a list of choices from the catalogue, each
 * with a reason and a source. Pressing one only fills in the choices on the screen; nothing is saved until the person
 * presses Save to card. The data is in data/handheld-presets.json.
 */

export interface PresetSource {
  label: string
  url: string
}

export interface PresetValue {
  setting: string
  value: string
  reason: string
  source: PresetSource
}

export interface SpeedPreset {
  id: string
  name: string
  summary: string
  values: PresetValue[]
}

export interface PresetCatalogue {
  format: number
  note: string
  presets: SpeedPreset[]
}

/** One row of the side-by-side view: what the setting is now on the screen, and what the preset would set it to. */
export interface PresetRow {
  entry: SettingEntry
  value: PresetValue
  /** The choice on the screen now, or null for "Leave as it is". */
  before: string | null
  /** The choice the preset gives. */
  after: string
  changed: boolean
}

const ID = /^[a-z][a-z0-9_]{0,39}$/
const HTTPS = /^https:\/\/[a-z0-9.-]+\/[^\s"<>]+$/i

/** Every problem with a preset file, in plain words. An empty list means it is well formed and every choice is in the catalogue. */
export function presetProblems(catalogue: unknown): string[] {
  const problems: string[] = []
  const c = catalogue as Partial<PresetCatalogue> | null
  if (!c || c.format !== 1 || !Array.isArray(c.presets)) return ['The presets file must have format 1 and a list of presets.']
  const ids = new Set<string>()
  for (const preset of c.presets as Partial<SpeedPreset>[]) {
    const where = `Preset "${String(preset?.id)}"`
    if (typeof preset?.id !== 'string' || !ID.test(preset.id)) problems.push(`${where}: the id must be lower-case letters, digits and _.`)
    else if (ids.has(preset.id)) problems.push(`${where}: the id is used twice.`)
    else ids.add(preset.id)
    if (typeof preset?.name !== 'string' || preset.name.trim() === '') problems.push(`${where}: needs a name.`)
    if (typeof preset?.summary !== 'string' || preset.summary.trim() === '') problems.push(`${where}: needs a one-line summary.`)
    if (!Array.isArray(preset?.values) || preset.values.length === 0) {
      problems.push(`${where}: needs at least one value.`)
      continue
    }
    const settingsSeen = new Set<string>()
    for (const item of preset.values as Partial<PresetValue>[]) {
      const here = `${where}, setting "${String(item?.setting)}"`
      const entry = typeof item?.setting === 'string' ? settingById(item.setting) : undefined
      if (!entry) problems.push(`${here}: is not in the catalogue.`)
      else if (!isChoice(entry, item.value)) problems.push(`${here}: value "${String(item.value)}" is not one of its listed values.`)
      if (typeof item?.setting === 'string' && settingsSeen.has(item.setting)) problems.push(`${here}: is listed twice in one preset.`)
      if (typeof item?.setting === 'string') settingsSeen.add(item.setting)
      if (typeof item?.reason !== 'string' || item.reason.trim() === '' || /[\r\n]/.test(item.reason)) problems.push(`${here}: needs a one-line reason.`)
      if (typeof item?.source?.label !== 'string' || item.source.label.trim() === '') problems.push(`${here}: needs a source label.`)
      if (typeof item?.source?.url !== 'string' || !HTTPS.test(item.source.url)) problems.push(`${here}: needs a source link (https).`)
    }
  }
  return problems
}

const parsed = presetJson as PresetCatalogue
const problems = presetProblems(parsed)
if (problems.length > 0) throw new Error(`data/handheld-presets.json is not valid: ${problems.join(' ')}`)

/** The two presets, in the order the screen shows them. */
export const SPEED_PRESETS: SpeedPreset[] = parsed.presets

/**
 * The rows for one preset, against the choices on the screen. Every value in the preset gets a row; `changed` says
 * whether it differs from what is there now. Only the catalogue's own settings are used.
 */
export function presetRows(preset: SpeedPreset, current: Record<string, string>): PresetRow[] {
  return preset.values.map((value) => {
    const entry = EVERY_SETTING.find((candidate) => candidate.id === value.setting)!
    const before = current[entry.id] ?? null
    return { entry, value, before, after: value.value, changed: before !== value.value }
  })
}

/** The choices after a preset: the current ones with the ticked rows set. Choices not in the preset are kept. */
export function applyRows(current: Record<string, string>, rows: PresetRow[], ticked: ReadonlySet<string>): Record<string, string> {
  const next: Record<string, string> = { ...current }
  for (const row of rows) if (ticked.has(row.entry.id)) next[row.entry.id] = row.after
  return next
}
