import { useEffect, useState } from 'react'
import { LIBRARY_REPO } from '../../core/library-address'
import { indieTestersOpen } from '../../core/indie-games'
import type { GameRow, GamesLoad } from '../../main/indie-library'
import { formatSize } from './format'
import './library-page.css'

/*
 * Indie games (#302) on the shared library page, and the "Indie tester" setting. Nothing here is rendered while the
 * library's address is empty. Each press that does something says what it does first: install shows its preview,
 * tell shows the words that will be sent. The app sends nothing by itself.
 */

/** Shown only when the library is open. With the address empty this renders nothing. */
export const INDIE_OPEN = indieTestersOpen(LIBRARY_REPO)

/** Sent on the window when the tester switch changes, so the games list shows the new state at once. */
export const INDIE_SETTING_EVENT = 'indie-setting-changed'

/** The setting, read and written through the main process. Off until the person turns it on. */
export function IndieTesterSettings() {
  const [state, setState] = useState<{ on: boolean; unreadable: boolean } | null>(null)
  const [message, setMessage] = useState<string | null>(null)

  useEffect(() => {
    void window.studio.indieSettingGet().then(setState)
  }, [])

  const change = async (on: boolean) => {
    setMessage(null)
    const reply = await window.studio.indieSettingSet(on)
    if (!reply.ok) return setMessage(reply.reason ?? 'The setting could not be changed.')
    setState({ on, unreadable: false })
    // The games page may be open on another tab: it reloads its list when the switch changes.
    window.dispatchEvent(new Event(INDIE_SETTING_EVENT))
    setMessage(on ? 'On. Games waiting for testers are now shown on the library page.' : 'Off. Games waiting for testers are hidden again.')
  }

  if (!INDIE_OPEN) return null
  return (
    <>
      <h2 id="settings-indie-title" tabIndex={-1}>Indie tester</h2>
      <p className="muted">
        Play new open-source games before they are listed, and say how they went. Testers need a GitHub account older than 90 days.
        Nothing is sent by this app: you send your answer on GitHub yourself.
      </p>
      {state === null ? (
        <p className="muted">Reading the setting…</p>
      ) : (
        <>
          {state.unreadable && <p className="callout">The saved setting could not be read, so it is off.</p>}
          <label className="indie-tester-switch">
            <input type="checkbox" role="switch" checked={state.on} onChange={(event) => void change(event.target.checked)} />{' '}
            Be an indie tester
          </label>
          <p className="muted">{state.on ? 'On. This is kept on this computer.' : 'Off. This is kept on this computer.'}</p>
        </>
      )}
      {message && <p className="callout">{message}</p>}
    </>
  )
}

/** The games list. The caller renders it only when the library is open. */
export function IndieGamesList({ driveId }: { driveId: string }) {
  const [load, setLoad] = useState<GamesLoad | null>(null)
  const [preview, setPreview] = useState<{ id: string; text: string } | null>(null)
  const [choosing, setChoosing] = useState<string | null>(null)
  const [telling, setTelling] = useState<{ id: string; choice: 'works' | 'problem'; text: string } | null>(null)
  const [message, setMessage] = useState<string | null>(null)

  const refresh = async () => {
    setPreview(null)
    setChoosing(null)
    setTelling(null)
    setLoad(await window.studio.indieGames())
  }

  useEffect(() => {
    void refresh()
    window.addEventListener(INDIE_SETTING_EVENT, refresh)
    return () => window.removeEventListener(INDIE_SETTING_EVENT, refresh)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  if (load === null) return <p className="muted">Looking at the indie games…</p>
  if (!load.ok) return <p className="callout">{load.text}</p>

  const install = async (row: GameRow) => {
    setMessage(null)
    const reply = await window.studio.indieInstallCheck(row.id, driveId)
    if (!reply.ok) return setMessage(reply.reason)
    setPreview({ id: row.id, text: reply.text })
  }

  const confirmInstall = async (id: string) => {
    setPreview(null)
    const reply = await window.studio.indieInstall(id, driveId)
    setMessage(reply.text)
    if (reply.ok) await refresh()
  }

  const tell = async (id: string, choice: 'works' | 'problem') => {
    setMessage(null)
    const reply = await window.studio.indieTellText(id, choice)
    if (!reply.ok) return setMessage(reply.reason)
    setChoosing(null)
    setTelling({ id, choice, text: reply.text })
  }

  const sendTell = async () => {
    if (!telling) return
    const reply = await window.studio.indieTell(telling.id, telling.choice)
    setTelling(null)
    setMessage(reply.ok ? 'The form opened in your browser. Press Submit there to send it.' : 'The form could not be opened.')
  }

  return (
    <div className="indie-games">
      <h3>Indie games</h3>
      <p className="muted">Open-source games from their makers. Each one is free, complete and has no ads.</p>
      {load.refused > 0 && (
        <p className="muted">{load.refused} {load.refused === 1 ? 'entry' : 'entries'} could not be read and {load.refused === 1 ? 'is' : 'are'} not shown.</p>
      )}
      {load.rows.length === 0 && <p className="muted">No indie games are listed yet.</p>}
      <ul className="library-list">
        {load.rows.map((row) => (
          <li key={row.id} className="library-row">
            <p className="library-game">{row.title}</p>
            <p className="muted">
              {row.consoleName} · {row.players} {row.players === 1 ? 'player' : 'players'} · by {row.maker}
            </p>
            <p className="muted">
              Licence {row.licence} · {formatSize(row.size)} · added {row.added}
            </p>
            <p>{row.stateText}</p>
            <p className="share-buttons">
              {row.installable && (
                <button className="outline" onClick={() => void install(row)}>
                  Install…
                </button>
              )}{' '}
              <button className="link" onClick={() => void window.studio.indieSource(row.id)}>
                See the source
              </button>
              {load.testerOn && (
                <>
                  {' '}
                  <button className="link" aria-expanded={choosing === row.id} onClick={() => setChoosing(choosing === row.id ? null : row.id)}>
                    Tell how it went
                  </button>
                </>
              )}
            </p>
            {choosing === row.id && (
              <p className="share-buttons">
                <span className="muted">How did it go?</span>{' '}
                <button className="outline" onClick={() => void tell(row.id, 'works')}>
                  It works
                </button>{' '}
                <button className="outline" onClick={() => void tell(row.id, 'problem')}>
                  There is a problem
                </button>
              </p>
            )}
            {preview?.id === row.id && (
              <div className="share-panel" role="alertdialog" aria-label={`Install ${row.title}`}>
                <p>{preview.text}</p>
                <p className="share-buttons">
                  <button onClick={() => void confirmInstall(row.id)}>Install it</button>{' '}
                  <button className="outline" onClick={() => setPreview(null)}>
                    Cancel
                  </button>
                </p>
              </div>
            )}
            {telling?.id === row.id && (
              <div className="share-panel" role="alertdialog" aria-label={`Tell how ${row.title} went`}>
                <p>These words go into the form. Check them before you open it:</p>
                <pre className="indie-preview">{telling.text}</pre>
                <p className="share-buttons">
                  <button onClick={() => void sendTell()}>Open the form in my browser</button>{' '}
                  <button className="outline" onClick={() => setTelling(null)}>
                    Cancel
                  </button>
                </p>
              </div>
            )}
          </li>
        ))}
      </ul>
      {message && <p className="callout">{message}</p>}
    </div>
  )
}
