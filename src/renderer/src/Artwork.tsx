import { useCallback, useDeferredValue, useEffect, useId, useMemo, useRef, useState } from 'react'
import { searchGames } from '../../core/search'
import type { ArtEntry, ArtImage, ArtReport, ArtStatus, Game, Library } from '../../core/types'
import { ConsoleFilter, ConsoleHeading, LibraryNotes, plural, ROW_LIMIT } from './ListParts'
import type { ArtFilter, ArtworkView } from './useArtwork'
import type { GamesView } from './useGames'
import { PictureChange } from './ArtPictureChange'

const FILTERS: { id: ArtFilter; label: string }[] = [
  { id: 'needs', label: 'Needs a picture' },
  { id: 'missing', label: 'No picture' },
  { id: 'placeholder', label: 'Stand-in picture' },
  { id: 'unchecked', label: "Couldn't check" },
  { id: 'all', label: 'All games' }
]

function matches(filter: ArtFilter, status: ArtStatus): boolean {
  switch (filter) {
    case 'needs':
      return status !== 'ok' && status !== 'unchecked'
    case 'missing':
      return status === 'missing' || status === 'file-missing'
    case 'placeholder':
      return status === 'placeholder'
    case 'unchecked':
      return status === 'unchecked'
    case 'all':
      return true
  }
}

function emptyText(filter: ArtFilter): string {
  switch (filter) {
    case 'needs':
      return 'Every game has its own picture.'
    case 'missing':
      return 'No games are missing a picture.'
    case 'placeholder':
      return 'No games use a stand-in picture.'
    case 'unchecked':
      return 'Every picture could be checked.'
    case 'all':
      return 'No games to show.'
  }
}

/** The line under a game's title. Nothing is shown when its picture is fine. */
function noteFor(entry: ArtEntry): string | null {
  switch (entry.status) {
    case 'missing':
      return 'No picture'
    case 'file-missing':
      return 'Picture file is missing'
    case 'unchecked':
      return "Couldn't check this picture. It is not counted as missing."
    case 'placeholder': {
      // sharedBy counts this game too, so the others are one fewer.
      const others = Math.max(0, (entry.sharedBy ?? 1) - 1)
      return others > 0 ? `Same picture as ${others.toLocaleString()} other ${plural(others, 'game', 'games')}` : 'Same picture as other games'
    }
    case 'ok':
      return null
  }
}

function resultLine(filter: ArtFilter, count: number, total: number): string {
  const of = `${count.toLocaleString()} of ${total.toLocaleString()}`
  switch (filter) {
    case 'needs':
      return `${of} games need a picture`
    case 'missing':
      return `${of} games are missing a picture`
    case 'placeholder':
      return `${of} games use a stand-in picture`
    case 'unchecked':
      return `${of} games couldn't be checked`
    case 'all':
      return `${total.toLocaleString()} ${plural(total, 'game', 'games')}`
  }
}

/** A picture is loaded only once its box is near the screen. The address it needs is read when it is first shown. */
function useLazyPicture(load: (() => Promise<ArtImage | null>) | null, key: string | null) {
  const [node, setNode] = useState<HTMLElement | null>(null)
  const [visibleKey, setVisibleKey] = useState<string | null>(null)
  const [result, setResult] = useState<{ key: string; url: string | null } | null>(null)
  const loadRef = useRef(load)
  useEffect(() => {
    loadRef.current = load
  }, [load])

  useEffect(() => {
    if (!node || !key || !loadRef.current) return
    if (typeof IntersectionObserver === 'undefined') {
      setVisibleKey(key)
      return
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return
        observer.disconnect()
        setVisibleKey(key)
      },
      { rootMargin: '200px' }
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [node, key])

  useEffect(() => {
    if (!key || visibleKey !== key) return
    const fetchPicture = loadRef.current
    if (!fetchPicture) return
    let live = true
    let url: string | null = null
    fetchPicture().then(
      (image) => {
        if (!live) return
        if (image) {
          url = URL.createObjectURL(new Blob([image.data as BlobPart], { type: image.type }))
          setResult({ key, url })
        } else {
          setResult({ key, url: null })
        }
      },
      () => {
        if (live) setResult({ key, url: null })
      }
    )
    return () => {
      // Once the picture is no longer on screen, its address is released. Late answers are dropped.
      live = false
      if (url) URL.revokeObjectURL(url)
    }
  }, [key, visibleKey])

  const current = result?.key === key ? result : null
  return { setNode, url: current?.url ?? null, empty: current !== null && current.url === null }
}

function PictureBox({
  setNode,
  url,
  none,
  alt
}: {
  setNode: (node: HTMLElement | null) => void
  url: string | null
  none: boolean
  alt: string
}) {
  return (
    <div className="art-box" ref={setNode}>
      {url ? <img src={url} alt={alt} /> : none ? <span className="muted small">None</span> : null}
    </div>
  )
}

function CardPicture({ driveId, game, entry }: { driveId: string; game: Game; entry: ArtEntry }) {
  const loadable = entry.status === 'ok' || entry.status === 'placeholder'
  const load = useCallback(() => window.studio.artImage(driveId, game.id), [driveId, game.id])
  const picture = useLazyPicture(loadable ? load : null, loadable ? `card|${driveId}|${game.id}` : null)
  return (
    <PictureBox
      setNode={picture.setNode}
      url={picture.url}
      none={!loadable || picture.empty}
      alt={`Picture on the card for ${game.title}`}
    />
  )
}

function GameplayPicture({ driveId, game, entry }: { driveId: string; game: Game; entry: ArtEntry }) {
  const reference = entry.reference
  const load = useCallback(() => window.studio.referenceImage(driveId, game.id), [driveId, game.id])
  const picture = useLazyPicture(
    reference ? load : null,
    reference ? `ref|${driveId}|${game.id}|${reference.url}` : null
  )
  return (
    <PictureBox
      setNode={picture.setNode}
      url={picture.url}
      none={!reference || picture.empty}
      alt={`Gameplay picture for ${game.title}`}
    />
  )
}

function ArtRow({
  driveId,
  game,
  entry,
  pictures,
  onChanged
}: {
  driveId: string
  game: Game
  entry: ArtEntry
  pictures: boolean
  onChanged: (message: string) => void
}) {
  const note = noteFor(entry)
  const reference = entry.reference
  return (
    <li className="art-row">
      <div className="art-pics">
        <div className="art-pic" data-caption="On your card">
          <CardPicture driveId={driveId} game={game} entry={entry} />
        </div>
        {pictures && (
          <div className="art-pic" data-caption="Gameplay">
            <GameplayPicture driveId={driveId} game={game} entry={entry} />
          </div>
        )}
      </div>
      <div className="art-text">
        <span className="row-name">{game.title}</span>
        {note && <span className="muted small block">{note}</span>}
      </div>
      <div className="art-side">
        {reference ? (
          <>
            <button type="button" className="link" onClick={() => void window.studio.openReference(driveId, game.id)}>
              Open picture
            </button>
            {!reference.exact && <span className="muted small">Closest match: {reference.name}</span>}
          </>
        ) : (
          <span className="muted small">No match in the list</span>
        )}
      </div>
      <PictureChange
        driveId={driveId}
        game={game}
        onChanged={onChanged}
        quiet={entry.status === 'ok'}
        canCrop={entry.status === 'ok' || entry.status === 'placeholder'}
      />
    </li>
  )
}

interface ArtworkTabProps {
  driveId: string
  view: GamesView
  art: ArtworkView
  library: Library
}

export function ArtworkTab({ driveId, view, art, library }: ArtworkTabProps) {
  const { check, ensureChecked } = art

  useEffect(() => {
    ensureChecked()
  }, [ensureChecked])

  return (
    <>
      <p className="muted art-intro">
        Finds games with no picture, or with the same stand-in picture as other games. Nothing on your card is changed.
      </p>
      {art.notice && (
        <p className="callout small art-notice" role="status">
          {art.notice}
        </p>
      )}
      {check?.status === 'ready' ? (
        <ArtworkList driveId={driveId} view={view} art={art} library={library} report={check.report} />
      ) : check?.status === 'error' ? (
        <div className="callout problem" role="alert">
          <p>Couldn't check the pictures on this card. Your card wasn't changed.</p>
          <p>
            <button type="button" className="link" onClick={ensureChecked}>
              Try again
            </button>
          </p>
        </div>
      ) : (
        <div className="art-checking">
          <p>
            Checking pictures…
            {check?.status === 'checking' && check.total > 0 && (
              <>
                {' '}
                {check.done.toLocaleString()} of {check.total.toLocaleString()}
              </>
            )}
          </p>
          {check?.status === 'checking' && check.total > 0 && <progress max={check.total} value={check.done} />}
        </div>
      )}
    </>
  )
}

function ArtworkList({
  driveId,
  view,
  art,
  library,
  report
}: {
  driveId: string
  view: GamesView
  art: ArtworkView
  library: Library
  report: ArtReport
}) {
  const { text, consoles, setConsoles, clearFilters } = view
  const { filter, setFilter, pictures, setPictures, toggled, showAll, setToggled, setShowAll } = art
  const deferredText = useDeferredValue(text)
  const filtering = deferredText.trim() !== '' || consoles.length > 0
  const filterId = useId()
  const optionId = useId()

  const entries = useMemo(() => new Map(report.entries.map((entry) => [entry.gameId, entry])), [report])
  const names = useMemo(() => {
    const map = new Map<string, string>()
    for (const game of library.games) map.set(game.consoleFolder, game.consoleName)
    return map
  }, [library.games])

  // Games whose picture fits the chosen status. Search and consoles narrow this further.
  const candidates = useMemo(
    () =>
      library.games.filter((game) => {
        const entry = entries.get(game.id)
        return entry !== undefined && matches(filter, entry.status)
      }),
    [library.games, entries, filter]
  )
  const base = useMemo(() => searchGames(candidates, { text: deferredText, consoles: [] }), [candidates, deferredText])
  const shown = useMemo(
    () => (consoles.length === 0 ? base : searchGames(candidates, { text: deferredText, consoles })),
    [base, candidates, consoles, deferredText]
  )
  const options = useMemo(
    () => base.countsByConsole.filter((c) => c.games > 0 || consoles.includes(c.folder)),
    [base, consoles]
  )

  const total = library.games.length
  // Pictures that couldn't be checked. Shown apart: they are never counted as missing.
  const unchecked = useMemo(() => report.entries.filter((e) => e.status === 'unchecked').length, [report])
  const line = filtering
    ? `${shown.total.toLocaleString()} ${plural(shown.total, 'game matches', 'games match')}`
    : resultLine(filter, candidates.length, total)

  const clear = (
    <button type="button" className="link" onClick={clearFilters}>
      Clear search and filters
    </button>
  )

  return (
    <>
      <div className="toolbar">
        <div className="toolbar-main">
          <p className="muted result-line">{line}</p>
          {unchecked > 0 && filter !== 'unchecked' && (
            <p className="muted small result-line">
              {unchecked.toLocaleString()} {plural(unchecked, 'picture', 'pictures')} couldn't be checked. They are not counted as missing.
            </p>
          )}
        </div>
        <div className="toolbar-tools">
          <div className="prefer">
            <label htmlFor={filterId}>Show</label>
            <select id={filterId} value={filter} onChange={(event) => setFilter(event.target.value as ArtFilter)}>
              {FILTERS.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
            </select>
          </div>
          <ConsoleFilter options={options} selected={consoles} names={names} onChange={setConsoles} />
        </div>
      </div>

      <div className="art-option">
        <label className="check" htmlFor={optionId}>
          <input id={optionId} type="checkbox" checked={pictures} onChange={(event) => setPictures(event.target.checked)} />
          <span>Show gameplay pictures from the internet</span>
        </label>
        <p className="muted small">
          Loads pictures from the Libretro collection on GitHub, which can see which games are requested.
        </p>
      </div>

      {candidates.length === 0 ? (
        <p>{emptyText(filter)}</p>
      ) : shown.total === 0 ? (
        <div className="empty">
          <p>No games match.</p>
          {clear}
        </div>
      ) : (
        <div className="games-list art-list">
          <div className="art-cols" aria-hidden="true">
            <div className="art-pics">
              <span className="art-cap">On your card</span>
              {pictures && <span className="art-cap">Gameplay</span>}
            </div>
          </div>
          {shown.sections.map((section) => {
            const open = toggled[section.folder] ?? true
            const expanded = showAll[section.folder] === true
            const rows = expanded ? section.games : section.games.slice(0, ROW_LIMIT)
            const controls = `art-${section.folder.replace(/[^a-zA-Z0-9_-]/g, '_')}`
            return (
              <section key={section.folder} className="console-section">
                <ConsoleHeading
                  name={section.name}
                  count={section.games.length}
                  open={open}
                  controls={controls}
                  onToggle={(next) => setToggled(section.folder, next)}
                />
                <div id={controls} hidden={!open}>
                  <ul className="art-rows">
                    {rows.map((game) => (
                      <ArtRow
                        key={game.id}
                        driveId={driveId}
                        game={game}
                        entry={entries.get(game.id)!}
                        pictures={pictures}
                        onChanged={art.refresh}
                      />
                    ))}
                  </ul>
                  {!expanded && section.games.length > ROW_LIMIT && (
                    <p className="show-all">
                      <button type="button" className="link" onClick={() => setShowAll(section.folder)}>
                        Show all {section.games.length.toLocaleString()}
                      </button>
                    </p>
                  )}
                </div>
              </section>
            )
          })}
        </div>
      )}

      <LibraryNotes notes={library.notes} />
      {report.notes.map((note) => (
        <p className="muted note" key={note}>
          {note}
        </p>
      ))}
      {report.withoutList.length > 0 && (
        <p className="muted note">No gameplay list yet for: {report.withoutList.join(', ')}.</p>
      )}
      <p className="muted note">Adding pictures to the card isn't available yet.</p>
    </>
  )
}
