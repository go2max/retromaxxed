import { useEffect, useState } from 'react'
import type { ToolScreen, ToolScreenProps } from '../index'
import ComparePart from './compare-part'
import GamesPart from './games-part'
import ScreenPart from './screen-part'
import { sizeWords } from './size-words'
import './handheld-wifi-saves.css'

/** What "look" returns when it found the handheld and built a list. Names are the handheld's own, shown as plain text. */
interface Preview {
  stage: 'preview'
  planId: string
  address: string
  shortCode: string
  counts: { copy: number; unchanged: number; later: number; 'too-big': number }
  bytesToCopy: number
  skipped: { why: string; n: number }[]
  notes: string[]
  toCopy: string[]
  alreadyThere: number
  tooBig: string[]
  folders: string[]
}

interface Stop {
  stage: 'stop'
  message: string
}

interface Status {
  reportedAddress: string | null
  paired: boolean
}

interface Done {
  status: 'done' | 'stopped' | 'link-lost' | 'disk' | 'refused'
  message: string
}


function savesWords(n: number): string {
  return n === 1 ? '1 save' : `${n} saves`
}

function WifiSaves({ driveId, run, progress, cancel }: ToolScreenProps) {
  const [address, setAddress] = useState('')
  const [preview, setPreview] = useState<Preview | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [done, setDone] = useState<Done | null>(null)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<Status | null>(null)

  // Reads what the card says, once for each card. Nothing is changed by this.
  useEffect(() => {
    void run('status').then((result) => {
      if (result.ok) setStatus(result.value as Status)
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [driveId])

  async function look() {
    setBusy(true)
    setDone(null)
    setMessage(null)
    const result = await run('look', { address: address.trim() || null })
    setBusy(false)
    if (!result.ok) {
      setPreview(null)
      setMessage(result.reason === 'busy' ? 'Something else is using the card. Try again in a moment.' : 'That did not work. Nothing was copied.')
      return
    }
    const value = result.value as Preview | Stop
    if (value.stage === 'stop') {
      setPreview(null)
      setMessage(value.message)
      return
    }
    setPreview(value)
  }

  async function copy() {
    if (!preview) return
    setBusy(true)
    setMessage(null)
    const result = await run('copy', { planId: preview.planId })
    setBusy(false)
    setPreview(null)
    if (!result.ok) {
      setMessage('That did not work. Nothing else was changed.')
      return
    }
    setDone(result.value as Done)
  }

  const reported = status?.reportedAddress ?? null

  return (
    <div className="wifi-saves">
      <section className="section" aria-label="What this does">
        <p className="muted small">
          Copies the saves on the handheld to this computer over Wi-Fi. Only reading happens on the handheld, and the card is not changed.
          Each copy is kept, so an older save can be found again. Nothing is sent, and nothing is deleted.
        </p>
        {status && !status.paired && (
          <p className="muted small">First use Let this computer connect, so this computer is paired with the handheld.</p>
        )}
      </section>

      <section className="section" aria-label="Find the handheld">
        <h3>Find the handheld</h3>
        <p className="muted small">
          {reported
            ? `The handheld reported the address ${reported} on the card. Leave the box empty to use it, or type another address.`
            : 'The handheld has not reported an address on this card yet. Type its address, such as 192.168.1.20.'}
        </p>
        <label className="wifi-field">
          Handheld address (optional)
          <input value={address} onChange={(e) => setAddress(e.target.value)} inputMode="decimal" />
        </label>
        <div className="inline-actions">
          <button type="button" className="primary" disabled={busy} onClick={() => void look()}>
            Look at the saves
          </button>
        </div>
      </section>

      {busy && (
        <section className="section" aria-label="Working">
          <p role="status">Working. Only the handheld is read.</p>
        </section>
      )}

      {preview && (
        <section className="section" aria-label="What would be copied">
          <h3>Found the paired handheld</h3>
          <p>
            At {preview.address}. Code: <strong>{preview.shortCode}</strong>.
          </p>
          <p className="muted small">
            Copy {savesWords(preview.counts.copy)} ({sizeWords(preview.bytesToCopy)}). {preview.alreadyThere} already up to date.
            {preview.counts.later > 0 ? ` ${preview.counts.later} will wait for another run.` : ''}
          </p>
          {preview.toCopy.length > 0 && (
            <ul className="wifi-list" aria-label="Saves to copy">
              {preview.toCopy.map((name, i) => (
                <li key={`c${i}`}>{name}</li>
              ))}
            </ul>
          )}
          {preview.tooBig.length > 0 && (
            <>
              <p className="muted small">Too big to copy this way:</p>
              <ul className="wifi-list" aria-label="Too big">
                {preview.tooBig.map((name, i) => (
                  <li key={`b${i}`}>{name}</li>
                ))}
              </ul>
            </>
          )}
          {preview.skipped.length > 0 && (
            <p className="muted small">
              Left out of the list: {preview.skipped.map((s) => `${s.n} ${s.why}`).join(', ')}.
            </p>
          )}
          {preview.notes.map((note) => (
            <p key={note} className="muted small">
              {note}
            </p>
          ))}
          <div className="inline-actions">
            <button type="button" className="primary" disabled={busy || preview.counts.copy === 0} onClick={() => void copy()}>
              Copy to this computer
            </button>
            <button type="button" className="outline" disabled={busy} onClick={() => setPreview(null)}>
              Cancel
            </button>
          </div>
          {preview.counts.copy === 0 && <p className="muted small">Nothing new to copy.</p>}
        </section>
      )}

      {busy && progress && (
        <section className="section" aria-label="Copying">
          <p role="status">
            Copying {progress.done} of {progress.total}…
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

/** Two parts on one page: copy saves from the handheld, and send games to it. Each part has its own steps. */
function WifiTool(props: ToolScreenProps) {
  const [part, setPart] = useState<'saves' | 'compare' | 'games' | 'picture'>('saves')
  return (
    <div className="wifi-tool">
      <div className="wifi-parts inline-actions" role="group" aria-label="Part">
        <button type="button" className={part === 'saves' ? 'primary' : 'outline'} aria-pressed={part === 'saves'} onClick={() => setPart('saves')}>
          Copy saves
        </button>
        <button type="button" className={part === 'compare' ? 'primary' : 'outline'} aria-pressed={part === 'compare'} onClick={() => setPart('compare')}>
          Compare saves
        </button>
        <button type="button" className={part === 'games' ? 'primary' : 'outline'} aria-pressed={part === 'games'} onClick={() => setPart('games')}>
          Send games
        </button>
        <button type="button" className={part === 'picture' ? 'primary' : 'outline'} aria-pressed={part === 'picture'} onClick={() => setPart('picture')}>
          Screen picture
        </button>
      </div>
      {part === 'saves' ? (
        <WifiSaves {...props} />
      ) : part === 'compare' ? (
        <ComparePart {...props} />
      ) : part === 'picture' ? (
        <ScreenPart {...props} />
      ) : (
        <GamesPart {...props} />
      )}
    </div>
  )
}

export const tool: ToolScreen = {
  id: 'handheld-wifi-saves',
  title: 'Saves and games over Wi-Fi',
  summary: 'Copies the handheld’s saves to this computer, and sends games to it, over Wi-Fi. Only the handheld’s games folder is written.',
  group: 'Handheld',
  Screen: WifiTool
}
