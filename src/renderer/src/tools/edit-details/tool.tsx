import { useEffect, useMemo, useState } from 'react'
import type { ToolScreen, ToolScreenProps } from '../index'
import './tool.css'

/* The screen only shows and collects choices. The main process checks every value again and does the change. */

const SHOW_STEP = 300

interface ConsoleChoice {
  folder: string
  name: string
  games: number
  damaged: boolean
}

interface GameRow {
  id: string
  title: string
  genre: string
  players: string
  year: string
  rating: string
  favourite: string
  hidden: string
}

interface Listing {
  version: string
  damaged: boolean
  games: GameRow[]
}

interface Pair {
  before: string
  after: string
}

interface PreviewRow {
  id: string
  title: Pair
  genre: Pair
  players: Pair
  year: Pair
  rating: Pair
  favourite: Pair
  hidden: Pair
  changed: boolean
}

interface Preview {
  version: string
  rows: PreviewRow[]
  games: number
  fields: number
  notes: string[]
}

/** What to do with a text detail: leave it, set it to the typed text, or clear it. */
type TextChoice = 'leave' | 'set' | 'clear'
interface TextPick {
  choice: TextChoice
  value: string
}
/** What to do with a yes or no detail. Clear means no. */
type FlagChoice = 'leave' | 'set' | 'clear'

interface Fields {
  genre: TextPick
  players: TextPick
  year: TextPick
  rating: TextPick
  favourite: FlagChoice
  hidden: FlagChoice
  tidy: boolean
}

type Sort = 'asc' | 'desc'

const LEAVE: TextPick = { choice: 'leave', value: '' }
const NO_FIELDS: Fields = {
  genre: LEAVE,
  players: LEAVE,
  year: LEAVE,
  rating: LEAVE,
  favourite: 'leave',
  hidden: 'leave',
  tidy: false
}

/** A short, plain sentence for a result that is not ok. */
function failureText(reason: string | undefined): string {
  if (reason === 'busy') return 'Something else is using the card. Wait for it to finish, then try again.'
  if (reason === 'card-gone') return 'The card was taken out. Put it back in and try again.'
  if (reason === 'cancelled') return 'Stopped.'
  return "That didn't work. Try again, and check the card is still in."
}

/** A problem with a typed value, or null. Only checked when the choice is "set". */
function validateFields(fields: Fields): string | null {
  const genre = fields.genre
  if (genre.choice === 'set' && genre.value.trim() === '') return 'Type a genre, or choose clear.'
  if (genre.choice === 'set' && genre.value.trim().length > 100) return 'Genre can be at most 100 characters.'
  const players = fields.players
  if (players.choice === 'set' && !/^\d{1,2}$/.test(players.value.trim())) return 'Players must be a whole number from 1 to 99.'
  if (players.choice === 'set' && Number(players.value) < 1) return 'Players must be a whole number from 1 to 99.'
  const year = fields.year
  if (year.choice === 'set' && !/^\d{4}$/.test(year.value.trim())) return 'Year must be four digits, such as 1995.'
  const rating = fields.rating
  if (rating.choice === 'set' && !isStars(rating.value)) {
    return 'Rating must be from 0 to 5 stars, such as 3.5. Values outside that are not saved.'
  }
  return null
}

/** Stars from 0 to 5 with at most two decimals, such as 4 or 3.25. */
function isStars(text: string): boolean {
  const t = text.trim()
  return /^\d{1,2}(\.\d{1,2})?$/.test(t) && Number(t) <= 5
}

function hasFields(fields: Fields): boolean {
  return (
    fields.genre.choice !== 'leave' ||
    fields.players.choice !== 'leave' ||
    fields.year.choice !== 'leave' ||
    fields.rating.choice !== 'leave' ||
    fields.favourite !== 'leave' ||
    fields.hidden !== 'leave' ||
    fields.tidy
  )
}

/** The request part for one text detail. Leave sends nothing, so the game keeps its value. */
function textPart(pick: TextPick): { mode: 'set'; value: string } | { mode: 'clear' } | undefined {
  if (pick.choice === 'set') return { mode: 'set', value: pick.value.trim() }
  if (pick.choice === 'clear') return { mode: 'clear' }
  return undefined
}

function flagPart(choice: FlagChoice): 'set' | 'clear' | undefined {
  return choice === 'leave' ? undefined : choice
}

function show(value: string): string {
  return value === '' ? 'none' : value
}

export function EditDetails({ driveId, run, progress }: ToolScreenProps) {
  const [consoles, setConsoles] = useState<ConsoleChoice[] | null>(null)
  const [consoleNote, setConsoleNote] = useState<string | null>(null)
  const [folder, setFolder] = useState('')
  const [listing, setListing] = useState<Listing | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<Sort>('asc')
  const [shown, setShown] = useState(SHOW_STEP)
  const [fields, setFields] = useState<Fields>(NO_FIELDS)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [previewShown, setPreviewShown] = useState(SHOW_STEP)
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let alive = true
    void run('consoles').then((result) => {
      if (!alive) return
      if (!result.ok) return setConsoleNote(failureText(result.reason))
      const value = result.value as { consoles: ConsoleChoice[]; note: string | null }
      setConsoles(value.consoles)
      setConsoleNote(value.note)
    })
    return () => {
      alive = false
    }
    // Loaded once per open tool. The card is read again when a console is chosen.
  }, [driveId])

  async function loadGames(next: string) {
    setFolder(next)
    setSelected(new Set())
    setPreview(null)
    setListing(null)
    setShown(SHOW_STEP)
    setQuery('')
    setMessage(null)
    if (!next) return
    setBusy(true)
    const result = await run('games', { folder: next })
    setBusy(false)
    if (!result.ok) return setMessage(failureText(result.reason))
    const value = result.value as Listing | { refused: string }
    if ('refused' in value) return setMessage(value.refused)
    setListing(value)
  }

  const visible = useMemo(() => {
    if (!listing) return []
    const needle = query.trim().toLowerCase()
    const rows = needle ? listing.games.filter((g) => g.title.toLowerCase().includes(needle)) : listing.games.slice()
    rows.sort((a, b) => (sort === 'asc' ? 1 : -1) * a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: 'base' }))
    return rows
  }, [listing, query, sort])

  function toggle(id: string) {
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
    setPreview(null)
  }

  function selectShown() {
    setSelected((current) => {
      const next = new Set(current)
      for (const row of visible) next.add(row.id)
      return next
    })
    setPreview(null)
  }

  function changeFields(next: Fields) {
    setFields(next)
    setPreview(null)
    setMessage(null)
  }

  const fieldProblem = validateFields(fields)
  const canPreview = selected.size > 0 && hasFields(fields) && fieldProblem === null && !busy
  const unsaved = hasFields(fields) || preview !== null

  /** Asks before the choices on screen are dropped. */
  function switchConsole(next: string) {
    if (next === folder) return
    if (unsaved && !window.confirm('Leave without applying? Your choices and preview will be dropped.')) return
    void loadGames(next)
  }

  function requestBody(version: string) {
    const changes: Record<string, unknown> = { tidy: fields.tidy }
    const genre = textPart(fields.genre)
    const players = textPart(fields.players)
    const year = textPart(fields.year)
    const rating = textPart(fields.rating)
    if (genre) changes.genre = genre
    if (players) changes.players = players
    if (year) changes.year = year
    if (rating) changes.rating = rating
    const favourite = flagPart(fields.favourite)
    const hidden = flagPart(fields.hidden)
    if (favourite) changes.favourite = favourite
    if (hidden) changes.hidden = hidden
    return { folder, ids: [...selected], changes, version }
  }

  async function makePreview() {
    if (!listing) return
    setBusy(true)
    setMessage(null)
    const result = await run('preview', requestBody(listing.version))
    setBusy(false)
    if (!result.ok) return setMessage(failureText(result.reason))
    const value = result.value as Preview | { refused: string } | { status: string; reason?: string }
    if ('refused' in value && value.refused) return setMessage(value.refused)
    if ('status' in value) return setMessage(statusText(value))
    setPreview(value as Preview)
    setPreviewShown(SHOW_STEP)
  }

  async function apply() {
    if (!listing || !preview) return
    setBusy(true)
    setMessage(null)
    const result = await run('apply', requestBody(preview.version))
    setBusy(false)
    if (!result.ok) return setMessage(failureText(result.reason))
    const value = result.value as { status: string; games?: number; fields?: number; reason?: string }
    if (value.status === 'done') {
      setMessage(`Done. ${value.games} ${value.games === 1 ? 'game' : 'games'} changed. You can undo this in History.`)
      setFields(NO_FIELDS)
      setPreview(null)
      await loadGames(folder)
      return
    }
    if (value.status === 'partly') return setMessage(value.reason ?? 'The change stopped part way. Use History to undo it.')
    setPreview(null)
    setMessage(statusText(value))
    if (value.status === 'changed' || value.status === 'damaged') await loadGames(folder)
  }

  if (consoles === null && !consoleNote) return <p className="muted">Looking at the card…</p>
  if (consoleNote) return <p className="muted">{consoleNote}</p>
  if (consoles && consoles.length === 0) return <p className="muted">No console on this card has a game list yet.</p>

  const changedRows = preview ? preview.rows.filter((r) => r.changed) : []
  const unchangedCount = preview ? preview.rows.length - changedRows.length : 0
  const cols = {
    title: fields.tidy,
    genre: fields.genre.choice !== 'leave',
    players: fields.players.choice !== 'leave',
    year: fields.year.choice !== 'leave',
    rating: fields.rating.choice !== 'leave',
    favourite: fields.favourite !== 'leave',
    hidden: fields.hidden !== 'leave'
  }

  return (
    <div className="details">
      <p className="muted small">
        Use this on a card in this computer. A handheld that is running writes its own game lists, so take the card out
        first. Changes are shown before they are made, and every one can be undone in History.
      </p>

      <div className="details-field">
        <label htmlFor="details-console">Console</label>
        <select id="details-console" value={folder} onChange={(e) => switchConsole(e.target.value)} disabled={busy}>
          <option value="">Choose a console</option>
          {consoles!.map((c) => (
            <option key={c.folder} value={c.folder}>
              {c.damaged ? `${c.name} (list damaged)` : `${c.name} (${c.games.toLocaleString()})`}
            </option>
          ))}
        </select>
      </div>

      {listing && listing.damaged && (
        <p role="alert" className="details-problem">
          This game list is damaged. Its games are left alone. Fix or replace the list on the card first.
        </p>
      )}

      {listing && !listing.damaged && (
        <>
          <div className="details-bar">
            <div className="details-field">
              <label htmlFor="details-search">Search titles</label>
              <input id="details-search" type="search" value={query} onChange={(e) => setQuery(e.target.value)} />
            </div>
            <button type="button" className="outline" onClick={selectShown} disabled={visible.length === 0}>
              Select shown
            </button>
            <button type="button" className="link" onClick={() => setSelected(new Set())} disabled={selected.size === 0}>
              Clear selection
            </button>
            <span className="muted small" aria-live="polite">
              {selected.size.toLocaleString()} selected of {listing.games.length.toLocaleString()}
            </span>
          </div>

          <div className="details-table-wrap">
            <table className="details-table">
              <thead>
                <tr>
                  <th scope="col" className="details-check">
                    <span className="sr-only">Selected</span>
                  </th>
                  <th scope="col" aria-sort={sort === 'asc' ? 'ascending' : 'descending'}>
                    <button type="button" className="link" onClick={() => setSort(sort === 'asc' ? 'desc' : 'asc')}>
                      Title {sort === 'asc' ? '↑' : '↓'}
                    </button>
                  </th>
                  <th scope="col">Genre</th>
                  <th scope="col">Players</th>
                  <th scope="col">Year</th>
                  <th scope="col">Stars</th>
                  <th scope="col">Favourite</th>
                  <th scope="col">Hidden</th>
                </tr>
              </thead>
              <tbody>
                {visible.slice(0, shown).map((row) => (
                  <tr key={row.id}>
                    <td className="details-check">
                      <input
                        type="checkbox"
                        checked={selected.has(row.id)}
                        onChange={() => toggle(row.id)}
                        aria-label={`Select ${row.title}`}
                      />
                    </td>
                    <td>{row.title}</td>
                    <td>{row.genre || <span className="muted">none</span>}</td>
                    <td>{row.players || <span className="muted">none</span>}</td>
                    <td>{row.year || <span className="muted">none</span>}</td>
                    <td>{row.rating || <span className="muted">none</span>}</td>
                    <td>{row.favourite === 'yes' ? 'Yes' : 'No'}</td>
                    <td>{row.hidden === 'yes' ? 'Yes' : 'No'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {visible.length === 0 && <p className="muted">No games match.</p>}
          {visible.length > shown && (
            <p className="show-more">
              <button type="button" className="outline" onClick={() => setShown(shown + SHOW_STEP)}>
                Show more games
              </button>{' '}
              <span className="muted small">{(visible.length - shown).toLocaleString()} more</span>
            </p>
          )}

          <fieldset className="details-fields">
            <legend>Change the selected games</legend>
            <p className="muted small">
              Leave a detail as it is to keep what each game has now. Set puts in the same value for every selected game.
              Clear removes it.
            </p>
            <TextRow id="genre" label="Genre" pick={fields.genre} maxLength={100} onPick={(pick) => changeFields({ ...fields, genre: pick })} />
            <TextRow
              id="players"
              label="Players"
              pick={fields.players}
              maxLength={2}
              inputMode="numeric"
              placeholder="1 to 99"
              onPick={(pick) => changeFields({ ...fields, players: pick })}
            />
            <TextRow
              id="year"
              label="Year"
              pick={fields.year}
              maxLength={4}
              inputMode="numeric"
              placeholder="such as 1995"
              onPick={(pick) => changeFields({ ...fields, year: pick })}
            />
            <TextRow
              id="rating"
              label="Stars"
              pick={fields.rating}
              maxLength={4}
              inputMode="decimal"
              placeholder="0 to 5, such as 3.5"
              onPick={(pick) => changeFields({ ...fields, rating: pick })}
            />
            <div className="details-field">
              <label htmlFor="details-favourite">Favourite</label>
              <select
                id="details-favourite"
                value={fields.favourite}
                onChange={(e) => changeFields({ ...fields, favourite: e.target.value as FlagChoice })}
              >
                <option value="leave">Leave as it is</option>
                <option value="set">Mark as favourite</option>
                <option value="clear">Remove favourite</option>
              </select>
            </div>
            <div className="details-field">
              <label htmlFor="details-hidden">Hidden</label>
              <select id="details-hidden" value={fields.hidden} onChange={(e) => changeFields({ ...fields, hidden: e.target.value as FlagChoice })}>
                <option value="leave">Leave as it is</option>
                <option value="set">Hide</option>
                <option value="clear">Show</option>
              </select>
            </div>
            <label className="details-tidy">
              <input type="checkbox" checked={fields.tidy} onChange={(e) => changeFields({ ...fields, tidy: e.target.checked })} />
              Tidy titles: remove a leading number such as "001 - " and trailing region tags such as "(USA)". Only the shown
              title changes, never the file name.
            </label>
            {fieldProblem && (
              <p role="alert" className="details-problem">
                {fieldProblem}
              </p>
            )}
          </fieldset>

          <p>
            <button type="button" onClick={() => void makePreview()} disabled={!canPreview}>
              Preview changes
            </button>
            {progress && busy && <span className="muted small"> {progress.done} of {progress.total}</span>}
          </p>
        </>
      )}

      {preview && (
        <section className="details-preview" aria-label="Preview">
          <h3>Preview</h3>
          <p>
            {preview.games.toLocaleString()} {preview.games === 1 ? 'game' : 'games'} would change, {preview.fields.toLocaleString()}{' '}
            {preview.fields === 1 ? 'field' : 'fields'} in all.
            {unchangedCount > 0 && <span className="muted"> {unchangedCount.toLocaleString()} selected already match.</span>}
          </p>
          {preview.notes.map((note) => (
            <p key={note} className="muted small">
              {note}
            </p>
          ))}
          {changedRows.length > 0 && (
            <div className="details-table-wrap">
              <table className="details-table">
                <thead>
                  <tr>
                    <th scope="col">Game</th>
                    {cols.title && <th scope="col">Title</th>}
                    {cols.genre && <th scope="col">Genre</th>}
                    {cols.players && <th scope="col">Players</th>}
                    {cols.year && <th scope="col">Year</th>}
                    {cols.rating && <th scope="col">Stars</th>}
                    {cols.favourite && <th scope="col">Favourite</th>}
                    {cols.hidden && <th scope="col">Hidden</th>}
                  </tr>
                </thead>
                <tbody>
                  {changedRows.slice(0, previewShown).map((row) => (
                    <tr key={row.id}>
                      <th scope="row">{row.title.before}</th>
                      {cols.title && <td>{changeText(row.title)}</td>}
                      {cols.genre && <td>{changeText(row.genre)}</td>}
                      {cols.players && <td>{changeText(row.players)}</td>}
                      {cols.year && <td>{changeText(row.year)}</td>}
                      {cols.rating && <td>{changeText(row.rating)}</td>}
                      {cols.favourite && <td>{changeText(row.favourite, yesNo)}</td>}
                      {cols.hidden && <td>{changeText(row.hidden, yesNo)}</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {changedRows.length > previewShown && (
            <p className="show-more">
              <button type="button" className="outline" onClick={() => setPreviewShown(previewShown + SHOW_STEP)}>
                Show more
              </button>{' '}
              <span className="muted small">{(changedRows.length - previewShown).toLocaleString()} more</span>
            </p>
          )}
          <p>
            <button type="button" onClick={() => void apply()} disabled={busy || preview.games === 0}>
              Apply {preview.games.toLocaleString()} {preview.games === 1 ? 'change' : 'changes'}
            </button>{' '}
            <span className="muted small">Refused if the card changed since this preview.</span>
          </p>
        </section>
      )}

      <p role="status" aria-live="polite" className="details-message">
        {message}
      </p>
    </div>
  )
}

/** "before → after", or just the value when nothing changes. */
function changeText(pair: Pair, words: (value: string) => string = show): string {
  return pair.before === pair.after ? words(pair.after) : `${words(pair.before)} → ${words(pair.after)}`
}

function yesNo(value: string): string {
  return value === 'yes' ? 'Yes' : 'No'
}

/** One text detail: leave, set to typed text, or clear. Three separate choices, never one empty box. */
function TextRow(props: {
  id: string
  label: string
  pick: TextPick
  maxLength: number
  inputMode?: 'numeric' | 'decimal'
  placeholder?: string
  onPick: (pick: TextPick) => void
}) {
  const { id, label, pick, onPick } = props
  return (
    <div className="details-field">
      <label htmlFor={`details-${id}`}>{label}</label>
      <div className="details-pick">
        <select
          id={`details-${id}`}
          value={pick.choice}
          onChange={(e) => onPick({ choice: e.target.value as TextChoice, value: pick.value })}
        >
          <option value="leave">Leave as it is</option>
          <option value="set">Set to</option>
          <option value="clear">Clear</option>
        </select>
        {pick.choice === 'set' && (
          <input
            id={`details-${id}-value`}
            aria-label={`${label} to set`}
            type="text"
            maxLength={props.maxLength}
            inputMode={props.inputMode}
            placeholder={props.placeholder}
            value={pick.value}
            onChange={(e) => onPick({ choice: 'set', value: e.target.value })}
            aria-invalid={pick.value !== '' && validateOne(id, pick.value) ? true : undefined}
          />
        )}
      </div>
    </div>
  )
}

/** Whether one typed value is still wrong, for the mark on its box. */
function validateOne(id: string, value: string): boolean {
  if (id === 'players') return !/^\d{1,2}$/.test(value.trim())
  if (id === 'year') return !/^\d{4}$/.test(value.trim())
  if (id === 'rating') return !isStars(value)
  return value.trim() === ''
}

function statusText(value: { status: string; reason?: string }): string {
  if (value.status === 'changed') return 'The card changed since this preview. Choose the games again, then preview.'
  if (value.status === 'damaged') return 'This game list is damaged. Its games are left alone.'
  if (value.status === 'nothing') return 'Nothing would change. Every ticked game already has these details.'
  if (value.status === 'failed' && value.reason) return value.reason
  return "That didn't work. Try again, and check the card is still in."
}

export const tool: ToolScreen = {
  id: 'edit-details',
  title: 'Edit game details',
  summary: 'Change genre, players, year, rating, favourite or hidden for chosen games in one console, or tidy titles. Shows a preview first.',
  group: 'Games',
  Screen: EditDetails
}
