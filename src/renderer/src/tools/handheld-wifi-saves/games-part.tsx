import { useRef, useState } from 'react'
import type { ToolScreenProps } from '../index'
import { sizeWords } from './size-words'

/** The two games folders on the handheld, with their room. freeBytes is null when the folder is not there. */
interface Folder {
  root: 'roms' | 'roms2'
  label: string
  freeBytes: number | null
  state: 'ok' | 'missing' | 'unreadable'
}

interface Opened {
  stage: 'folders'
  address: string
  shortCode: string
  folders: Folder[]
}

interface PreviewItem {
  id: number
  name: string
  bytes: number
  status: 'ready' | 'needs-choice' | 'refused'
  reason: string | null
  to: string | null
  console: string | null
  folderReason: string | null
  warning: string | null
}

interface Preview {
  stage: 'preview'
  planId: string
  shown: string
  root: string
  label: string
  address: string
  items: PreviewItem[]
  needChoice: { ext: string; options: { folder: string; name: string }[]; files: number }[]
  readyCount: number
  readyBytes: number
  neededBytes: number
  freeBytes: number
  blocked: string | null
  notes: string[]
}

interface Stop {
  stage: 'stop' | 'cancelled'
  message?: string
}

type Shown = Preview | Stop | Opened

interface Sent {
  status: 'done' | 'stopped' | 'link-lost' | 'failed' | 'refused'
  message: string
}

const ITEMS_SHOWN = 80

/** Rate in plain words, from bytes done and the seconds it took. Low speed is normal, so it is said as it is. */
export function rateWords(bytes: number, seconds: number): string {
  if (seconds <= 0 || bytes <= 0) return 'Working out the speed…'
  return `About ${sizeWords(Math.round(bytes / seconds))} a second`
}

function GamesPart({ run, progress, cancel }: ToolScreenProps) {
  const [address, setAddress] = useState('')
  const [opened, setOpened] = useState<Opened | null>(null)
  const [root, setRoot] = useState<'roms' | 'roms2' | null>(null)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [choices, setChoices] = useState<Record<string, string>>({})
  const [message, setMessage] = useState<string | null>(null)
  const [done, setDone] = useState<Sent | null>(null)
  const [busy, setBusy] = useState(false)
  const startedAt = useRef<number>(0)

  function show(value: Shown) {
    if (value.stage === 'folders') {
      setOpened(value)
      const present = value.folders.filter((f) => f.state === 'ok')
      setRoot(present.length === 1 ? present[0]!.root : null)
      return
    }
    if (value.stage === 'preview') {
      setPreview(value)
      return
    }
    setMessage(value.stage === 'stop' ? (value.message ?? 'That did not work. Nothing was sent.') : null)
  }

  async function look() {
    setBusy(true)
    setMessage(null)
    setDone(null)
    setPreview(null)
    const result = await run('send-open', { address: address.trim() || null })
    setBusy(false)
    if (!result.ok) return setMessage(result.reason === 'busy' ? 'Something else is using the card. Try again in a moment.' : 'That did not work. Nothing was sent.')
    show(result.value as Shown)
  }

  async function chooseFiles() {
    if (!root) return
    setBusy(true)
    setMessage(null)
    setDone(null)
    setChoices({})
    const result = await run('send-pick', { root, address: address.trim() || null })
    setBusy(false)
    if (!result.ok) return setMessage('That did not work. Nothing was sent.')
    show(result.value as Shown)
  }

  async function changeChoice(ext: string, folder: string) {
    if (!preview) return
    const next = { ...choices, [ext]: folder }
    setChoices(next)
    setBusy(true)
    const result = await run('send-plan', { planId: preview.planId, choices: next })
    setBusy(false)
    if (!result.ok) return setMessage('That did not work. Nothing was sent.')
    show(result.value as Shown)
  }

  async function send() {
    if (!preview) return
    setBusy(true)
    setMessage(null)
    startedAt.current = Date.now()
    const result = await run('send-go', { planId: preview.planId, shown: preview.shown })
    setBusy(false)
    setPreview(null)
    if (!result.ok) return setMessage('That did not work. Nothing else was changed.')
    setDone(result.value as Sent)
  }

  const elapsed = (Date.now() - startedAt.current) / 1000
  const present = opened?.folders.filter((f) => f.state === 'ok') ?? []

  return (
    <div className="wifi-saves">
      <section className="section" aria-label="What this does">
        <p className="muted small">
          Sends games from this computer to the handheld over Wi-Fi, so the card does not need to come out. Each file is first sent under a
          hidden name, checked on the handheld, and only then put in place. A file is never replaced. A game shows only when all its files are
          there. The handheld’s menu finds new games when it next starts. gamelist.xml is not changed.
        </p>
        <p className="muted small">Sending is slow over Wi-Fi. It is normal for a big game to take a long time. Stop ends it, and nothing half sent is left visible.</p>
      </section>

      <section className="section" aria-label="Find the handheld">
        <h3>Find the handheld</h3>
        <label className="wifi-field">
          Handheld address (optional)
          <input value={address} onChange={(e) => setAddress(e.target.value)} inputMode="decimal" />
        </label>
        <div className="inline-actions">
          <button type="button" className="primary" disabled={busy} onClick={() => void look()}>
            Look at the handheld
          </button>
        </div>
      </section>

      {opened && (
        <section className="section" aria-label="Games folder">
          <h3>Where to send</h3>
          <p className="muted small">
            Found the paired handheld at {opened.address}. Code: <strong>{opened.shortCode}</strong>.
          </p>
          <fieldset className="wifi-field">
            <legend className="muted small">Games folder on the handheld</legend>
            {opened.folders.map((f) => (
              <label key={f.root} className="inline-actions">
                <input
                  type="radio"
                  name="games-folder"
                  value={f.root}
                  disabled={f.state !== 'ok' || busy}
                  checked={root === f.root}
                  onChange={() => setRoot(f.root)}
                />
                <span>
                  {f.label}
                  {f.state === 'missing' ? ' (not on this handheld)' : f.state === 'unreadable' ? ' (its room could not be read)' : `: ${sizeWords(f.freeBytes ?? 0)} free`}
                </span>
              </label>
            ))}
          </fieldset>
          {present.length === 0 && <p className="muted small">No games folder could be read on the handheld. Nothing can be sent.</p>}
          <div className="inline-actions">
            <button type="button" className="primary" disabled={busy || !root} onClick={() => void chooseFiles()}>
              Choose files to send
            </button>
          </div>
        </section>
      )}

      {busy && (
        <section className="section" aria-label="Working">
          <p role="status">Working. Only the handheld’s folder is read until something is sent.</p>
        </section>
      )}

      {preview && (
        <section className="section" aria-label="What would be sent">
          <h3>Ready to send to {preview.label}</h3>
          <p className="muted small">
            Send {preview.readyCount} {preview.readyCount === 1 ? 'file' : 'files'} ({sizeWords(preview.readyBytes)}). Room needed{' '}
            {sizeWords(preview.neededBytes)}, free on the handheld {sizeWords(preview.freeBytes)}.
          </p>
          {preview.blocked && (
            <p role="alert" className="callout">
              {preview.blocked}
            </p>
          )}
          {preview.needChoice.map((n) => (
            <label key={n.ext} className="wifi-field">
              {n.files === 1 ? `Where does this ${n.ext} file go?` : `Where do the ${n.files} ${n.ext} files go?`}
              <select value={choices[n.ext] ?? ''} disabled={busy} onChange={(e) => void changeChoice(n.ext, e.target.value)}>
                <option value="">Choose a console</option>
                {n.options.map((o) => (
                  <option key={o.folder} value={o.folder}>
                    {o.name}
                  </option>
                ))}
              </select>
            </label>
          ))}
          {preview.items.filter((i) => i.status === 'ready').length > 0 && (
            <ul className="wifi-list" aria-label="Files to send">
              {preview.items
                .filter((i) => i.status === 'ready')
                .slice(0, ITEMS_SHOWN)
                .map((i) => (
                  <li key={i.id}>
                    {i.name} <span className="muted small">to {i.to ?? ''}</span>
                    {i.warning && <span className="muted small"> {i.warning}</span>}
                  </li>
                ))}
            </ul>
          )}
          {preview.items.filter((i) => i.status === 'refused').length > 0 && (
            <>
              <p className="muted small">Not sent:</p>
              <ul className="wifi-list" aria-label="Not sent">
                {preview.items
                  .filter((i) => i.status === 'refused')
                  .slice(0, ITEMS_SHOWN)
                  .map((i) => (
                    <li key={i.id}>
                      {i.name} <span className="muted small">{i.reason ?? 'refused'}</span>
                    </li>
                  ))}
              </ul>
            </>
          )}
          {preview.notes.map((note) => (
            <p key={note} className="muted small">
              {note}
            </p>
          ))}
          <div className="inline-actions">
            <button type="button" className="primary" disabled={busy || preview.readyCount === 0 || preview.blocked !== null} onClick={() => void send()}>
              Send to the handheld
            </button>
            <button type="button" className="outline" disabled={busy} onClick={() => setPreview(null)}>
              Cancel
            </button>
          </div>
        </section>
      )}

      {busy && progress && (
        <section className="section" aria-label="Sending">
          <p role="status">
            Sent {sizeWords(progress.done)} of {sizeWords(progress.total)}. {rateWords(progress.done, elapsed)}.
          </p>
          <div className="inline-actions">
            <button type="button" className="outline" onClick={() => cancel()}>
              Stop
            </button>
          </div>
        </section>
      )}

      {done && (
        <section className="section" aria-label="Result">
          <p role="status">{done.message}</p>
        </section>
      )}

      {message && (
        <p role="alert" className="callout">
          {message}
        </p>
      )}
    </div>
  )
}

export default GamesPart
