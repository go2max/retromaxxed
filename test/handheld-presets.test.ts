import { describe, expect, it } from 'vitest'
import { EVERY_SETTING, settingById } from '../src/core/handheld-catalogue'
import { applyRows, presetProblems, presetRows, SPEED_PRESETS, type SpeedPreset } from '../src/core/handheld-presets'
import presetJson from '../data/handheld-presets.json'

// The speed presets on the Handheld tab. Each one names catalogue settings and values only; a preset that names
// anything else must fail here.

function copy(): typeof presetJson {
  return JSON.parse(JSON.stringify(presetJson)) as typeof presetJson
}

describe('speed presets file', () => {
  it('is well formed, and every setting and value is in the catalogue', () => {
    expect(presetProblems(presetJson)).toEqual([])
  })

  it('has the two presets, in order', () => {
    expect(SPEED_PRESETS.map((p) => p.id)).toEqual(['smoother', 'fastest'])
  })

  it('gives every value a reason and an https source link with a label', () => {
    for (const preset of SPEED_PRESETS) {
      for (const value of preset.values) {
        expect(value.reason.trim()).not.toBe('')
        expect(value.source.label.trim()).not.toBe('')
        expect(value.source.url).toMatch(/^https:\/\/github\.com\//)
      }
    }
  })

  it('names a setting in the catalogue for every value (a setting that is not there fails)', () => {
    const bad = copy()
    bad.presets[0]!.values[0]!.setting = 'not_a_setting'
    expect(presetProblems(bad).join(' ')).toMatch(/not_a_setting.*not in the catalogue/)
  })

  it('fails when a value is not one of the listed values of its setting', () => {
    const bad = copy()
    bad.presets[1]!.values[0]!.value = '9'
    expect(presetProblems(bad).join(' ')).toMatch(/value "9" is not one of its listed values/)
  })

  it('fails when a source link is missing or not https', () => {
    const bad = copy()
    bad.presets[0]!.values[0]!.source.url = 'http://example.org/x'
    expect(presetProblems(bad).join(' ')).toMatch(/needs a source link/)
  })

  it('fails when the same setting is listed twice in one preset', () => {
    const bad = copy()
    bad.presets[0]!.values.push({ ...bad.presets[0]!.values[0]! })
    expect(presetProblems(bad).join(' ')).toMatch(/listed twice/)
  })

  it('fails on a damaged file, with a plain message', () => {
    expect(presetProblems(null)).toEqual(['The presets file must have format 1 and a list of presets.'])
    expect(presetProblems({ format: 2, presets: [] })).toHaveLength(1)
  })
})

describe('preset rows and fill-in', () => {
  const fastest = SPEED_PRESETS.find((p) => p.id === 'fastest') as SpeedPreset

  it('shows the current and the new choice, and marks the ones that differ', () => {
    const rows = presetRows(fastest, { psp_frame_skip: '2' })
    const frame = rows.find((r) => r.entry.id === 'psp_frame_skip')!
    expect(frame.before).toBe('2')
    expect(frame.changed).toBe(false)
    const shadows = rows.find((r) => r.entry.id === 'dc_shadows')!
    expect(shadows.before).toBeNull()
    expect(shadows.after).toBe('no')
    expect(shadows.changed).toBe(true)
  })

  it('fills in only the ticked rows and keeps every other choice', () => {
    const rows = presetRows(fastest, { dc_shadows: 'yes', n64_glide_skip: '2', rewind: 'true' })
    const ticked = new Set(rows.map((r) => r.entry.id).filter((id) => id !== 'dc_shadows'))
    const next = applyRows({ dc_shadows: 'yes', n64_glide_skip: '2', rewind: 'true' }, rows, ticked)
    expect(next.dc_shadows).toBe('yes')
    expect(next.n64_glide_skip).toBe('1')
    expect(next.rewind).toBe('true')
  })

  it('put back gives identical choices: undo of a fill-in is exact', () => {
    const before: Record<string, string> = { psp_skip_buffer: 'false', dc_resolution: '480', rewind: 'true' }
    const smoother = SPEED_PRESETS[0]!
    const rows = presetRows(smoother, before)
    const filled = applyRows(before, rows, new Set(rows.map((r) => r.entry.id)))
    expect(filled).not.toEqual(before)
    // Put back: every touched setting returns to what it was (null removes the choice, as the screen does).
    const restored: Record<string, string> = { ...filled }
    for (const row of rows) {
      const was = before[row.entry.id]
      if (was === undefined) delete restored[row.entry.id]
      else restored[row.entry.id] = was
    }
    expect(restored).toEqual(before)
  })

  it('uses only catalogue settings: every preset row maps to a setting', () => {
    for (const preset of SPEED_PRESETS) {
      for (const row of presetRows(preset, {})) {
        expect(EVERY_SETTING).toContain(row.entry)
        expect(settingById(row.entry.id)).toBe(row.entry)
      }
    }
  })
})
