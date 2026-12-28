import { useCallback, useEffect, useId, useState } from 'react'
import type { ConsoleMenuStatus, SortChoice } from '../../../core/handheld'
import { consoleName } from '../../../core/consoles'
import { BUSY_TEXT, FAILED_TEXT, REMOVED_TEXT, plural } from './text'

/*
 * The Handheld tab's "Consoles in the menu" section: which consoles the handheld's menu shows, with each game count,
 * and the order it lists them in. Reads the card, keeps a draft, and shows what will change before anything is saved.
 * The folders it lists come from the card's own scan, never from a path typed or sent here.
 */

const SORT_OPTIONS: { value: SortChoice; label: string; help?: string }[] = [
  { value: 'none', label: "The menu's own order" },
  { value: 'alpha', label: 'A to Z' },
  { value: 'manufacturer', label: 'By maker', help: 'Needs the menu to know each console\u2019s maker.' },
  { value: 'hardware', label: 'By hardware type', help: 'Needs the menu to know each console\u2019s hardware type.' },
  { value: 'releaseDate', label: 'By year', help: 'Needs the menu to know each console\u2019s release year.' }
]

const SAVE_TEXT: Record<string, string> = {
  'all-hidden': 'At least one console with games must stay showing. Nothing was saved.',
  'games-unreadable': 'The games on this card could not be counted, so nothing was saved. Try again.',
  'settings-unreadable':
    'The handheld settings file on the card is missing or can\u2019t be read. Nothing was written. Add the handheld app to this card first, or check the card.',
  invalid: 'Something in the list is not right. Nothing was saved.',
  'not-supported': 'This card can\u2019t be used for the console list.',
  'card-removed': REMOVED_TEXT,
  'card-full': 'The card is full, so nothing was saved.',
}

type Read = ConsoleMenuStatus | 'loading' | 'removed'

const HANDHELD_ONLY_TEXT =
  'A console you hid on the handheld itself is shown again at the next start after you save this list, because the list on the card replaces it. The list on the card is kept for the consoles it names.'

function sameSet(a: Set<string>, b: string[]): boolean {
  return a.size === b.length && b.every((name) => a.has(name))
}

export function ConsoleMenu({ driveId }: { driveId: string }) {
  const [read, setRead] = useState<Read>('loading')
  const [draft, setDraft] = useState<Set<string>>(new Set())
  const [sort, setSort] = useState<SortChoice>('none')
  const [saving, setSaving] = useState(false)
  const [note, setNote] = useState<{ tone: 'ok' | 'warn'; text: string } | null>(null)
  const groupId = useId()

  const load = useCallback(async () => {
    setRead('loading')
    setNote(null)
    const next = await window.studio.readConsoleMenu(driveId).catch(() => null)
    if (next === null) {
      setRead('removed')
      return
    }
    setRead(next)
    if (next.status === 'ok') {
      setDraft(new Set(next.hidden))
      setSort(next.sort ?? 'none')
    }
  }, [driveId])

  useEffect(() => {
    void load()
  }, [load])

  if (read === 'loading') return <section className="section" aria-labelledby="hh-consoles"><h2 id="hh-consoles">Consoles in the menu</h2><p className="muted">Counting the games on the card…</p></section>
  if (read === 'removed') return <section className="section" aria-labelledby="hh-consoles"><h2 id="hh-consoles">Consoles in the menu</h2><p className="callout">{REMOVED_TEXT}</p></section>
  if (read.status === 'failed') {
    return (
      <section className="section" aria-labelledby="hh-consoles">
        <h2 id="hh-consoles">Consoles in the menu</h2>
        <p className="callout">
          {read.reason === 'games-unreadable'
            ? 'The games on this card could not be counted, so the list is not shown. Nothing was changed.'
            : 'The console list on this card can\u2019t be read. Nothing was changed.'}{' '}
          <button type="button" className="link" onClick={() => void load()}>
            Try again
          </button>
        </p>
      </section>
    )
  }

  // Narrowed once here, so the functions below see the loaded list.
  const loaded = read
  const savedHidden = loaded.hidden
  const toHide = [...draft].filter((f) => !savedHidden.includes(f)).sort()
  const toShow = savedHidden.filter((f) => !draft.has(f)).sort()
  const sortChanged = sort !== (loaded.sort ?? 'none')
  const dirty = !sameSet(draft, savedHidden) || sortChanged
  // With games, only consoles with games count. With none on this card, every known console does.
  const showable = loaded.rows.length > 0 ? loaded.rows.map((row) => row.folder) : [...loaded.withoutGames]
  const allHiddenNow = showable.length > 0 && showable.every((folder) => draft.has(folder))
  const names = (folders: string[]) => folders.map((f) => consoleName(f)).join(', ')

  function toggle(folder: string, showIt: boolean) {
    setDraft((current) => {
      const next = new Set(current)
      if (showIt) next.delete(folder)
      else next.add(folder)
      return next
    })
  }

  function hideEmpty() {
    setDraft((current) => new Set([...current, ...loaded.withoutGames]))
  }

  async function save() {
    if (saving) return
    setSaving(true)
    const outcome = await window.studio.saveConsoleMenu(driveId, [...draft].sort(), sort, loaded.version).catch(() => null)
    setSaving(false)
    if (outcome === null) {
      setRead('removed')
      return
    }
    if (outcome.status === 'busy') {
      setNote({ tone: 'warn', text: BUSY_TEXT })
      return
    }
    if (outcome.status === 'done') {
      await load()
      setNote({ tone: 'ok', text: 'Saved. The menu shows this list from the next start of the handheld.' })
      return
    }
    if (outcome.status === 'changed') {
      await load()
      setNote({ tone: 'warn', text: 'The card changed since it was read. Nothing was saved. Look again, then save.' })
      return
    }
    const text = SAVE_TEXT[outcome.reason] ?? FAILED_TEXT
    setNote({ tone: 'warn', text })
  }

  return (
    <section className="section console-menu" aria-labelledby="hh-consoles">
      <h2 id="hh-consoles">Consoles in the menu</h2>
      <p>Choose which consoles the handheld&rsquo;s menu shows, and the order it lists them in. Games are not moved or deleted.</p>
      <p className="muted small">{HANDHELD_ONLY_TEXT}</p>
      {read.rows.length === 0 && (
        <p className="callout">This card has no games. If your games are on a second card, choose from the full list.</p>
      )}
      {read.notes.map((text) => (
        <p key={text} className="muted small">
          {text}
        </p>
      ))}

      {read.rows.length === 0 ? (
        <ul className="console-rows" aria-label="Every console the app knows">
          {loaded.withoutGames.map((folder) => {
            const shown = !draft.has(folder)
            return (
              <li key={folder}>
                <label className="console-row">
                  <input type="checkbox" checked={shown} onChange={(event) => toggle(folder, event.target.checked)} />
                  <span className="console-name">
                    <span className="row-name">{consoleName(folder)}</span>
                  </span>
                  <span className="muted small console-state">{shown ? 'Shown' : 'Hidden'}</span>
                </label>
              </li>
            )
          })}
        </ul>
      ) : (
        <ul className="console-rows" aria-label="Consoles on this card">
          {read.rows.map((row) => {
            const shown = !draft.has(row.folder)
            return (
              <li key={row.folder}>
                <label className="console-row">
                  <input type="checkbox" checked={shown} onChange={(event) => toggle(row.folder, event.target.checked)} />
                  <span className="console-name">
                    <span className="row-name">{row.name}</span> <span className="muted small">{plural(row.games, 'game')}</span>
                  </span>
                  <span className="muted small console-state">{shown ? 'Shown' : 'Hidden'}</span>
                </label>
              </li>
            )
          })}
        </ul>
      )}
      {read.rows.length > 0 && read.withoutGames.length > 0 && (
        <p className="muted small">
          {plural(read.withoutGames.length, 'console')} {read.withoutGames.length === 1 ? 'has' : 'have'} no games. The menu already hides consoles with no games.{' '}
          <button type="button" className="link" onClick={hideEmpty}>
            Also hide them in the list
          </button>
        </p>
      )}

      <fieldset className="sort-choice" aria-labelledby={`${groupId}-legend`}>
        <legend id={`${groupId}-legend`}>Order</legend>
        {SORT_OPTIONS.map((option) => (
          <label key={option.value} className="check-line">
            <input type="radio" name={`${groupId}-sort`} value={option.value} checked={sort === option.value} onChange={() => setSort(option.value)} />
            <span>{option.label}</span>
            {option.help && <span className="muted small"> {option.help}</span>}
          </label>
        ))}
      </fieldset>

      {dirty && (
        <div className="preview" role="status" aria-label="What will change">
          <p className="muted small">
            <strong>Will hide:</strong> {toHide.length > 0 ? names(toHide) : 'nothing new'}
          </p>
          <p className="muted small">
            <strong>Will show again:</strong> {toShow.length > 0 ? names(toShow) : 'nothing'}
          </p>
          {sortChanged && <p className="muted small">The order changes to: {SORT_OPTIONS.find((o) => o.value === sort)?.label}.</p>}
        </div>
      )}
      {allHiddenNow && <p className="callout">Every console on this card is hidden. Show at least one before saving.</p>}

      <div className="console-save" role="region" aria-label="Save the console list">
        <p className="console-save-state" aria-live="polite">
          {note?.text ?? (dirty ? 'Not saved yet' : '')}
        </p>
        <button type="button" className="primary" disabled={!dirty || saving || allHiddenNow} onClick={() => void save()}>
          {saving ? 'Saving…' : 'Save console list'}
        </button>
      </div>
    </section>
  )
}
