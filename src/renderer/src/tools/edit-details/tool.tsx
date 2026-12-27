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
  changed: boolean
}

interface Preview {
  version: string
  rows: PreviewRow[]
  games: number
  fields: number
  notes: string[]
}

interface Fields {
  genre: string
  players: string
  year: string
  tidy: boolean
}

type Sort = 'asc' | 'desc'

const NO_FIELDS: Fields = { genre: '', players: '', year: '', tidy: false }

/** A short, plain sentence for a result that is not ok. */
function failureText(reason: string | undefined): string {
  if (reason === 'busy') return 'Something else is using the card. Wait for it to finish, then try again.'
  if (reason === 'card-gone') return 'The card was taken out. Put it back in and try again.'
  if (reason === 'cancelled') return 'Stopped.'
  return "That didn't work. Try again, and check the card is still in."
}

function validateFields(fields: Fields): string | null {
  if (fields.genre.length > 100) return 'Genre can be at most 100 characters.'
  if (fields.players && !/^\d{1,2}$/.test(fields.players.trim())) return 'Players must be a whole number from 1 to 99.'
  if (fields.players && Number(fields.players) < 1) return 'Players must be a whole number from 1 to 99.'
  if (fields.year && !/^\d{4}$/.test(fields.year.trim())) return 'Year must be four digits, such as 1995.'
  return null
}

function hasFields(fields: Fields): boolean {
  return fields.genre.trim() !== '' || fields.players.trim() !== '' || fields.year.trim() !== '' || fields.tidy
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

  function requestBody(version: string) {
    return {
      folder,
      ids: [...selected],
      changes: {
        genre: fields.genre.trim(),
        players: fields.players.trim(),
        year: fields.year.trim(),
        tidy: fields.tidy
      },
      version
    }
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
    genre: fields.genre.trim() !== '',
    players: fields.players.trim() !== '',
    year: fields.year.trim() !== ''
  }

  return (
    <div className="details">
      <p className="muted small">
        Use this on a card in this computer. A handheld that is running writes its own game lists, so take the card out
        first. Changes are shown before they are made, and every one can be undone in History.
      </p>

      <div className="details-field">
        <label htmlFor="details-console">Console</label>
        <select id="details-console" value={folder} onChange={(e) => void loadGames(e.target.value)} disabled={busy}>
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
            <p className="muted small">Leave a field empty to keep what each game has now.</p>
            <div className="details-field">
              <label htmlFor="details-genre">Genre</label>
              <input
                id="details-genre"
                type="text"
                maxLength={100}
                value={fields.genre}
                onChange={(e) => changeFields({ ...fields, genre: e.target.value })}
              />
            </div>
            <div className="details-field">
              <label htmlFor="details-players">Players</label>
              <input
                id="details-players"
                type="text"
                inputMode="numeric"
                maxLength={2}
                placeholder="1 to 99"
                value={fields.players}
                onChange={(e) => changeFields({ ...fields, players: e.target.value })}
                aria-invalid={fields.players !== '' && !/^\d{1,2}$/.test(fields.players.trim()) ? true : undefined}
              />
            </div>
            <div className="details-field">
              <label htmlFor="details-year">Year</label>
              <input
                id="details-year"
                type="text"
                inputMode="numeric"
                maxLength={4}
                placeholder="such as 1995"
                value={fields.year}
                onChange={(e) => changeFields({ ...fields, year: e.target.value })}
                aria-invalid={fields.year !== '' && !/^\d{4}$/.test(fields.year.trim()) ? true : undefined}
              />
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
function changeText(pair: Pair): string {
  return pair.before === pair.after ? show(pair.after) : `${show(pair.before)} → ${show(pair.after)}`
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
  summary: 'Change genre, players, year or tidy titles for chosen games in one console. Shows a preview first.',
  group: 'Games',
  Screen: EditDetails
}
