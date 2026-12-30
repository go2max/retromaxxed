import { useEffect, useState } from 'react'
import type { CollectionScreen, CollectionView } from '../../../../core/collections'
import type { ToolResult } from '../../../../core/tool-types'
import type { ToolScreen, ToolScreenProps } from '../index'
import './tool.css'

/* The window never imports the core. It sends names, tag ids, card paths and versions, and gets back names and counts. */

const NAME_MAX = 40
const PROBLEMS: Record<Exclude<ToolResult, { ok: true }>['reason'], string> = {
  busy: 'Something else is using the card. Wait for it to finish, then try again.',
  'card-gone': 'The card was taken out. Put it back in and try again.',
  cancelled: 'Stopped.',
  failed: "That didn't work. Try again, and check the card is still in."
}

interface Game {
  id: string
  title: string
  console: string
}
interface Editing {
  name: string
  version: string
}
type Source = 'tag' | 'picked'

function countText(count: number, one: string, many: string): string {
  return `${count.toLocaleString()} ${count === 1 ? one : many}`
}

function CollectionsScreen({ run, progress, picked: handed }: ToolScreenProps) {
  const [screen, setScreen] = useState<CollectionScreen | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [working, setWorking] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  // The draft: a new list, or the update of one tag list.
  const [name, setName] = useState('')
  const [source, setSource] = useState<Source>(handed && handed.length > 0 ? 'picked' : 'tag')
  const [tagId, setTagId] = useState('')
  const [picked, setPicked] = useState<Game[]>(handed ?? [])
  // Games handed over from the Play tab start the list, as a new list with those games picked.
  useEffect(() => {
    if (handed && handed.length > 0) {
      setSource('picked')
      setPicked(handed)
    }
  }, [handed])
  const [query, setQuery] = useState('')
  const [found, setFound] = useState<Game[] | null>(null)
  const [tagCount, setTagCount] = useState<number | null>(null)
  const [editing, setEditing] = useState<Editing | null>(null)
  const [dirty, setDirty] = useState(false)

  const apply = (value: CollectionScreen) => {
    setScreen(value)
    setLoadError(null)
  }

  const load = async () => {
    setWorking(true)
    const result = await run('load')
    setWorking(false)
    if (result.ok) apply(result.value as CollectionScreen)
    else {
      setScreen(null)
      setLoadError(PROBLEMS[result.reason])
    }
  }

  useEffect(() => {
    void load()
    // Read once when the tool opens. Each change re-reads the card itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const touch = () => {
    setDirty(true)
    setMessage(null)
  }

  const chooseTag = async (id: string) => {
    setTagId(id)
    touch()
    setTagCount(null)
    if (id === '') return
    const result = await run('preview', { tagId: id })
    if (result.ok) {
      const value = result.value as { ok: boolean; reason: string | null; count: number }
      if (value.ok) setTagCount(value.count)
      else setMessage(value.reason ?? PROBLEMS.failed)
    } else setMessage(PROBLEMS[result.reason])
  }

  const search = async () => {
    setWorking(true)
    const result = await run('find', { text: query, consoles: [] })
    setWorking(false)
    if (result.ok) {
      const value = result.value as { ok: boolean; reason: string | null; games: Game[]; total: number }
      if (value.ok) setFound(value.games)
      else setMessage(value.reason ?? PROBLEMS.failed)
    } else setMessage(PROBLEMS[result.reason])
  }

  const pick = (game: Game) => {
    if (picked.some((item) => item.id === game.id)) return
    setPicked([...picked, game])
    touch()
  }

  const drop = (id: string) => {
    setPicked(picked.filter((item) => item.id !== id))
    touch()
  }

  const clearDraft = () => {
    setName('')
    setSource('tag')
    setTagId('')
    setPicked([])
    setFound(null)
    setQuery('')
    setTagCount(null)
    setEditing(null)
    setDirty(false)
  }

  /** Puts a tag list into the form, so its update can be saved. Only tag lists are updated this way. */
  const startUpdate = (list: CollectionView) => {
    clearDraft()
    setEditing({ name: list.name, version: list.version ?? '' })
    setName(list.name)
    setSource('tag')
    setTagId(list.tagId ?? '')
    if (list.tagId) void chooseTag(list.tagId)
    setMessage(null)
  }

  const nameText = name.trim()
  const canSave = editing !== null || nameText.length > 0
  const hasGames = source === 'tag' ? tagId !== '' && (tagCount ?? 0) > 0 : picked.length > 0
  const busy = working || progress !== null

  const save = async () => {
    if (!canSave || !hasGames) return
    setWorking(true)
    const request =
      source === 'tag'
        ? { name: editing ? editing.name : nameText, tagId, ids: null, version: editing ? editing.version : null }
        : { name: editing ? editing.name : nameText, tagId: null, ids: picked.map((game) => game.id), version: editing ? editing.version : null }
    const result = await run('save', request)
    setWorking(false)
    if (!result.ok) {
      setMessage(PROBLEMS[result.reason])
      return
    }
    const outcome = result.value as { status: string; name?: string; count?: number; reason?: string; screen?: CollectionScreen }
    if (outcome.screen) apply(outcome.screen)
    if (outcome.status === 'done') {
      setMessage(`Saved: ${outcome.name}, ${countText(outcome.count ?? 0, 'game', 'games')}. The handheld adds it at its next start.`)
      clearDraft()
    } else if (outcome.status === 'changed') {
      setMessage('The card changed since you looked. Reading it again. Check the list, then save again.')
      await load()
    } else {
      setMessage(outcome.reason ?? PROBLEMS.failed)
    }
  }

  const remove = async (list: CollectionView) => {
    if (!list.version) return
    setWorking(true)
    const result = await run('remove', { name: list.name, version: list.version })
    setWorking(false)
    if (!result.ok) {
      setMessage(PROBLEMS[result.reason])
      return
    }
    const outcome = result.value as { status: string; reason?: string; screen?: CollectionScreen }
    if (outcome.screen) apply(outcome.screen)
    if (outcome.status === 'done') setMessage(`Removed: ${list.name}. The handheld takes it off at its next start. The list is kept in the archive folder on the card.`)
    else if (outcome.status === 'changed') setMessage('The card changed since you looked. Reading it again.')
    else setMessage(outcome.reason ?? PROBLEMS.failed)
  }

  if (loadError) return <p role="alert">{loadError}</p>
  if (!screen) return <p className="muted">{working ? 'Reading the card…' : ''}</p>
  if (!screen.ready) return <p role="alert">{screen.reason}</p>

  return (
    <div className="co">
      <div className="tool-head">
        <p>Nothing is written to the card until you save.</p>
      </div>

      {!screen.helperOnCard && (
        <p role="status" className="co-note">
          The handheld app has to be on your system card for this to show.
        </p>
      )}

      {screen.notes.length > 0 && (
        <section className="co-section" aria-labelledby="co-notes">
          <h2 id="co-notes">From the handheld's last start</h2>
          {screen.notes.map((line) => (
            <p key={line} className="co-note">{line}</p>
          ))}
        </section>
      )}

      <section className="co-section" aria-labelledby="co-lists">
        <h2 id="co-lists">Collections on the card</h2>
        {screen.listsReason && <p role="alert" className="co-problem">{screen.listsReason}</p>}
        {screen.tooMany && <p className="co-note">There are more lists than the handheld reads. The rest are not shown.</p>}
        {!screen.listsReason && screen.lists.length === 0 && <p className="co-note">No collections yet.</p>}
        <ul className="co-list">
          {screen.lists.map((list) => (
            <li key={list.name} className="co-row">
              <div className="co-row-head">
                <span className="co-name">{list.name}</span>
                <span className="co-note">
                  {list.damaged
                    ? 'Could not be read'
                    : `${countText(list.count, 'game', 'games')}${list.tagName ? `, from the tag “${list.tagName}”` : ', picked games'}`}
                </span>
              </div>
              {list.damaged && <p className="co-problem">The file is damaged, so the handheld skips it. Nothing was changed.</p>}
              {!list.damaged && list.missing.length > 0 && (
                <>
                  <p className="co-note">{countText(list.missing.length, 'game is', 'games are')} no longer on the card:</p>
                  <ul className="co-missing">
                    {list.missing.map((path) => (
                      <li key={path}>{path}</li>
                    ))}
                  </ul>
                </>
              )}
              {list.stale && <p className="co-stale">Not saved to the card yet. The tag has changed.</p>}
              <div className="co-actions">
                {list.tagId && (
                  <button type="button" disabled={busy} onClick={() => startUpdate(list)}>
                    Update from the tag
                  </button>
                )}
                {list.version && (
                  <button type="button" aria-label={`Remove ${list.name}`} disabled={busy} onClick={() => void remove(list)}>
                    Remove
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section className="co-section" aria-labelledby="co-make">
        <h2 id="co-make">{editing ? `Update “${editing.name}”` : 'Make a collection'}</h2>
        <div className="co-form">
          <label className="co-field">
            Name
            <input
              type="text"
              value={name}
              maxLength={NAME_MAX}
              disabled={editing !== null}
              onChange={(event) => {
                setName(event.target.value)
                touch()
              }}
            />
            <span className="co-note">Letters, digits, spaces and hyphens. Up to {NAME_MAX} characters.</span>
          </label>

          {!editing && (
            <fieldset className="co-field" style={{ border: 0, padding: 0, margin: 0 }}>
              <legend>Games come from</legend>
              <label>
                <input type="radio" name="co-source" checked={source === 'tag'} onChange={() => { setSource('tag'); touch() }} /> A tag
              </label>{' '}
              <label>
                <input type="radio" name="co-source" checked={source === 'picked'} onChange={() => { setSource('picked'); touch() }} /> Games I pick
              </label>
            </fieldset>
          )}

          {source === 'tag' && (
            <label className="co-field">
              Tag
              <select value={tagId} disabled={editing !== null} onChange={(event) => void chooseTag(event.target.value)}>
                <option value="">Choose a tag</option>
                {screen.tags.map((tag) => (
                  <option key={tag.id} value={tag.id}>
                    {tag.name} ({tag.count})
                  </option>
                ))}
              </select>
              {tagCount !== null && <span className="co-note">{countText(tagCount, 'game', 'games')} with this tag on the card.</span>}
            </label>
          )}

          {source === 'picked' && (
            <div className="co-form">
              <label className="co-field">
                Search for games
                <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') void search() }} />
              </label>
              <div className="co-actions">
                <button type="button" disabled={busy || query.trim() === ''} onClick={() => void search()}>
                  Search
                </button>
              </div>
              {found && (
                <ul className="co-results" aria-label="Search results">
                  {found.length === 0 && <li className="co-note">No games match.</li>}
                  {found.map((game) => (
                    <li key={game.id}>
                      <span>
                        {game.title} <span className="co-game-console">{game.console}</span>
                      </span>
                      <button type="button" disabled={picked.some((item) => item.id === game.id)} onClick={() => pick(game)}>
                        Add {game.title}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <p className="co-note">{countText(picked.length, 'game picked', 'games picked')}.</p>
              {picked.length > 0 && (
                <ul className="co-picks" aria-label="Picked games">
                  {picked.map((game) => (
                    <li key={game.id}>
                      <span>{game.title}</span>
                      <button type="button" onClick={() => drop(game.id)}>
                        Take out {game.title}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {dirty && <p className="co-stale">Not saved to the card yet.</p>}
          {!busy && (!canSave || !hasGames) && (
            <p className="co-note">
              {!canSave ? 'Type a name for the list first.' : source === 'tag' ? 'Choose a tag that has games.' : 'Pick at least one game first.'}
            </p>
          )}
          <div className="co-actions">
            <button type="button" className="primary" disabled={busy || !canSave || !hasGames} onClick={() => void save()}>
              Save to the card
            </button>
            <button type="button" disabled={busy} onClick={clearDraft}>
              {editing ? 'Stop updating' : 'Clear'}
            </button>
          </div>
          {message && <p role="status" className="co-note">{message}</p>}
        </div>
      </section>
    </div>
  )
}

export const tool: ToolScreen = {
  id: 'collections',
  title: 'Handheld collections',
  summary: 'Make lists of games from a tag or from games you pick. The handheld shows them as collections in its menu.',
  group: 'Handheld',
  Screen: CollectionsScreen
}
