import { useEffect, useId, useState } from 'react'
import { criteriaOf, LIMITS, type FieldKey, type FilterSpec, type OptionCount } from '../../../core/game-filter'
import type { GameFilters, Summary } from '../useGameFilters'
import { SavedFilters } from './SavedFilters'
import './filters.css'

/*
 * The "More filters" panel and the row of active filters (issue #168). Plain controls in the page, grouped:
 * About the game, On this card, Played. No pop-up. Every choice is a native control, so the keyboard works.
 */

const SIZE_STEPS: { label: string; bytes: number }[] = [
  { label: 'Any', bytes: 0 },
  { label: '1 MB', bytes: 1024 ** 2 },
  { label: '10 MB', bytes: 10 * 1024 ** 2 },
  { label: '100 MB', bytes: 100 * 1024 ** 2 },
  { label: '1 GB', bytes: 1024 ** 3 },
  { label: '4 GB', bytes: 4 * 1024 ** 3 }
]

const HAS_KEYS: { key: FieldKey; label: string }[] = [
  { key: 'description', label: 'Description' },
  { key: 'year', label: 'Year' },
  { key: 'genre', label: 'Genre' },
  { key: 'developer', label: 'Developer' },
  { key: 'publisher', label: 'Publisher' },
  { key: 'players', label: 'Players' },
  { key: 'rating', label: 'Rating' }
]
const CARD_KEYS: { key: FieldKey; label: string }[] = [
  { key: 'save', label: 'Save' },
  { key: 'picture', label: 'Picture' },
  { key: 'entry', label: 'Gamelist entry' }
]

type Tri = 'any' | 'has' | 'lacks'

function triOf(spec: FilterSpec, key: FieldKey): Tri {
  if (spec.has?.includes(key)) return 'has'
  if (spec.lacks?.includes(key)) return 'lacks'
  return 'any'
}

/** Sets or clears one "has or lacks" choice, keeping the rest. */
function withTri(spec: FilterSpec, key: FieldKey, value: Tri): FilterSpec {
  const has = (spec.has ?? []).filter((k) => k !== key)
  const lacks = (spec.lacks ?? []).filter((k) => k !== key)
  if (value === 'has') has.push(key)
  if (value === 'lacks') lacks.push(key)
  const next: FilterSpec = { ...spec }
  if (has.length) next.has = has
  else delete next.has
  if (lacks.length) next.lacks = lacks
  else delete next.lacks
  return next
}

function toggleIn(list: string[] | undefined, value: string): string[] | undefined {
  const current = list ?? []
  const next = current.includes(value) ? current.filter((v) => v !== value) : [...current, value]
  return next.length ? next : undefined
}

/** The year boxes: they keep what is typed, and only a whole year from 1950 to 2100 is passed on. */
function YearBox({ label, value, onValid }: { label: string; value: number | undefined; onValid: (year: number | undefined) => void }) {
  const [text, setText] = useState(value === undefined ? '' : String(value))
  const [problem, setProblem] = useState<string | null>(null)
  const id = useId()
  useEffect(() => {
    setText(value === undefined ? '' : String(value))
    setProblem(null)
  }, [value])
  const change = (raw: string) => {
    setText(raw)
    if (raw.trim() === '') {
      setProblem(null)
      onValid(undefined)
      return
    }
    const n = Number(raw)
    if (/^\d{4}$/.test(raw.trim()) && n >= LIMITS.minYear && n <= LIMITS.maxYear) {
      setProblem(null)
      onValid(n)
    } else {
      setProblem(`Type a year from ${LIMITS.minYear} to ${LIMITS.maxYear}.`)
    }
  }
  return (
    <div className="gf-field">
      <label htmlFor={id}>{label}</label>
      <input id={id} type="text" inputMode="numeric" value={text} aria-invalid={problem !== null} aria-describedby={problem ? `${id}-err` : undefined} onChange={(e) => change(e.target.value)} />
      {problem && (
        <span id={`${id}-err`} className="gf-problem">
          {problem}
        </span>
      )}
    </div>
  )
}

function CheckList({
  legend,
  options,
  total,
  selected,
  onChange,
  noun
}: {
  legend: string
  options: OptionCount[]
  total: number
  selected: string[] | undefined
  onChange: (next: string[] | undefined) => void
  noun: string
}) {
  const [find, setFind] = useState('')
  const shown = options.filter((o) => o.value.toLowerCase().includes(find.trim().toLowerCase())).slice(0, 200)
  const id = useId()
  const chosen = selected ?? []
  return (
    <fieldset className="gf-group gf-checks">
      <legend>{legend}</legend>
      {options.length > 12 && (
        <div className="gf-field">
          <label htmlFor={`${id}-find`}>Find a {noun}</label>
          <input id={`${id}-find`} type="search" value={find} onChange={(e) => setFind(e.target.value)} />
        </div>
      )}
      {options.length === 0 ? (
        <p className="muted small">None on this card.</p>
      ) : (
        <ul className="gf-list">
          {shown.map((o) => {
            const inputId = `${id}-${o.value.replace(/[^a-zA-Z0-9_-]/g, '_')}-${o.count}`
            return (
              <li key={o.value}>
                <input id={inputId} type="checkbox" checked={chosen.includes(o.value)} onChange={() => onChange(toggleIn(selected, o.value))} />
                <label htmlFor={inputId}>
                  {o.value} <span className="muted small figure">{o.count.toLocaleString()}</span>
                </label>
              </li>
            )
          })}
        </ul>
      )}
      {total > options.length && <p className="muted small">Showing {options.length} of {total.toLocaleString()}.</p>}
    </fieldset>
  )
}

function TriSelect({ label, value, onChange }: { label: string; value: Tri; onChange: (value: Tri) => void }) {
  const id = useId()
  return (
    <div className="gf-field">
      <label htmlFor={id}>{label}</label>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value as Tri)}>
        <option value="any">Doesn't matter</option>
        <option value="has">Has it</option>
        <option value="lacks">Lacks it</option>
      </select>
    </div>
  )
}

export function FilterPanel({
  driveId,
  filters,
  summary,
  names,
  onClose
}: {
  driveId: string
  filters: GameFilters
  summary: Summary | null
  names: Map<string, string>
  onClose: () => void
}) {
  const { spec, setSpec } = filters
  const textId = useId()
  const sizeFromId = useId()
  const sizeToId = useId()
  const played = spec.played
  const playedMode = played?.mode ?? 'any'
  const [days, setDays] = useState<string>(played && played.mode !== 'never' ? String(played.days) : '30')
  const sizeIndex = (bytes: number | undefined) => Math.max(0, SIZE_STEPS.findIndex((s) => s.bytes === bytes))
  const [sizeFrom, setSizeFrom] = useState(sizeIndex(spec.sizeMin))
  const [sizeTo, setSizeTo] = useState(SIZE_STEPS.findIndex((s) => s.bytes === spec.sizeMax) === -1 ? 0 : SIZE_STEPS.findIndex((s) => s.bytes === spec.sizeMax))

  useEffect(() => {
    setSizeFrom(sizeIndex(spec.sizeMin))
    setSizeTo(spec.sizeMax === undefined ? 0 : Math.max(0, SIZE_STEPS.findIndex((s) => s.bytes === spec.sizeMax)))
    // Only when the choices change from outside, such as Clear all.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spec.sizeMin, spec.sizeMax])

  const damaged = summary?.damaged ?? []
  const ready = summary !== null

  const setPlayed = (mode: string) => {
    const n = Math.max(1, Math.min(LIMITS.maxDays, Number(days) || 30))
    const next: FilterSpec = { ...spec }
    if (mode === 'any') delete next.played
    else if (mode === 'never') next.played = { mode: 'never' }
    else next.played = { mode: mode as 'recent' | 'older', days: n }
    setSpec(next)
  }

  const sizeChange = (from: number, to: number) => {
    const next: FilterSpec = { ...spec }
    const min = SIZE_STEPS[from]!.bytes
    const max = SIZE_STEPS[to]!.bytes
    if (min > 0) next.sizeMin = min
    else delete next.sizeMin
    if (to > 0) next.sizeMax = max
    else delete next.sizeMax
    if (next.sizeMin !== undefined && next.sizeMax !== undefined && next.sizeMin > next.sizeMax) return
    setSpec(next)
  }
  const sizeProblem = sizeFrom > 0 && sizeTo > 0 && SIZE_STEPS[sizeFrom]!.bytes > SIZE_STEPS[sizeTo]!.bytes

  return (
    <section className="gf-panel" aria-label="More filters">
      <div className="gf-head">
        <h2 className="gf-title">More filters</h2>
        <button type="button" className="link" onClick={onClose}>
          Close filters
        </button>
      </div>

      {!ready && <p className="muted">Reading the details of your games for these filters…</p>}

      {damaged.length > 0 && (
        <div className="gf-note callout">
          {damaged.map((d) => (
            <p key={d.folder}>
              The details for {d.name} couldn't be read, so its genre, year and other details are unknown. Its games still
              show by name, but the filters on those details don't find them.
            </p>
          ))}
        </div>
      )}

      <div className="gf-inside">
        <label>
          <input type="checkbox" checked={filters.inside} onChange={(e) => filters.setInside(e.target.checked)} />
          <span>Also look inside the game files (takes longer)</span>
        </label>
        {filters.inside && summary?.inner && (
          <p className="muted small" role="status">
            Looked inside {summary.inner.read.toLocaleString()} {summary.inner.read === 1 ? 'file' : 'files'}.{' '}
            {summary.inner.noTitle.toLocaleString()} have no title in the file. {summary.inner.unreadable.toLocaleString()}{' '}
            couldn't be read. {summary.inner.notLooked.toLocaleString()} weren't looked into:{' '}
            {whyText(summary!.inner!.reasons, 'folder')} in folders without headers,{' '}
            {whyText(summary!.inner!.reasons, 'two-games')} zips with two or more games,{' '}
            {whyText(summary!.inner!.reasons, 'password')} password-protected, {whyText(summary!.inner!.reasons, 'no-game')} zips
            with no game, {whyText(summary!.inner!.reasons, 'seven-zip')} 7z files (7z is not opened).
          </p>
        )}
      </div>

      <div className="gf-groups">
        <div className="gf-group-block">
          <h3 className="gf-group-title">About the game</h3>
          <fieldset className="gf-group">
            <legend className="sr-only">Words</legend>
            <div className="gf-field">
              <label htmlFor={textId}>Words</label>
              <input
                id={textId}
                type="search"
                value={spec.text ?? ''}
                maxLength={LIMITS.textChars}
                onChange={(e) => {
                  const text = e.target.value
                  const next: FilterSpec = { ...spec }
                  if (text.trim() === '') {
                    delete next.text
                    delete next.textDetails
                  } else next.text = text
                  setSpec(next)
                }}
              />
            </div>
            <fieldset className="gf-radios">
              <legend>Where to look</legend>
              <label>
                <input type="radio" name={`${textId}-where`} checked={spec.textDetails !== true} onChange={() => setSpec({ ...spec, textDetails: false })} />
                <span>Names only</span>
              </label>
              <label>
                <input type="radio" name={`${textId}-where`} checked={spec.textDetails === true} onChange={() => setSpec({ ...spec, textDetails: true })} />
                <span>Names and details</span>
              </label>
            </fieldset>
          </fieldset>

          {ready && (
            <>
              <CheckList
                legend="Genre"
                noun="genre"
                options={summary!.genres.options}
                total={summary!.genres.total}
                selected={spec.genres}
                onChange={(next) => setSpec({ ...spec, genres: next })}
              />
              <CheckList
                legend="Developer"
                noun="developer"
                options={summary!.developers.options}
                total={summary!.developers.total}
                selected={spec.developers}
                onChange={(next) => setSpec({ ...spec, developers: next })}
              />
              <CheckList
                legend="Publisher"
                noun="publisher"
                options={summary!.publishers.options}
                total={summary!.publishers.total}
                selected={spec.publishers}
                onChange={(next) => setSpec({ ...spec, publishers: next })}
              />
            </>
          )}

          <fieldset className="gf-group">
            <legend>Year</legend>
            <div className="gf-row">
              <YearBox label="From" value={spec.yearFrom} onValid={(y) => setSpec(withYear(spec, 'yearFrom', y))} />
              <YearBox label="To" value={spec.yearTo} onValid={(y) => setSpec(withYear(spec, 'yearTo', y))} />
            </div>
          </fieldset>

          <fieldset className="gf-group">
            <legend>Players</legend>
            <div className="gf-field">
              <label htmlFor={`${textId}-players`}>At least</label>
              <select
                id={`${textId}-players`}
                value={spec.playersAtLeast ?? 0}
                onChange={(e) => {
                  const n = Number(e.target.value)
                  const next: FilterSpec = { ...spec }
                  if (n > 0) next.playersAtLeast = n
                  else delete next.playersAtLeast
                  setSpec(next)
                }}
              >
                <option value={0}>Any number</option>
                {[1, 2, 3, 4, 6, 8].map((n) => (
                  <option key={n} value={n}>
                    {n} or more
                  </option>
                ))}
              </select>
            </div>
          </fieldset>

          <fieldset className="gf-group">
            <legend>Rating</legend>
            <div className="gf-field">
              <label htmlFor={`${textId}-rating`}>At least</label>
              <select
                id={`${textId}-rating`}
                value={spec.ratingAtLeast ?? 0}
                onChange={(e) => {
                  const n = Number(e.target.value)
                  const next: FilterSpec = { ...spec }
                  if (n > 0) next.ratingAtLeast = n
                  else delete next.ratingAtLeast
                  setSpec(next)
                }}
              >
                <option value={0}>Any rating</option>
                {[1, 2, 3, 4, 5].map((n) => (
                  <option key={n} value={n}>
                    {n} {n === 1 ? 'star' : 'stars'} or more
                  </option>
                ))}
              </select>
            </div>
          </fieldset>

          {ready && (
            <fieldset className="gf-group">
              <legend>Missing details</legend>
              {HAS_KEYS.map((f) => (
                <TriSelect key={f.key} label={f.label} value={triOf(spec, f.key)} onChange={(v) => setSpec(withTri(spec, f.key, v))} />
              ))}
            </fieldset>
          )}
        </div>

        <div className="gf-group-block">
          <h3 className="gf-group-title">On this card</h3>
          {ready && (
            <>
              {summary!.tagsKnown ? (
                <CheckListTags
                  options={summary!.tags}
                  selected={spec.tags}
                  onChange={(next) => setSpec({ ...spec, tags: next })}
                />
              ) : (
                <p className="muted small">Your own tags couldn't be read, so tag filters can't match. Check the tags on the Tags tab.</p>
              )}
              <fieldset className="gf-group">
                <legend>Region</legend>
                <ul className="gf-list">
                  {summary!.regions.map((r) => {
                    const rid = `${textId}-region-${r.value.replace(/[^a-zA-Z0-9_-]/g, '_')}`
                    return (
                      <li key={r.value}>
                        <input id={rid} type="checkbox" checked={(spec.regions ?? []).includes(r.value)} onChange={() => setSpec({ ...spec, regions: toggleIn(spec.regions, r.value) })} />
                        <label htmlFor={rid}>
                          {r.value} <span className="muted small figure">{r.count.toLocaleString()}</span>
                        </label>
                      </li>
                    )
                  })}
                </ul>
                {summary!.regions.length === 0 && <p className="muted small">No region names in the file names.</p>}
              </fieldset>
              <fieldset className="gf-group">
                <legend>File type</legend>
                <ul className="gf-list">
                  {summary!.fileTypes.map((r) => {
                    const fid = `${textId}-ext-${r.value.replace(/[^a-zA-Z0-9_-]/g, '_')}`
                    return (
                      <li key={r.value}>
                        <input id={fid} type="checkbox" checked={(spec.fileTypes ?? []).includes(r.value)} onChange={() => setSpec({ ...spec, fileTypes: toggleIn(spec.fileTypes, r.value) })} />
                        <label htmlFor={fid}>
                          .{r.value} <span className="muted small figure">{r.count.toLocaleString()}</span>
                        </label>
                      </li>
                    )
                  })}
                </ul>
              </fieldset>
            </>
          )}
          <fieldset className="gf-group">
            <legend>Size</legend>
            <div className="gf-row">
              <div className="gf-field">
                <label htmlFor={sizeFromId}>Smallest</label>
                <select id={sizeFromId} value={sizeFrom} aria-invalid={sizeProblem} onChange={(e) => { const v = Number(e.target.value); setSizeFrom(v); sizeChange(v, sizeTo) }}>
                  {SIZE_STEPS.map((s, i) => (
                    <option key={s.label} value={i}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="gf-field">
                <label htmlFor={sizeToId}>Largest</label>
                <select id={sizeToId} value={sizeTo} aria-invalid={sizeProblem} onChange={(e) => { const v = Number(e.target.value); setSizeTo(v); sizeChange(sizeFrom, v) }}>
                  {SIZE_STEPS.map((s, i) => (
                    <option key={s.label} value={i}>
                      {i === 0 ? 'Any' : s.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            {sizeProblem && <p className="gf-problem">The smallest is larger than the largest. Choose again.</p>}
          </fieldset>
          <fieldset className="gf-group">
            <legend>Saves and pictures</legend>
            {CARD_KEYS.map((f) => (
              <TriSelect key={f.key} label={f.label} value={triOf(spec, f.key)} onChange={(v) => setSpec(withTri(spec, f.key, v))} />
            ))}
          </fieldset>
          <fieldset className="gf-group">
            <legend>Favourite and hidden</legend>
            <div className="gf-field">
              <label htmlFor={`${textId}-fav`}>Favourite</label>
              <select id={`${textId}-fav`} value={spec.favourite === undefined ? 'any' : String(spec.favourite)} onChange={(e) => setSpec(withFlag(spec, 'favourite', e.target.value))}>
                <option value="any">Doesn't matter</option>
                <option value="true">Yes</option>
                <option value="false">No</option>
              </select>
            </div>
            <div className="gf-field">
              <label htmlFor={`${textId}-hid`}>Hidden</label>
              <select id={`${textId}-hid`} value={spec.hidden === undefined ? 'any' : String(spec.hidden)} onChange={(e) => setSpec(withFlag(spec, 'hidden', e.target.value))}>
                <option value="any">Doesn't matter</option>
                <option value="true">Yes</option>
                <option value="false">No</option>
              </select>
            </div>
          </fieldset>
        </div>

        <div className="gf-group-block">
          <h3 className="gf-group-title">Played</h3>
          <fieldset className="gf-group">
            <legend>Last played</legend>
            <div className="gf-row">
              <div className="gf-field">
                <label htmlFor={`${textId}-played`}>Show games</label>
                <select id={`${textId}-played`} value={playedMode} onChange={(e) => setPlayed(e.target.value)}>
                  <option value="any">Any time</option>
                  <option value="never">Never played</option>
                  <option value="recent">Played in the last N days</option>
                  <option value="older">Not played for more than N days</option>
                </select>
              </div>
              <div className="gf-field">
                <label htmlFor={`${textId}-days`}>Days</label>
                <input
                  id={`${textId}-days`}
                  type="text"
                  inputMode="numeric"
                  value={days}
                  disabled={playedMode === 'any' || playedMode === 'never'}
                  onChange={(e) => {
                    setDays(e.target.value)
                    const n = Number(e.target.value)
                    if (Number.isInteger(n) && n >= 1 && n <= LIMITS.maxDays && (playedMode === 'recent' || playedMode === 'older')) {
                      setSpec({ ...spec, played: { mode: playedMode, days: n } })
                    }
                  }}
                />
              </div>
            </div>
          </fieldset>
          <fieldset className="gf-group">
            <legend>Play count</legend>
            <div className="gf-field">
              <label htmlFor={`${textId}-count`}>Played at least</label>
              <select
                id={`${textId}-count`}
                value={spec.playCountAtLeast ?? 0}
                onChange={(e) => {
                  const n = Number(e.target.value)
                  const next: FilterSpec = { ...spec }
                  if (n > 0) next.playCountAtLeast = n
                  else delete next.playCountAtLeast
                  setSpec(next)
                }}
              >
                <option value={0}>Any number of times</option>
                {[1, 2, 5, 10].map((n) => (
                  <option key={n} value={n}>
                    {n} {n === 1 ? 'time' : 'times'}
                  </option>
                ))}
              </select>
            </div>
          </fieldset>
        </div>
      </div>

      <SavedFilters driveId={driveId} spec={spec} onChoose={(next) => setSpec(next)} />
    </section>
  )
}

function CheckListTags({
  options,
  selected,
  onChange
}: {
  options: { id: string; name: string; count: number }[]
  selected: string[] | undefined
  onChange: (next: string[] | undefined) => void
}) {
  const id = useId()
  const chosen = selected ?? []
  return (
    <fieldset className="gf-group">
      <legend>Own tags</legend>
      {options.length === 0 ? (
        <p className="muted small">No tags yet. Make some on the Tags tab.</p>
      ) : (
        <ul className="gf-list">
          {options.map((t) => {
            const tid = `${id}-${t.id}`
            return (
              <li key={t.id}>
                <input id={tid} type="checkbox" checked={chosen.includes(t.id)} onChange={() => onChange(toggleIn(selected, t.id))} />
                <label htmlFor={tid}>
                  {t.name} <span className="muted small figure">{t.count.toLocaleString()}</span>
                </label>
              </li>
            )
          })}
        </ul>
      )}
    </fieldset>
  )
}

/** A count of why a file wasn't looked into, shown as text. */
function whyText(reasons: Record<string, number>, key: string): string {
  return (reasons[key] ?? 0).toLocaleString()
}

function withYear(spec: FilterSpec, key: 'yearFrom' | 'yearTo', year: number | undefined): FilterSpec {
  const next: FilterSpec = { ...spec }
  if (year === undefined) delete next[key]
  else next[key] = year
  return next
}

function withFlag(spec: FilterSpec, key: 'favourite' | 'hidden', raw: string): FilterSpec {
  const next: FilterSpec = { ...spec }
  if (raw === 'any') delete next[key]
  else next[key] = raw === 'true'
  return next
}

/** The active choices as short words that can each be removed. */
export function ActiveChips({
  spec,
  names,
  onRemove
}: {
  spec: FilterSpec
  names: Map<string, string>
  onRemove: (key: string) => void
}) {
  const items = criteriaOf(spec, { console: (f) => names.get(f) ?? f })
  if (items.length === 0) return null
  return (
    <ul className="gf-chips" aria-label="Active filters">
      {items.map((c) => (
        <li key={c.key}>
          <button type="button" className="gf-chip" aria-label={`Remove ${c.label}`} onClick={() => onRemove(c.key)}>
            <span>{c.label}</span>
            <span aria-hidden="true"> ×</span>
          </button>
        </li>
      ))}
    </ul>
  )
}
