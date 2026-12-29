import { useEffect, useId, useState } from 'react'
import { SPEED_PRESETS, presetRows, type PresetRow, type SpeedPreset } from '../../../core/handheld-presets'
import type { HandheldState } from './useHandheld'

/*
 * Speed presets: pressing one shows the current and the new choice side by side, with a tick for each. Fill in the
 * choices only changes what is on the screen. Nothing is saved until the person presses Save to card. Put back what
 * I had returns the choices from before the fill-in, until they save.
 */

/** The choices as they were before a fill-in, keyed by setting id. null means "Leave as it is". */
type Before = Record<string, string | null>

function labelOf(row: PresetRow, value: string | null): string {
  if (value === null) return 'Leave as it is'
  return row.entry.values.find((choice) => choice.value === value)?.label ?? value
}

function PresetPreview({
  preset,
  rows,
  ticked,
  onTick,
  onFill,
  onCancel
}: {
  preset: SpeedPreset
  rows: PresetRow[]
  ticked: Set<string>
  onTick: (id: string) => void
  onFill: () => void
  onCancel: () => void
}) {
  return (
    <div className="preset-preview">
      <h3 className="sub">Preview: {preset.name}</h3>
      <p className="muted small">
        Each choice is shown now and in the preset. Untick any you want to keep. Nothing is saved until you press Save to card.
      </p>
      <ul className="rows preset-rows">
        {rows.map((row) => (
          <li key={row.entry.id}>
            <label className="check-line">
              <input type="checkbox" checked={ticked.has(row.entry.id)} onChange={() => onTick(row.entry.id)} />
              <span>
                <span className="row-name">
                  {row.entry.group.split(' (')[0]}: {row.entry.name}
                </span>
                <span className="preset-pair">
                  <span className="muted small">Now: {labelOf(row, row.before)}</span>
                  <span className="small"> New: {labelOf(row, row.after)}</span>
                </span>
              </span>
            </label>
            <p className="muted small preset-reason">{row.value.reason}</p>
          </li>
        ))}
      </ul>
      <div className="inline-actions">
        <button type="button" className="primary" disabled={ticked.size === 0} onClick={onFill}>
          Fill in these choices
        </button>
        <button type="button" className="outline" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  )
}

export function SpeedPresets({ view }: { view: HandheldState }) {
  const headingId = useId()
  const [previewId, setPreviewId] = useState<string | null>(null)
  const [ticked, setTicked] = useState<Set<string>>(new Set())
  const [before, setBefore] = useState<Before | null>(null)
  const current = view.choices ?? {}

  // Once the choices are saved (or the draft is back to the card), there is nothing left to put back.
  useEffect(() => {
    if (!view.dirty) setBefore(null)
  }, [view.dirty])

  const preset = SPEED_PRESETS.find((candidate) => candidate.id === previewId) ?? null
  const rows = preset ? presetRows(preset, current) : []

  function openPreview(next: SpeedPreset) {
    setPreviewId(next.id)
    setTicked(new Set(next.values.map((value) => value.setting)))
  }

  function toggle(id: string) {
    setTicked((previous) => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function fill() {
    if (!preset) return
    // Keep the first "before" for each setting, so Put back returns to what was there before any preset.
    const snapshot: Before = { ...(before ?? {}) }
    for (const row of rows) {
      if (!ticked.has(row.entry.id)) continue
      if (!(row.entry.id in snapshot)) snapshot[row.entry.id] = row.before
      view.updateChoice(row.entry.id, row.after)
    }
    setBefore(snapshot)
    setPreviewId(null)
  }

  function putBack() {
    if (!before) return
    for (const [id, value] of Object.entries(before)) view.updateChoice(id, value)
    setBefore(null)
  }

  return (
    <section className="section" aria-labelledby={headingId}>
      <h2 id={headingId}>Speed presets</h2>
      <p className="muted">
        A preset sets several emulator choices for slow games. It only fills them in here. Save to card keeps them. Frame rates are not measured on a handheld
        yet, so the presets make no promise about speed.
      </p>
      <p className="small">
        None is suggested for you. The app has no measurement that shows one preset suits this card or handheld, so you pick one if you want it.
      </p>
      <div className="preset-choices">
        {SPEED_PRESETS.map((item) => (
          <div key={item.id} className="preset-option">
            <p>
              <span className="row-name">{item.name}</span>
            </p>
            <p className="muted small">{item.summary}</p>
            <div className="inline-actions">
              <button type="button" className="outline" aria-pressed={previewId === item.id} onClick={() => openPreview(item)}>
                Show {item.name.toLowerCase()}
              </button>
            </div>
          </div>
        ))}
      </div>

      {preset && (
        <PresetPreview
          preset={preset}
          rows={rows}
          ticked={ticked}
          onTick={toggle}
          onFill={fill}
          onCancel={() => setPreviewId(null)}
        />
      )}

      {before && view.dirty && (
        <div className="inline-actions">
          <p className="muted small">The choices are filled in but not saved.</p>
          <button type="button" className="link" onClick={putBack}>
            Put back what I had
          </button>
        </div>
      )}
    </section>
  )
}
