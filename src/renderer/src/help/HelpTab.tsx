import { useEffect, useRef, useState, type RefObject } from 'react'
import { atoZ, linkedFrom, searchHelp, topicsByKind } from '../../../core/help-search'
import { inlineParts } from '../../../core/help'
import type { HelpEntry } from '../../../core/help'
import { entryById, helpEntries, helpProblems } from './entries'
import { canOpenPage } from './tool-ids'
import './help.css'

/** What was typed and where the list was scrolled. Kept while the app runs, so a closed and reopened Help keeps them. */
const memory: { query: string; scroll: number } = { query: '', scroll: 0 }

interface HelpTabProps {
  /** An entry to open at once (set when a word or error asks for one). */
  startId: string | null
  /** False when no card is open: "Open this page" then waits for a card. */
  hasCard: boolean
  /** Leaves Help. The app shows what was there before. */
  onClose: () => void
  /** Opens a page of the app. Called only when canOpenPage says it can. */
  onOpenPage: (page: string) => void
}

/**
 * The Help dictionary (issue #361). Works with no card and no internet: a search, topics, an A to Z, and one page per
 * entry. Escape goes back one step, and closes Help from the list.
 */
export function HelpTab({ startId, hasCard, onClose, onOpenPage }: HelpTabProps) {
  const [query, setQuery] = useState(memory.query)
  const [viewId, setViewId] = useState<string | null>(startId)
  const rootRef = useRef<HTMLElement>(null)
  const headRef = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    if (startId !== null) setViewId(startId)
  }, [startId])
  useEffect(() => {
    memory.query = query
  }, [query])
  // Coming back to the list puts the scroll where it was; a new entry starts at its heading.
  useEffect(() => {
    if (viewId === null) {
      window.scrollTo(0, memory.scroll)
      document.getElementById('help-search')?.focus()
    } else {
      headRef.current?.focus()
    }
  }, [viewId])
  useEffect(() => {
    const save = () => {
      memory.scroll = window.scrollY
    }
    window.addEventListener('scroll', save, { passive: true })
    return () => window.removeEventListener('scroll', save)
  }, [])

  // Escape works wherever the focus is. It is caught before the page sees it, so the Tools tab underneath does not
  // also leave a tool that is open.
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      if (viewId !== null) setViewId(null)
      else onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [viewId, onClose])

  if (helpProblems.length > 0) {
    return (
      <section className="help-screen" ref={rootRef}>
        <h1 ref={headRef} tabIndex={-1}>Help</h1>
        <p className="callout problem" role="alert">
          The help texts could not be read, so none are shown. Nothing on the card was changed.
        </p>
        <ul>
          {helpProblems.map((problem) => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
        <p>
          <button type="button" className="link" onClick={onClose}>
            Close help
          </button>
        </p>
      </section>
    )
  }

  const entry = viewId !== null ? entryById(viewId) : null
  if (entry) {
    return (
      <EntryView
        entry={entry}
        hasCard={hasCard}
        headRef={headRef}
        rootRef={rootRef}
       
        onBack={() => setViewId(null)}
        onOpen={(id) => setViewId(id)}
        onOpenPage={onOpenPage}
      />
    )
  }

  const hits = query.trim() ? searchHelp(helpEntries, query) : []
  return (
    <section className="help-screen" ref={rootRef} aria-labelledby="help-title">
      <div>
        <h1 id="help-title" ref={headRef} tabIndex={-1}>
          Help
        </h1>
        <p className="muted">Plain words. Works without the internet. Press Escape to go back.</p>
      </div>

      <div>
        <label htmlFor="help-search">Search help</label>
        <input
          id="help-search"
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="For example: black screen, memory card"
          autoComplete="off"
          spellCheck={false}
        />
      </div>

      {query.trim() ? (
        <section aria-live="polite" aria-label="Results">
          <h2>{hits.length === 0 ? 'Nothing matched.' : `${hits.length} ${hits.length === 1 ? 'result' : 'results'}`}</h2>
          {hits.length === 0 && <p>Try a shorter word, or look at the topics below.</p>}
          <ul className="help-list">
            {hits.map(({ entry: hit }) => (
              <li key={hit.id}>
                <EntryButton entry={hit} onOpen={setViewId} />
              </li>
            ))}
          </ul>
        </section>
      ) : (
        <>
          {topicsByKind(helpEntries).map((topic) => (
            <section key={topic.kind} aria-labelledby={`help-${topic.kind}`}>
              <h2 id={`help-${topic.kind}`}>{topic.title}</h2>
              {topic.entries.length === 0 ? (
                <p className="muted">Nothing here yet.</p>
              ) : (
                <ul className="help-list">
                  {topic.entries.map((item) => (
                    <li key={item.id}>
                      <EntryButton entry={item} onOpen={setViewId} />
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ))}
          <section aria-labelledby="help-az">
            <h2 id="help-az">A to Z</h2>
            <nav aria-label="A to Z" className="help-letters">
              {atoZ(helpEntries).map((group) => (
                <a key={group.letter} href={`#help-letter-${group.letter}`}>
                  {group.letter}
                </a>
              ))}
            </nav>
            {atoZ(helpEntries).map((group) => (
              <section key={group.letter} id={`help-letter-${group.letter}`} aria-label={group.letter}>
                <h3>{group.letter}</h3>
                <ul className="help-list">
                  {group.entries.map((item) => (
                    <li key={item.id}>
                      <EntryButton entry={item} onOpen={setViewId} />
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </section>
        </>
      )}

      <p>
        <button type="button" className="link" onClick={onClose}>
          Close help
        </button>
      </p>
    </section>
  )
}

/** Text with [[entry-id]] shown as a link to that entry. The reader has checked every id exists. */
function Inline({ text, onOpen }: { text: string; onOpen: (id: string) => void }) {
  return (
    <>
      {inlineParts(text).map((part, index) =>
        'id' in part ? (
          <button key={index} type="button" className="link" onClick={() => onOpen(part.id)}>
            {entryById(part.id)?.title ?? part.id}
          </button>
        ) : (
          <span key={index}>{part.text}</span>
        )
      )}
    </>
  )
}

function EntryButton({ entry, onOpen }: { entry: HelpEntry; onOpen: (id: string) => void }) {
  return (
    <button type="button" className="link" onClick={() => onOpen(entry.id)}>
      {entry.title}
    </button>
  )
}

function EntryView({
  entry,
  hasCard,
  headRef,
  rootRef,
  onBack,
  onOpen,
  onOpenPage
}: {
  entry: HelpEntry
  hasCard: boolean
  headRef: RefObject<HTMLHeadingElement | null>
  rootRef: RefObject<HTMLElement | null>
  onBack: () => void
  onOpen: (id: string) => void
  onOpenPage: (page: string) => void
}) {
  const where = entry.where
  const canOpen = where !== null && canOpenPage(where)
  const related = [...entry.links, ...linkedFrom(helpEntries, entry.id).map((e) => e.id)].filter(
    (id, index, all) => all.indexOf(id) === index && id !== entry.id
  )
  return (
    <section className="help-screen" ref={rootRef} aria-labelledby="help-entry-title">
      <p>
        <button type="button" className="link" onClick={onBack}>
          Back to Help
        </button>
      </p>
      <article className="help-body">
        <h1 id="help-entry-title" ref={headRef} tabIndex={-1}>
          {entry.title}
        </h1>
        <p>{entry.short}</p>
        {entry.also.length > 0 && <p className="muted">Also called: {entry.also.join(', ')}</p>}
        {entry.body.map((block, index) =>
          block.type === 'p' ? (
            <p key={index}>
              <Inline text={block.text} onOpen={onOpen} />
            </p>
          ) : (
            <ul key={index}>
              {block.items.map((item) => (
                <li key={item}>
                  <Inline text={item} onOpen={onOpen} />
                </li>
              ))}
            </ul>
          )
        )}
        {entry.tried === 'no' && <p className="muted">Not tried on a real handheld yet.</p>}
      </article>

      {where !== null && (
        <section aria-label="Where in the app">
          {canOpen ? (
            <p>
              <button type="button" className="primary" disabled={!hasCard} onClick={() => onOpenPage(where)}>
                Open this page in the app
              </button>
              {!hasCard && <span className="muted"> Plug in a card to open it.</span>}
            </p>
          ) : (
            <p className="muted">This page is not in the app yet.</p>
          )}
        </section>
      )}

      {related.length > 0 && (
        <section aria-label="Related">
          <h2>Related</h2>
          <ul className="help-list">
            {related.map((id) => {
              const other = entryById(id)
              return other ? (
                <li key={id}>
                  <button type="button" className="link" onClick={() => onOpen(id)}>
                    {other.title}
                  </button>
                </li>
              ) : null
            })}
          </ul>
        </section>
      )}

      {entry.outside.length > 0 && (
        <section aria-label="Outside the app">
          <h2>Outside the app</h2>
          <p className="muted">These open in your browser when you press them. They are not part of the app.</p>
          <ul className="help-list">
            {entry.outside.map((link) => (
              <li key={link.url}>
                <button type="button" className="link" onClick={() => void window.studio.openHelpLink(link.url)}>
                  {link.label}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

    </section>
  )
}
