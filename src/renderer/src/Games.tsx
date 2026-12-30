import { createContext, useContext, useDeferredValue, useEffect, useId, useMemo, useRef, useState, type DragEvent as ReactDragEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { REGIONS } from '../../core/duplicates'
import { LANGUAGE_CHOICES } from '../../core/game-release'
import { factsLine } from '../../core/facts-line'
import { useDuplicateCopies } from './useDuplicateCopies'
import { describeFilters, matchGames, searchGames } from '../../core/search'
import { FilterPanel, ActiveChips } from './games/FilterPanel'
import { CollectionFromFilter } from './games/CollectionFromFilter'
import type { GameFilters } from './useGameFilters'
import { withoutCriterion } from '../../core/game-filter'
import type { DuplicateGroup, Game, Library } from '../../core/types'
import { CheatsScreen } from './Cheats'
import { ButtonLayoutContext, layoutStartFor } from './button-layout-start'
import type { CheatsTarget, CheatsView } from './useCheats'
import { ConsoleFilter, ConsoleHeading, LibraryNotes, plural, ROW_LIMIT } from './ListParts'
import { formatSize } from './format'
import { ArtworkTab } from './Artwork'
import { PictureChange } from './ArtPictureChange'
import type { PickedPicture } from '../../core/picture-change'
import type { ArtworkView } from './useArtwork'
import { Preview } from './Preview'
import type { ChangesView } from './useChanges'
import type { GamesView } from './useGames'
import { ProblemsList } from './handheld/ProblemsList'
import { TestThisGame } from './game-test/TestThisGame'
import { CompareContents, type SameState } from './SameContent'
import type { ProblemsState } from './handheld/useProblems'
import type { ToolStart } from './tools'
import { GameFacts } from './games/GameFacts'
import { NoteAll } from './games/NoteAll'
import { useGameNotes } from './games/useGameNotes'

/** Duplicate games shown per console before "Show all". */
const GROUP_LIMIT = 50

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
  driveId: string
  view: GamesView
  artwork: ArtworkView
  changes: ChangesView
  cheats: CheatsView
  problems: ProblemsState
  onOpenBackup: () => void
  onShowHistory: (changeId: string | null) => void
  /** Opens the Add games tool: "choose" for its file dialog, "dropped" for the files dropped on this page. */
  onAddGames: (start: ToolStart) => void
}

/** Last played time per game id, from the play records, for the second line under each game. Empty when there is none. */
const LastPlayedContext = createContext<Record<string, number>>({})

export function GamesTab({ driveId, view, artwork, changes, cheats, problems, onOpenBackup, onShowHistory, onAddGames }: GamesTabProps) {
  const { ensureLoaded, library, mode, text, setText, setMode } = view
  const searchRef = useRef<HTMLInputElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  // Files dragged over this page: the page is highlighted and the drop area says so. Counted, as the rows do.
  const [pageOver, setPageOver] = useState(false)
  const pageDepth = useRef(0)
  const [dropNote, setDropNote] = useState<string | null>(null)
  const wasPreview = useRef(false)
  const wasCheats = useRef(false)
  // The game whose Cheats link was used, and the page position, so going back returns to the same place.
  const cheatsFrom = useRef<{ gameId: string; scrollY: number } | null>(null)
  const radioName = useId()
  const cheatsOpen = cheats.target !== null
  const [panelOpen, setPanelOpen] = useState(false)
  const panelId = useId()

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

  // Going back from a game's cheats puts the page back where it was, and focus on that game's Cheats link.
  useEffect(() => {
    if (cheatsOpen) {
      wasCheats.current = true
      return
    }
    if (!wasCheats.current) return
    wasCheats.current = false
    const from = cheatsFrom.current
    cheatsFrom.current = null
    if (from) window.scrollTo(0, from.scrollY)
    const links = [...(rootRef.current?.querySelectorAll<HTMLElement>('[data-cheats]') ?? [])]
    ;(links.find((el) => el.dataset.cheats === from?.gameId) ?? rootRef.current)?.focus()
  }, [cheatsOpen])

  // A new list starts at the top of the page.
  useEffect(() => {
    window.scrollTo(0, 0)
  }, [mode])

  const openCheats = (game: Game) => {
    cheatsFrom.current = { gameId: game.id, scrollY: window.scrollY }
    const target: CheatsTarget = { gameId: game.id, title: game.title, consoleFolder: game.consoleFolder, consoleName: game.consoleName }
    cheats.open(target)
  }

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

  if (cheats.target) {
    return (
      <div className="games" ref={rootRef} tabIndex={-1}>
        <CheatsScreen cheats={cheats} onBack={cheats.close} onOpenBackup={onOpenBackup} />
      </div>
    )
  }

  const showBar = mode === 'duplicates' && changes.selected.size > 0

  return (
    <div
      className={[showBar ? 'games has-bar' : 'games', pageOver ? 'games-over' : ''].filter(Boolean).join(' ')}
      ref={rootRef}
      tabIndex={-1}
      onDragEnter={(event) => {
        if (!carriesFiles(event)) return
        event.preventDefault()
        pageDepth.current += 1
        setPageOver(true)
      }}
      onDragOver={(event) => {
        if (!carriesFiles(event)) return
        event.preventDefault()
        event.dataTransfer.dropEffect = 'copy'
      }}
      onDragLeave={(event) => {
        if (!carriesFiles(event)) return
        pageDepth.current = Math.max(0, pageDepth.current - 1)
        if (pageDepth.current === 0) setPageOver(false)
      }}
      onDrop={(event) => {
        // A drop on a game's row is a picture (GameRow stops it here). Anywhere else on this page adds games.
        if (!carriesFiles(event)) return
        event.preventDefault()
        pageDepth.current = 0
        setPageOver(false)
        // The preload reads the paths from this drop; the window sends only the card.
        void window.studio.dropGames(driveId).then((result) => {
          if (result.ok) onAddGames('dropped')
          else setDropNote(result.reason)
        })
      }}
    >
      {changes.notice && (
        <p className="result notice">
          {changes.notice.text}{' '}
          <button type="button" className="link" onClick={() => onShowHistory(changes.notice?.changeId ?? null)}>
            Undo
          </button>
        </p>
      )}
      <section className={pageOver ? 'drop-games over' : 'drop-games'} aria-labelledby="drop-games-title">
        <h3 id="drop-games-title">Drop games here</h3>
        <p className="muted small">Files, folders or zips. They are sorted into the right console.</p>
        <div className="drop-games-action">
          <button type="button" className="outline" onClick={() => onAddGames('choose')}>
            Choose files
          </button>
        </div>
        {dropNote && (
          <p className="small" role="status">
            {dropNote}
          </p>
        )}
      </section>
      <div className="games-top">
        <div className="search-row">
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
          {text !== '' && (
            <button type="button" className="link" onClick={() => setText('')}>
              Clear
            </button>
          )}
        </div>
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
          <label>
            <input
              type="radio"
              name={radioName}
              value="problems"
              checked={mode === 'problems'}
              onChange={() => setMode('problems')}
            />
            <span>Problems</span>
          </label>
          <label>
            <input type="radio" name={radioName} value="artwork" checked={mode === 'artwork'} onChange={() => setMode('artwork')} />
            <span>Artwork</span>
          </label>
        </fieldset>
        <div className="more-filters-row">
          <button
            type="button"
            className="outline"
            aria-expanded={panelOpen}
            aria-controls={panelId}
            id={`${panelId}-button`}
            onClick={() => {
              if (!panelOpen) view.filters.ensureRead()
              setPanelOpen((open) => !open)
            }}
          >
            More filters{view.filters.active ? ' (on)' : ''}
          </button>
        </div>
      </div>

      {!library || library.status === 'loading' ? (
        <p className="muted">Listing your games…</p>
      ) : library.status === 'error' ? (
        <p className="callout problem" role="alert">Couldn't list the games on this card. Your card wasn't changed.</p>
      ) : library.value.games.length === 0 ? (
        <>
          <p>No games found on this card.</p>
          <LibraryNotes notes={library.value.notes} />
        </>
      ) : mode === 'artwork' ? (
        <ArtworkTab driveId={driveId} view={view} art={artwork} library={library.value} />
      ) : mode === 'problems' ? (
        <ProblemsList driveId={driveId} games={library.value.games} view={problems} text={text} />
      ) : (
        <Listing
          driveId={driveId}
          library={library.value}
          view={view}
          changes={changes}
          cheats={cheats}
          onCheats={openCheats}
          onPictureChanged={artwork.refresh}
          panel={panelOpen ? { id: panelId, onClose: () => setPanelOpen(false) } : null}
        />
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

function Listing({
  driveId,
  library,
  view,
  changes,
  cheats,
  onCheats,
  onPictureChanged,
  panel
}: {
  driveId: string
  library: Library
  view: GamesView
  changes: ChangesView
  cheats: CheatsView
  onCheats: (game: Game) => void
  onPictureChanged: (message?: string) => void
  panel: { id: string; onClose: () => void } | null
}) {
  const { mode, text, consoles, region, regionSource, language, languageSource, setConsoles, setRegion, setLanguage, clearFilters } = view
  const adv = view.filters
  const gameNotes = useGameNotes(driveId)
  const deferredText = useDeferredValue(text)
  const filtering = deferredText.trim() !== '' || consoles.length > 0 || adv.active
  const preferId = useId()
  const languageId = useId()
  // Ids the advanced filters let through. Null when none is on. While they are being read, nothing is listed.
  const allowed = adv.active && adv.result ? adv.result.ids : null
  const names = useMemo(() => {
    const map = new Map<string, string>()
    for (const game of library.games) map.set(game.consoleFolder, game.consoleName)
    return map
  }, [library.games])

  const result = useMemo(
    () => searchGames(library.games, { text: deferredText, consoles, allowed, notes: gameNotes.notes }),
    [library.games, deferredText, consoles, allowed, gameNotes.notes]
  )
  // Games that match the search text alone, before the console filter. Used for the counts beside each console.
  const textMatch = useMemo(
    () => matchGames(library.games, { text: deferredText, allowed, notes: gameNotes.notes }),
    [library.games, deferredText, allowed, gameNotes.notes]
  )
  const textIds = textMatch.ids
  const copies = useDuplicateCopies(driveId, library.games, region, language, mode === 'duplicates', changes.selected)
  const [lastPlayed, setLastPlayed] = useState<Record<string, number>>({})
  useEffect(() => {
    let live = true
    window.studio
      .lastPlayedByGame(driveId)
      .then((times) => {
        if (live) setLastPlayed(times ?? {})
      })
      .catch(() => {
        if (live) setLastPlayed({})
      })
    return () => {
      live = false
    }
  }, [driveId])
  const groups = copies.groups
  // Byte-for-byte results belong to the groups they were run on. A new list of groups clears them.
  const [same, setSame] = useState<SameState | null>(null)
  useEffect(() => setSame(null), [groups])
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
          : textMatch.countsByConsole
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
  }, [mode, result, consoles, library.games, deferredText, groups, textIds, names, allowed])

  let line = ''
  if (mode === 'all') {
    line = filtering
      ? `${result.total.toLocaleString()} ${plural(result.total, 'game matches', 'games match')}`
      : `${result.total.toLocaleString()} ${plural(result.total, 'game', 'games')} on ${result.sections.length} ${plural(result.sections.length, 'console', 'consoles')}`
  } else if (visibleGroups.length > 0) {
    // One copy stays in each group: the one the person keeps, or the suggested one until they choose.
    const extra = visibleGroups.reduce((sum, group) => {
      const kept = copies.keptIdOf(group)
      return sum + group.copies.reduce((s, c) => (c.game.id === kept ? s : s + c.game.bytes), 0)
    }, 0)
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
  // Says what was searched for, so "no matches" tells the person why. With advanced filters, it names the one to loosen.
  const described = describeFilters(deferredText, consoles.map((f) => names.get(f) ?? f))
  const hint = adv.active ? adv.result?.hint ?? null : null
  const noMatch = (
    <div className="empty gf-empty">
      <p>{described ? `No games match ${described}.` : 'No games match.'}</p>
      {hint && (
        <p>
          Without ‘{hint.label}’ there {hint.count === 1 ? 'is 1' : `are ${hint.count.toLocaleString()}`}.
        </p>
      )}
      {clear}
    </div>
  )
  const visibleIds = useMemo(() => result.sections.flatMap((section) => section.games.map((game) => game.id)), [result])

  return (
    <LastPlayedContext.Provider value={lastPlayed}>
    <>
      <NoteAll driveId={driveId} onSaved={gameNotes.reload} />
      {mode === 'duplicates' && (
        <div className="dup-intro-row">
          <p className="muted dup-intro">Matched by name. Check before you set anything aside.</p>
          <CompareContents driveId={driveId} groups={groups} onResult={setSame} />
          {visibleGroups.length > 0 && (
            <button type="button" className="link" onClick={() => changes.selectExtras(visibleGroups.map((group) => ({ group, keptId: copies.keptIdOf(group) })))}>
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
              <label htmlFor={preferId}>Your region</label>
              <select id={preferId} value={region} onChange={(event) => setRegion(event.target.value)}>
                <option value="">Ask me</option>
                {REGIONS.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
              <button type="button" className="link" onClick={() => void copies.pick()}>
                {copies.listName ? `Checked against ${copies.listName}. Pick another list` : 'Check against a checksum list'}
              </button>
              <p className="muted small" aria-live="polite">
                {regionSource === 'computer'
                  ? `${region}, from this computer's settings. Change it here.`
                  : regionSource === 'chosen'
                    ? 'Your choice.'
                    : "This computer's country isn't one the app knows, so pick your region."}
              </p>
              <label htmlFor={languageId}>Your language</label>
              <select id={languageId} value={language} onChange={(event) => setLanguage(event.target.value)}>
                <option value="">No preference</option>
                {LANGUAGE_CHOICES.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
              <p className="muted small" aria-live="polite">
                {languageSource === 'computer'
                  ? `${language}, from this computer's settings. Change it here.`
                  : languageSource === 'chosen'
                    ? language === '' ? 'No preference.' : 'Your choice.'
                    : "This computer's language isn't one the app knows, so pick one or leave No preference."}
              </p>
              {copies.message && (
                <p className="warn-text small" role="alert">
                  {copies.message}
                </p>
              )}
            </div>
          )}
          <ConsoleFilter options={options} selected={consoles} names={names} onChange={setConsoles} />
        </div>
      </div>

      {panel && (
        <div id={panel.id}>
          <FilterPanel driveId={driveId} filters={adv} summary={adv.summary} names={names} onClose={panel.onClose} />
        </div>
      )}

      {adv.active && (
        <div className="gf-listing-top">
          <div className="gf-listing-row">
            <ActiveChips spec={adv.spec} names={names} onRemove={(key) => adv.setSpec(withoutCriterion(adv.spec, key))} />
            <button type="button" className="link" onClick={adv.clearAdvanced}>
              Clear all
            </button>
          </div>
          {adv.result && <CollectionFromFilter driveId={driveId} ids={visibleIds} />}
        </div>
      )}

      {adv.active && !adv.result ? (
        <FilterStatus filters={adv} />
      ) : mode === 'all' ? (
        result.total === 0 ? (
          noMatch
        ) : (
          <AllGames
            driveId={driveId}
            sections={result.sections}
            view={view}
            filtering={filtering}
            cheats={cheats}
            onCheats={onCheats}
            onPictureChanged={onPictureChanged}
          />
        )
      ) : groups.length === 0 ? (
        <p>No extra copies found.</p>
      ) : visibleGroups.length === 0 ? (
        noMatch
      ) : (
        <DuplicateList sections={dupSections} view={view} changes={changes} sameAs={same?.sameAs ?? null} copies={copies} onChanged={view.reload} />
      )}

      <LibraryNotes notes={library.notes} />
    </>
    </LastPlayedContext.Provider>
  )
}

/** Shows what the advanced filters are doing, instead of a list that could be half read. */
function FilterStatus({ filters }: { filters: GameFilters }) {
  const { read, matchError } = filters
  if (matchError) {
    return (
      <p className="callout problem" role="alert">
        {matchError}{' '}
        <button type="button" className="link" onClick={filters.retryRead}>
          Try again
        </button>
      </p>
    )
  }
  if (read.status === 'reading') {
    const pct = read.total > 0 ? Math.floor((read.done / read.total) * 100) : 0
    return (
      <div className="gf-listing-top" role="status">
        <p className="muted">
          Reading game details for these filters… {read.total > 0 ? `${pct}%` : ''}
        </p>
        <button type="button" className="link" onClick={filters.cancelRead}>
          Stop reading
        </button>
      </div>
    )
  }
  if (read.status === 'failed' || read.status === 'cancelled') {
    return (
      <p className="callout problem" role="alert">
        {read.status === 'cancelled' ? 'Reading was stopped. The list is not shown.' : "The game details couldn't be read. Your card wasn't changed."}{' '}
        <button type="button" className="link" onClick={filters.retryRead}>
          Read again
        </button>
      </p>
    )
  }
  return <p className="muted">Reading game details…</p>
}

function AllGames({
  driveId,
  sections,
  view,
  filtering,
  cheats,
  onCheats,
  onPictureChanged
}: {
  driveId: string
  sections: { folder: string; name: string; games: Game[] }[]
  view: GamesView
  filtering: boolean
  cheats: CheatsView
  onCheats: (game: Game) => void
  onPictureChanged: (message?: string) => void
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
            {/* Rows are drawn only for an open console. A closed one used to draw all its rows, hidden: 60 consoles, thousands of rows. */}
            <div id={controls} hidden={!open}>
              {open && (
                <>
              <ul className="rows">
                {shown.map((game) => {
                  const folder = subfolderOf(game)
                  const showName = differsFromTitle(game)
                  return (
                    <GameRow
                      key={game.id}
                      driveId={driveId}
                      game={game}
                      folder={folder}
                      showName={showName}
                      cheats={cheats}
                      onCheats={onCheats}
                      onPictureChanged={onPictureChanged}
                    />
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
                </>
              )}
            </div>
          </section>
        )
      })}
    </div>
  )
}

// True when the drag carries files (not text or a link from the page).
function carriesFiles(event: ReactDragEvent): boolean {
  return Array.from(event.dataTransfer.types).includes('Files')
}

/*
 * One game in the Games list. A picture file dropped on the row opens the same preview as "Change picture…" in
 * Artwork, with this game and this file chosen. Nothing is written until Save change. Outside a row nothing happens.
 */
function GameRow({
  driveId,
  game,
  folder,
  showName,
  cheats,
  onCheats,
  onPictureChanged
}: {
  driveId: string
  game: Game
  folder: string
  showName: boolean
  cheats: CheatsView
  onCheats: (game: Game) => void
  onPictureChanged: (message?: string) => void
}) {
  const lastPlayed = useContext(LastPlayedContext)
  const [over, setOver] = useState(false)
  const [dropped, setDropped] = useState<PickedPicture | null>(null)
  const openLayout = useContext(ButtonLayoutContext)
  const layoutStart = layoutStartFor(game)
  const [detailsOpen, setDetailsOpen] = useState(false)
  // Dragging over a row's children fires leave events too: counting keeps the frame steady.
  const depth = useRef(0)
  const open = over || dropped !== null || detailsOpen
  return (
    <li
      className={[open ? 'row-open' : '', over ? 'drop-over' : ''].filter(Boolean).join(' ') || undefined}
      onDragEnter={(event) => {
        if (!carriesFiles(event)) return
        event.preventDefault()
        depth.current += 1
        setOver(true)
      }}
      onDragOver={(event) => {
        if (!carriesFiles(event)) return
        event.preventDefault()
        event.dataTransfer.dropEffect = 'copy'
      }}
      onDragLeave={(event) => {
        if (!carriesFiles(event)) return
        depth.current = Math.max(0, depth.current - 1)
        if (depth.current === 0) setOver(false)
      }}
      onDrop={(event) => {
        if (!carriesFiles(event)) return
        event.preventDefault()
        // A picture on a row is not a games drop: the page's drop handler does not see it.
        event.stopPropagation()
        depth.current = 0
        setOver(false)
        // The file's path is read by the preload from this drop; only the card and the game are sent.
        void window.studio.dropArtPicture(driveId, game.id).then((picked) => {
          if (picked) setDropped(picked)
        })
      }}
    >
      <div>
        <span className="row-name">{game.title}</span>
        <span className="muted small block">
          {[folder ? `in ${folder}` : null, factsLine(game, { lastPlayed: lastPlayed[game.id] ?? null }), showName ? game.fileName : null].filter(Boolean).join(' · ')}
        </span>
        <TestThisGame driveId={driveId} game={game} />
      </div>
      <span className="row-side">
        <button type="button" className="link small" aria-expanded={detailsOpen} aria-label={`Details of ${game.title}`} onClick={() => setDetailsOpen(!detailsOpen)}>
          {detailsOpen ? 'Hide details' : 'Details'}
        </button>
        {cheats.supports(game.consoleFolder) && (
          <button type="button" className="link small" data-cheats={game.id} aria-label={`Cheats for ${game.title}`} onClick={() => onCheats(game)}>
            Cheats
          </button>
        )}
        {openLayout && layoutStart && (
          <button type="button" className="link small" data-layout={game.id} aria-label={`Button layout for ${game.title}`} onClick={() => openLayout(layoutStart)}>
            Button layout
          </button>
        )}
      </span>
      {detailsOpen && (
        <div className="row-drop">
          <GameFacts driveId={driveId} game={game} />
        </div>
      )}
      {(over || dropped) && (
        <div className="row-drop">
          {over && <p className="small muted">Drop one picture here to change this game&rsquo;s picture.</p>}
          {dropped && (
            <PictureChange
              driveId={driveId}
              game={game}
              onChanged={onPictureChanged}
              quiet={false}
              canCrop={false}
              dropped={dropped}
              onClose={() => setDropped(null)}
            />
          )}
        </div>
      )}
    </li>
  )
}

/** The save line of one group: where its save can move, or the question when both copies have one. Changes only through the preview. */
function DuplicateSaveLine({
  group,
  copies,
  onChanged
}: {
  group: DuplicateGroup
  copies: ReturnType<typeof useDuplicateCopies>
  onChanged: () => void
}) {
  const keptId = copies.keptIdOf(group)
  const shown = keptId ? copies.lines.get(keptId) : undefined
  const [busy, setBusy] = useState(false)
  if (!shown || !keptId) return null
  const line = shown.line
  if (line.kind === 'both') {
    return (
      <div className="save-line small">
        <p>Both copies have a save. A save is not moved when its copy is set aside, so each stays with its own copy.</p>
        <ul className="muted">
          {line.items.map((item) => (
            <li key={`${item.copy}:${item.name}`}>
              {item.copy === 'kept' ? 'Kept copy' : 'Other copy'}: {item.name},{' '}
              {item.modifiedMs === null ? 'date not known' : new Date(item.modifiedMs).toLocaleDateString('en-GB')}
            </li>
          ))}
        </ul>
      </div>
    )
  }
  const move = line.moves[0]
  return (
    <div className="save-line small">
      <p>
        The save can move next to the kept copy: <span className="figure">{move?.from ?? 'save'}</span> becomes{' '}
        <span className="figure">{move?.to ?? 'save'}</span>.
      </p>
      <p>
        <button className="outline"
          type="button"
          disabled={busy}
          onClick={async () => {
            setBusy(true)
            const problem = await copies.applyMove(keptId)
            setBusy(false)
            if (problem) copies.setMessage(problem)
            else onChanged()
          }}
        >
          Set the ticked copies aside with their save
        </button>
      </p>
    </div>
  )
}

function DuplicateList({
  sections,
  view,
  changes,
  sameAs,
  copies,
  onChanged
}: {
  sections: { folder: string; name: string; groups: DuplicateGroup[] }[]
  view: GamesView
  changes: ChangesView
  sameAs: Map<string, string> | null
  copies: ReturnType<typeof useDuplicateCopies>
  onChanged: () => void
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
              {shown.map((group, index) => {
                const keptId = copies.keptIdOf(group)
                const suggested = group.copies.find((c) => c.suggestedKeep)?.game.id ?? null
                const groupName = `keep-${index}-${group.title}`
                return (
                <div className="dup-group" key={`${index}-${group.title}`} role="group" aria-label={group.title}>
                  <p className={keptId && keptId === suggested ? 'muted small keep-reason' : 'small keep-reason'}>
                    {keptId === null ? (
                      <span className="accent">Choose the copy to keep.</span>
                    ) : keptId === suggested ? (
                      <span className="muted">{group.keepReason}</span>
                    ) : (
                      <span className="muted">You chose the copy to keep. Tick the others to set them aside.</span>
                    )}
                    {keptId === null && <span className="muted"> {group.keepReason}</span>}
                  </p>
                  <DuplicateSaveLine group={group} copies={copies} onChanged={onChanged} />
                  <ul className="copies" role="radiogroup" aria-label={`Copy to keep: ${group.title}`}>
                    {/* The suggested copy comes first, in normal text. The others are muted. */}
                    {[...group.copies]
                      .sort((a, b) => Number(b.game.id === keptId) - Number(a.game.id === keptId))
                      .map((copy) => {
                        const folder = subfolderOf(copy.game)
                        const isKept = copy.game.id === keptId
                        const ticked = changes.selected.has(copy.game.id)
                        const details = [
                          folder ? `in ${folder}` : null,
                          copy.region ?? 'Region unknown',
                          formatSize(copy.game.bytes),
                          copy.game.hasSave && !ticked ? 'Has a save' : null,
                          sameAs?.has(copy.game.id) ? `Same file as ${sameAs.get(copy.game.id)}` : null,
                          copies.matched.has(copy.game.id) ? 'Matches your checksum list' : null,
                          copies.notCompared.get(copy.game.id) ?? null
                        ]
                        return (
                          <li key={copy.game.id} className={isKept ? 'copy keep' : 'copy'}>
                            <label className="keep-pick small">
                              <input
                                type="radio"
                                name={groupName}
                                checked={isKept}
                                aria-label={`Keep ${copy.game.fileName}`}
                                onChange={() => {
                                  copies.chooseKeep(group, copy.game.id)
                                  changes.unselect([copy.game.id])
                                }}
                              />{' '}
                              Keep
                            </label>
                            <input
                              type="checkbox"
                              className="pick"
                              checked={ticked}
                              disabled={isKept || keptId === null}
                              title={keptId === null ? 'Choose the copy to keep first' : isKept ? 'The copy to keep stays' : undefined}
                              aria-label={`Set aside ${copy.game.fileName}`}
                              onChange={() => changes.toggle(copy.game.id, keptId)}
                            />
                            <div className="copy-main">
                              <span className="copy-name">{copy.game.fileName}</span>
                              <span className="muted small block">{details.filter(Boolean).join(' · ')}</span>
                            </div>
                            <span className="copy-side">
                              {ticked && copy.game.hasSave && <span className="warn-text small figure">Has a save</span>}
                              {isKept && <span className="accent small figure">{copy.game.id === suggested ? 'Suggested to keep' : 'Keep'}</span>}
                            </span>
                          </li>
                        )
                      })}
                  </ul>
                </div>
                )
              })}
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

