import { useEffect, useMemo, useState } from 'react'
import { indieTestersOpen } from '../../core/indie-games'
import { LIBRARY_REPO } from '../../core/library-address'
import type { LibraryRow } from '../../core/shared-library'
import type { MineLine } from '../../preload/library-api'
import { matchesText } from '../../core/search'
import { formatSize } from './format'
import { VIRUS_NOTICE, openedPanelFor, type ShareState } from './SaveShare'
import './library-page.css'

/*
 * The shared saves page, in the Saves tab. It goes online only when opened or when Refresh is pressed. Everything it
 * shows is plain text from the library: no links, no paths. Taking a save opens the same preview as a shared file.
 */

const DAY = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })

function dayText(day: string): string {
  const parsed = new Date(`${day}T12:00:00`)
  return Number.isNaN(parsed.getTime()) ? day : DAY.format(parsed)
}

/**
 * "Indie tester" (#302). Off, and disabled, while the library's address is empty. Nothing is saved yet: the switch
 * only shows the state, so a tester can't sign up before the library is open.
 */
function IndieTesterSwitch() {
  const open = indieTestersOpen(LIBRARY_REPO)
  return (
    <div className="indie-tester">
      <h3>Indie tester</h3>
      <p className="muted">
        Play new open-source games before they are listed, and say what you found. You need a GitHub account older than 90 days.
        Leaving is one press.
      </p>
      <label className="indie-tester-switch">
        <input type="checkbox" role="switch" checked={false} disabled={!open} onChange={() => undefined} aria-describedby="indie-tester-note" />{' '}
        Become an indie tester
      </label>
      <p className="muted" id="indie-tester-note">{open ? 'Off.' : 'Not open yet: the library is not set up, so this stays off.'}</p>
    </div>
  )
}

export function LibraryPage({ driveId, share, onClose }: { driveId: string; share: ShareState; onClose: () => void }) {
  const [state, setState] = useState<{ kind: 'loading' } | { kind: 'error'; text: string } | { kind: 'list'; rows: LibraryRow[]; note: string }>({ kind: 'loading' })
  const [query, setQuery] = useState('')
  const [mine, setMine] = useState<{ setAside: boolean; lines: MineLine[] } | null>(null)
  const [confirmForget, setConfirmForget] = useState(false)
  const [message, setMessage] = useState<string | null>(null)

  // Opening the page is the one time it goes online by itself: the person asked for the page.
  useEffect(() => {
    void refresh()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const refresh = async () => {
    setState({ kind: 'loading' })
    setMessage(null)
    const reply = await window.studio.libraryLoad()
    if (reply.ok) setState({ kind: 'list', rows: reply.rows, note: reply.skipped > 0 ? `${reply.skipped} entries could not be read and are not shown.` : '' })
    else setState({ kind: 'error', text: reply.text })
    setMine(await window.studio.libraryMine())
  }

  const visible = useMemo(() => {
    if (state.kind !== 'list') return []
    return state.rows.filter((r) => matchesText([r.consoleName, r.game, r.emulator, r.progress, r.date], query))
  }, [state, query])

  const take = async (row: LibraryRow) => {
    setMessage(null)
    const reply = await window.studio.libraryTake(row.id, driveId)
    if (!reply.ok) return setMessage(reply.reason)
    share.setPanel(() => openedPanelFor(reply.view))
  }

  const report = async (row: LibraryRow) => {
    const reply = await window.studio.libraryReport(row.id)
    setMessage(reply.ok ? 'The report form opened in your browser. Nothing was sent by this app.' : 'Reporting is not open yet.')
  }

  const forget = async () => {
    await window.studio.libraryForget()
    setConfirmForget(false)
    setMine(await window.studio.libraryMine())
  }

  return (
    <section className="section library-page" aria-labelledby="library-title">
      <h2 id="library-title">Shared saves library</h2>
      <p className="muted">This page goes online only when you open it or press Refresh. Nothing is sent from this app.</p>
      <p className="muted">{VIRUS_NOTICE}</p>
      <IndieTesterSwitch />
      <p className="share-buttons">
        <button className="outline" onClick={() => void refresh()} disabled={state.kind === 'loading'}>
          {state.kind === 'loading' ? 'Looking…' : 'Refresh'}
        </button>{' '}
        <button className="link" onClick={onClose}>
          Close
        </button>
      </p>

      {state.kind === 'loading' && <p className="muted">Looking at the library…</p>}
      {state.kind === 'error' && <p className="callout">{state.text}</p>}

      {state.kind === 'list' && (
        <>
          <label className="library-search">
            <span>Search by text</span>
            <input type="search" value={query} maxLength={200} onChange={(event) => setQuery(event.target.value)} />
          </label>
          {state.note && <p className="muted">{state.note}</p>}
          {visible.length === 0 ? (
            <p className="muted">{state.rows.length === 0 ? 'Nothing is in the library yet.' : 'Nothing matches. Try fewer words.'}</p>
          ) : (
            <ul className="library-list">
              {visible.map((row) => (
                <li key={row.id} className="library-row">
                  <p className="library-game">{row.game}</p>
                  <p className="muted">
                    {row.consoleName} · {row.emulator || 'Made with: not written'} · {row.progress || 'Progress not written'}
                  </p>
                  <p className="muted">
                    {formatSize(row.bytes)} · added {dayText(row.date)}
                  </p>
                  <p className="share-buttons">
                    <button className="outline" disabled={share.busy} onClick={() => void take(row)}>
                      Take this save…
                    </button>{' '}
                    <button className="link" onClick={() => void report(row)}>
                      Report this save
                    </button>
                  </p>
                </li>
              ))}
            </ul>
          )}
        </>
      )}

      {message && <p className="callout">{message}</p>}

      <h3>My submissions</h3>
      <p className="muted">What this computer sent, kept here only. Each status is looked up when this page opens.</p>
      {mine?.setAside && <p className="callout">The list could not be read, so it was set aside and a new one starts.</p>}
      {mine && mine.lines.length === 0 && <p className="muted">Nothing sent from this computer yet.</p>}
      {mine && mine.lines.length > 0 && (
        <ul className="library-list">
          {mine.lines.map((line) => (
            <li key={line.sent.file} className="library-row">
              <p className="library-game">{line.sent.game}</p>
              <p className="muted">
                {line.sent.console} · sent {dayText(line.sent.day)}
                {line.sent.issue ? ` · issue ${line.sent.issue}` : ''}
              </p>
              <p>{line.text}</p>
            </li>
          ))}
        </ul>
      )}
      {mine && mine.lines.length > 0 && !confirmForget && (
        <p className="share-buttons">
          <button className="link" onClick={() => setConfirmForget(true)}>
            Forget this list
          </button>
        </p>
      )}
      {confirmForget && (
        <div className="share-panel" role="alertdialog" aria-labelledby="forget-title">
          <p id="forget-title">Forget this list? It is removed from this computer. Nothing on the card or in the library changes.</p>
          <p className="share-buttons">
            <button onClick={() => void forget()}>Forget this list</button>{' '}
            <button className="outline" onClick={() => setConfirmForget(false)}>
              Keep it
            </button>
          </p>
        </div>
      )}
    </section>
  )
}
