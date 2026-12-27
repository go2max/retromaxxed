import { useDeferredValue, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { findDuplicates, REGIONS } from '../../core/duplicates'
import { searchGames } from '../../core/search'
import type { DuplicateGroup, Game, Library } from '../../core/types'
import { formatSize } from './format'
import { Preview } from './Preview'
import type { ChangesView } from './useChanges'
import type { GamesView } from './useGames'

/** Rows shown per console before "Show all". */
const ROW_LIMIT = 50
/** Duplicate games shown per console before "Show all". */
const GROUP_LIMIT = 50

function plural(n: number, one: string, many: string): string {
  return n === 1 ? one : many
}

/** True when the file name says more than the title does. Extensions and punctuation don't count. */
function differsFromTitle(game: Game): boolean {
  const base = game.fileName.replace(/\.[a-z0-9]{1,4}$/i, '')
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '')
  return norm(base) !== norm(game.title)
}

/**
 * The folders between the console folder and the file, e.g. "hacks" for snes/hacks/A.zip.
 * A partition label can come first in the id when a card has two games partitions, so the console
 * folder is found as a path segment. Empty when the file sits directly in the console folder.
 */
function subfolderOf(game: Game): string {
  const parts = game.id.split('/')
  const at = parts.indexOf(game.consoleFolder)
  if (at === -1) return ''
  return parts.slice(at + 1, -1).join('/')
}

function bodyId(folder: string, mode: string): string {
  return `games-${mode}-${folder.replace(/[^a-zA-Z0-9_-]/g, '_')}`
}

interface GamesTabProps {
  view: GamesView
  changes: ChangesView
  onOpenBackup: () => void
  onShowHistory: (changeId: string | null) => void
}

export function GamesTab({ view, changes, onOpenBackup, onShowHistory }: GamesTabProps) {
  const { ensureLoaded, library, mode, text, setText, setMode } = view
  const searchRef = useRef<HTMLInputElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const wasPreview = useRef(false)
  const radioName = useId()

  useEffect(() => {
    ensureLoaded()
  }, [ensureLoaded])

  // Going back from a preview, or finishing one, moves focus to the games list rather than the top of the page.
  useEffect(() => {
    if (changes.screen === 'preview') {
      wasPreview.current = true
    } else if (wasPreview.current) {
      wasPreview.current = false
      rootRef.current?.focus()
    }
  }, [changes.screen])

  // A new list starts at the top of the page.
  useEffect(() => {
    window.scrollTo(0, 0)
  }, [mode])

  // Ctrl+F (Cmd+F on Mac) searches games while this tab is open. The tab only mounts while it is open.
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f') {
        event.preventDefault()
        searchRef.current?.focus()
        searchRef.current?.select()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const onSearchKey = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape' && text !== '') {
      event.preventDefault()
      setText('')
    }
  }

  if (changes.screen === 'preview') {
    return (
      <div className="games" ref={rootRef} tabIndex={-1}>
        <Preview
          changes={changes}
          library={library?.status === 'ready' ? library.value : null}
          onOpenBackup={onOpenBackup}
          onShowHistory={onShowHistory}
        />
      </div>
    )
  }

  const showBar = mode === 'duplicates' && changes.selected.size > 0

  return (
    <div className={showBar ? 'games has-bar' : 'games'} ref={rootRef} tabIndex={-1}>
      {changes.notice && (
        <p className="result notice">
          {changes.notice.text}{' '}
          <button type="button" className="link" onClick={() => onShowHistory(changes.notice?.changeId ?? null)}>
            Undo
          </button>
        </p>
      )}
      <div className="games-top">
        <input
          ref={searchRef}
          type="search"
          className="search"
          placeholder="Search games"
          aria-label="Search games"
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={onSearchKey}
        />
        <fieldset className="segmented">
          <legend className="sr-only">Show</legend>
          <label>
            <input type="radio" name={radioName} value="all" checked={mode === 'all'} onChange={() => setMode('all')} />
            <span>All games</span>
          </label>
          <label>
            <input
              type="radio"
              name={radioName}
              value="duplicates"
              checked={mode === 'duplicates'}
              onChange={() => setMode('duplicates')}
            />
            <span>Duplicates</span>
          </label>
        </fieldset>
      </div>

      {!library || library.status === 'loading' ? (
        <p className="muted">Listing your games…</p>
      ) : library.status === 'error' ? (
        <p className="callout problem">Couldn't list the games on this card. Your card wasn't changed.</p>
      ) : library.value.games.length === 0 ? (
        <>
          <p>No games found on this card.</p>
          <LibraryNotes notes={library.value.notes} />
        </>
      ) : (
        <Listing library={library.value} view={view} changes={changes} />
      )}

      {showBar && (
        <div className="selection-bar" role="region" aria-label="Selected copies">
          <span>{changes.selected.size === 1 ? '1 copy selected' : `${changes.selected.size.toLocaleString()} copies selected`}</span>
          <div className="inline-actions">
            <button type="button" className="link" onClick={changes.clearSelection}>
              Clear
            </button>
            <button type="button" className="primary" onClick={changes.openPreview}>
              Preview
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

function Listing({ library, view, changes }: { library: Library; view: GamesView; changes: ChangesView }) {
  const { mode, text, consoles, region, setConsoles, setRegion, clearFilters } = view
  const deferredText = useDeferredValue(text)
  const filtering = deferredText.trim() !== '' || consoles.length > 0
  const preferId = useId()

  const result = useMemo(
    () => searchGames(library.games, { text: deferredText, consoles }),
    [library.games, deferredText, consoles]
  )
  // Games that match the search text alone, before the console filter. Used for the counts beside each console.
  const textIds = useMemo(
    () => new Set(searchGames(library.games, { text: deferredText, consoles: [] }).sections.flatMap((s) => s.games.map((g) => g.id))),
    [library.games, deferredText]
  )
  const names = useMemo(() => {
    const map = new Map<string, string>()
    for (const game of library.games) map.set(game.consoleFolder, game.consoleName)
    return map
  }, [library.games])

  const groups = useMemo(
    () => (mode === 'duplicates' ? findDuplicates(library.games, region) : []),
    [library.games, mode, region]
  )
  const matchedIds = useMemo(
    () => new Set(result.sections.flatMap((section) => section.games.map((game) => game.id))),
    [result]
  )
  const visibleGroups = useMemo(
    () => (filtering ? groups.filter((group) => group.copies.some((c) => matchedIds.has(c.game.id))) : groups),
    [filtering, groups, matchedIds]
  )
  const dupSections = useMemo(() => {
    const byFolder = new Map<string, { folder: string; name: string; groups: DuplicateGroup[] }>()
    for (const group of visibleGroups) {
      let section = byFolder.get(group.consoleFolder)
      if (!section) {
        section = { folder: group.consoleFolder, name: group.consoleName, groups: [] }
        byFolder.set(group.consoleFolder, section)
      }
      section.groups.push(group)
    }
    return [...byFolder.values()]
  }, [visibleGroups])

  // All games: games per console that match the text. Duplicates: games with extra copies per console that match the text.
  const options = useMemo(() => {
    if (mode === 'all') {
      const counts =
        consoles.length === 0
          ? result.countsByConsole
          : searchGames(library.games, { text: deferredText, consoles: [] }).countsByConsole
      return counts.filter((c) => c.games > 0 || consoles.includes(c.folder))
    }
    const byFolder = new Map<string, { folder: string; name: string; games: number }>()
    for (const group of groups) {
      if (!group.copies.some((c) => textIds.has(c.game.id))) continue
      const entry = byFolder.get(group.consoleFolder) ?? { folder: group.consoleFolder, name: group.consoleName, games: 0 }
      entry.games++
      byFolder.set(group.consoleFolder, entry)
    }
    for (const folder of consoles) {
      if (!byFolder.has(folder)) byFolder.set(folder, { folder, name: names.get(folder) ?? folder, games: 0 })
    }
    return [...byFolder.values()]
  }, [mode, result, consoles, library.games, deferredText, groups, textIds, names])

  let line = ''
  if (mode === 'all') {
    line = filtering
      ? `${result.total.toLocaleString()} ${plural(result.total, 'game matches', 'games match')}`
      : `${result.total.toLocaleString()} ${plural(result.total, 'game', 'games')} on ${result.sections.length} ${plural(result.sections.length, 'console', 'consoles')}`
  } else if (visibleGroups.length > 0) {
    const extra = visibleGroups.reduce(
      (sum, group) => sum + group.copies.reduce((s, c) => (c.suggestedKeep ? s : s + c.game.bytes), 0),
      0
    )
    line = `${visibleGroups.length} ${plural(visibleGroups.length, 'game has', 'games have')} extra copies, using ${formatSize(extra)}`
  }

  // Screen readers hear the result after typing pauses, so they don't get every keystroke.
  const [announced, setAnnounced] = useState(line)
  useEffect(() => {
    const timer = setTimeout(() => setAnnounced(line), 400)
    return () => clearTimeout(timer)
  }, [line])

  const clear = (
    <button type="button" className="link" onClick={clearFilters}>
      Clear search and filters
    </button>
  )

  return (
    <>
      {mode === 'duplicates' && (
        <div className="dup-intro-row">
          <p className="muted dup-intro">Matched by name. Check before you set anything aside.</p>
          {visibleGroups.length > 0 && (
            <button type="button" className="link" onClick={() => changes.selectExtras(visibleGroups)}>
              Select suggested extras
            </button>
          )}
        </div>
      )}

      <div className="toolbar">
        <div className="toolbar-main">
          <p className="muted result-line">{line}</p>
          <p className="sr-only" aria-live="polite">
            {announced}
          </p>
        </div>
        <div className="toolbar-tools">
          {mode === 'duplicates' && (
            <div className="prefer">
              <label htmlFor={preferId}>Prefer</label>
              <select id={preferId} value={region} onChange={(event) => setRegion(event.target.value)}>
                {REGIONS.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
            </div>
          )}
          <ConsoleFilter options={options} selected={consoles} names={names} onChange={setConsoles} />
        </div>
      </div>

      {mode === 'all' ? (
        result.total === 0 ? (
          <div className="empty">
            <p>No games match.</p>
            {clear}
          </div>
        ) : (
          <AllGames sections={result.sections} view={view} filtering={filtering} />
        )
      ) : groups.length === 0 ? (
        <p>No extra copies found.</p>
      ) : visibleGroups.length === 0 ? (
        <div className="empty">
          <p>No games match.</p>
          {clear}
        </div>
      ) : (
        <DuplicateList sections={dupSections} view={view} changes={changes} />
      )}

      <LibraryNotes notes={library.notes} />
    </>
  )
}

function ConsoleFilter({
  options,
  selected,
  names,
  onChange
}: {
  options: { folder: string; name: string; games: number }[]
  selected: string[]
  names: Map<string, string>
  onChange: (folders: string[]) => void
}) {
  const ref = useRef<HTMLDetailsElement>(null)
  const [open, setOpen] = useState(false)

  // Escape and a click anywhere else close the list. The listeners stay attached, and check whether the list is open,
  // because the browser reports opening a little after the click.
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || !ref.current?.open) return
      event.preventDefault()
      setOpen(false)
      ref.current.open = false
      ref.current.querySelector('summary')?.focus()
    }
    const onPointer = (event: globalThis.PointerEvent) => {
      if (ref.current?.open && !ref.current.contains(event.target as Node)) {
        ref.current.open = false
        setOpen(false)
      }
    }
    document.addEventListener('keydown', onKey)
    document.addEventListener('pointerdown', onPointer)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('pointerdown', onPointer)
    }
  }, [])

  const label =
    selected.length === 0
      ? 'All consoles'
      : selected.length === 1
        ? (names.get(selected[0]!) ?? selected[0]!)
        : `${selected.length} consoles`

  const toggle = (folder: string) => {
    onChange(selected.includes(folder) ? selected.filter((f) => f !== folder) : [...selected, folder])
  }

  return (
    <div className="console-filter">
      <details ref={ref} className="consoles" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
        <summary aria-label="Consoles">{label}</summary>
        <div className="console-options">
          {options.map((option) => (
            <label key={option.folder} className="check">
              <input type="checkbox" checked={selected.includes(option.folder)} onChange={() => toggle(option.folder)} />
              <span>{option.name}</span>
              <span className="muted count">{option.games.toLocaleString()}</span>
            </label>
          ))}
        </div>
      </details>
      {selected.length > 0 && (
        <button type="button" className="link" onClick={() => onChange([])}>
          Clear
        </button>
      )}
    </div>
  )
}

function ConsoleHeading({
  name,
  count,
  open,
  controls,
  onToggle
}: {
  name: string
  count: number
  open: boolean
  controls: string
  onToggle: (open: boolean) => void
}) {
  return (
    <h3 className="console-head">
      <button type="button" className="console-toggle" aria-expanded={open} aria-controls={controls} onClick={() => onToggle(!open)}>
        <span className="row-name">{name}</span>
        <span className="muted figure">{count.toLocaleString()}</span>
      </button>
    </h3>
  )
}

function AllGames({
  sections,
  view,
  filtering
}: {
  sections: { folder: string; name: string; games: Game[] }[]
  view: GamesView
  filtering: boolean
}) {
  return (
    <div className="games-list">
      {sections.map((section) => {
        const open = view.toggled[section.folder] ?? filtering
        const expanded = view.showAll[section.folder] === true
        const shown = expanded ? section.games : section.games.slice(0, ROW_LIMIT)
        const controls = bodyId(section.folder, 'all')
        return (
          <section key={section.folder} className="console-section">
            <ConsoleHeading
              name={section.name}
              count={section.games.length}
              open={open}
              controls={controls}
              onToggle={(next) => view.setToggled(section.folder, next)}
            />
            <div id={controls} hidden={!open}>
              <ul className="rows">
                {shown.map((game) => {
                  const folder = subfolderOf(game)
                  const showName = differsFromTitle(game)
                  return (
                    <li key={game.id}>
                      <div>
                        <span className="row-name">{game.title}</span>
                        {(showName || folder) && (
                          <span className="muted small block">
                            {[folder ? `in ${folder}` : null, showName ? game.fileName : null].filter(Boolean).join(' · ')}
                          </span>
                        )}
                      </div>
                      {game.hasSave && <span className="muted figure">Has a save</span>}
                    </li>
                  )
                })}
              </ul>
              {!expanded && section.games.length > ROW_LIMIT && (
                <p className="show-all">
                  <button type="button" className="link" onClick={() => view.setShowAll(section.folder)}>
                    Show all {section.games.length.toLocaleString()}
                  </button>
                </p>
              )}
            </div>
          </section>
        )
      })}
    </div>
  )
}

function DuplicateList({
  sections,
  view,
  changes
}: {
  sections: { folder: string; name: string; groups: DuplicateGroup[] }[]
  view: GamesView
  changes: ChangesView
}) {
  return (
    <div className="games-list">
      {sections.map((section) => {
        // Copies are the point of this view, so they open by default. A choice the person makes still wins.
        const open = view.toggled[section.folder] ?? true
        const controls = bodyId(section.folder, 'dup')
        const showKey = `dup:${section.folder}`
        const expanded = view.showAll[showKey] === true
        const shown = expanded ? section.groups : section.groups.slice(0, GROUP_LIMIT)
        return (
          <section key={section.folder} className="console-section">
            <ConsoleHeading
              name={section.name}
              count={section.groups.length}
              open={open}
              controls={controls}
              onToggle={(next) => view.setToggled(section.folder, next)}
            />
            <div id={controls} hidden={!open}>
              {shown.map((group, index) => (
                <div className="dup-group" key={`${index}-${group.title}`} role="group" aria-label={group.title}>
                  <ul className="copies">
                    {/* The suggested copy comes first, in normal text. The others are muted. */}
                    {[...group.copies]
                      .sort((a, b) => Number(b.suggestedKeep) - Number(a.suggestedKeep))
                      .map((copy) => {
                        const folder = subfolderOf(copy.game)
                        const ticked = changes.selected.has(copy.game.id)
                        const groupIds = group.copies.map((c) => c.game.id)
                        // The last copy that isn't ticked stays unticked: it can't be set aside, because one copy must stay.
                        const locked = !ticked && groupIds.every((id) => id === copy.game.id || changes.selected.has(id))
                        const details = [
                          folder ? `in ${folder}` : null,
                          copy.region ?? 'Region unknown',
                          formatSize(copy.game.bytes),
                          copy.game.hasSave && !ticked ? 'Has a save' : null
                        ]
                        return (
                          <li key={copy.game.id} className={copy.suggestedKeep ? 'copy keep' : 'copy'}>
                            <input
                              type="checkbox"
                              className="pick"
                              checked={ticked}
                              disabled={locked}
                              title={locked ? 'Keep at least one copy' : undefined}
                              aria-label={`Set aside ${copy.game.fileName}`}
                              onChange={() => changes.toggle(copy.game.id, groupIds)}
                            />
                            <div className="copy-main">
                              <span className="copy-name">{copy.game.fileName}</span>
                              <span className="muted small block">{details.filter(Boolean).join(' · ')}</span>
                            </div>
                            <span className="copy-side">
                              {ticked && copy.game.hasSave && <span className="warn-text small figure">Has a save</span>}
                              {copy.suggestedKeep && <span className="accent small figure">Suggested to keep</span>}
                            </span>
                          </li>
                        )
                      })}
                  </ul>
                </div>
              ))}
              {!expanded && section.groups.length > GROUP_LIMIT && (
                <p className="show-all">
                  <button type="button" className="link" onClick={() => view.setShowAll(showKey)}>
                    Show all {section.groups.length.toLocaleString()}
                  </button>
                </p>
              )}
            </div>
          </section>
        )
      })}
    </div>
  )
}

function LibraryNotes({ notes }: { notes: string[] }) {
  return (
    <>
      {notes.map((note) => (
        <p className="muted note" key={note}>
          {note}
        </p>
      ))}
    </>
  )
}
