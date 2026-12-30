import { useEffect, useState } from 'react'
import type { ToolScreenProps } from '../index'
import './compare-part.css'

/** One save in a group. The name is the handheld's own, shown as plain text. */
interface Named {
  id: string
  name: string
  bytes?: number
}

/** What "compare-look" returns: one answer per save, and nothing written. */
interface Preview {
  stage: 'preview'
  planId: string
  address: string
  shortCode: string
  game: 'none' | 'running' | 'unknown'
  sameCount: number
  handheldNewer: Named[]
  computerNewer: Named[]
  both: Named[]
  notChecked: string[]
  leftOut: number
  computerOnly: number
  notes: string[]
}

interface Stop {
  stage: 'stop'
  message: string
}

interface Line {
  name: string
  result: string
  recordId: string | null
}

interface GoDone {
  status: 'done' | 'stopped' | 'link-lost' | 'refused'
  message: string
  lines?: Line[]
}

interface WriteItem {
  id: string
  name: string
  at: string
  state: string
  canUndo: boolean
}

function countWords(n: number, one: string, many: string): string {
  return n === 1 ? `1 ${one}` : `${n} ${many}`
}

/** Compare the saves on the handheld with this computer's copies. Nothing changes until one Yes after a preview. */
export default function ComparePart({ run, driveId }: ToolScreenProps) {
  const [address, setAddress] = useState('')
  const [includeStates, setIncludeStates] = useState(false)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [choices, setChoices] = useState<Record<string, 'handheld' | 'computer'>>({})
  const [message, setMessage] = useState<string | null>(null)
  const [done, setDone] = useState<GoDone | null>(null)
  const [busy, setBusy] = useState(false)
  const [writes, setWrites] = useState<WriteItem[]>([])

  async function loadWrites() {
    const result = await run('compare-list')
    if (result.ok) setWrites((result.value as { writes: WriteItem[] }).writes)
  }

  // Lists the puts already made, so Undo can be offered. Reads only.
  useEffect(() => {
    void loadWrites()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [driveId])

  async function compare() {
    setBusy(true)
    setDone(null)
    setMessage(null)
    setChoices({})
    const result = await run('compare-look', { address: address.trim() || null, includeStates })
    setBusy(false)
    if (!result.ok) {
      setPreview(null)
      setMessage(result.reason === 'busy' ? 'Something else is using the card. Try again in a moment.' : 'That did not work. Nothing was changed.')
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

  async function yes() {
    if (!preview) return
    setBusy(true)
    setMessage(null)
    const result = await run('compare-go', { planId: preview.planId, choices })
    setBusy(false)
    setPreview(null)
    if (!result.ok) {
      setMessage('That did not work. Nothing else was changed.')
      return
    }
    setDone(result.value as GoDone)
    void loadWrites()
  }

  async function undo(recordId: string) {
    setBusy(true)
    setMessage(null)
    const result = await run('compare-undo', { recordId, address: address.trim() || null })
    setBusy(false)
    const value = result.ok ? (result.value as { message: string }) : { message: 'That did not work. Nothing was changed.' }
    setDone({ status: result.ok ? 'done' : 'refused', message: value.message })
    void loadWrites()
  }

  const unchosen = preview ? preview.both.filter((n) => choices[n.id] === undefined).length : 0
  const nothingToDo = preview ? preview.handheldNewer.length + preview.computerNewer.length + preview.both.length === 0 : true
  // A put that a running game blocks is refused by the core and said so in the result; the button stays for copies.
  const canYes = preview !== null && !busy && unchosen === 0 && !nothingToDo

  return (
    <div className="wifi-compare">
      <section className="section" aria-label="What this does">
        <p className="muted small">
          Looks at each save on the handheld and on this computer, and says which side changed. Newer on the handheld is copied here. Newer here is put on the handheld. A save that changed on both sides waits for your choice.
        </p>
        <p className="muted small">The dates are not used. Each save is compared by its contents. Save states are left out unless you tick them.</p>
      </section>

      <section className="section" aria-label="Compare the saves">
        <h3>Find the handheld</h3>
        <label className="wifi-field">
          Handheld address (optional)
          <input value={address} onChange={(e) => setAddress(e.target.value)} inputMode="decimal" />
        </label>
        <label className="compare-check">
          <input type="checkbox" checked={includeStates} onChange={(e) => setIncludeStates(e.target.checked)} />
          <span>Include save states</span>
        </label>
        <div className="inline-actions">
          <button type="button" className="primary" disabled={busy} onClick={() => void compare()}>
            Compare the saves
          </button>
        </div>
      </section>

      {busy && (
        <section className="section" aria-label="Working">
          <p role="status">Working. Nothing is changed until you say Yes.</p>
        </section>
      )}

      {preview && (
        <section className="section" aria-label="What would change">
          <h3>Found the paired handheld</h3>
          <p>
            At {preview.address}. Code: <strong>{preview.shortCode}</strong>.
          </p>
          <p className="muted small">{preview.sameCount} the same on both sides.</p>

          {preview.game !== 'none' && (
            <p role="alert" className="callout">
              {preview.game === 'running'
                ? 'A game is running on the handheld. Saves can’t be put on it until the game is closed. Copies to this computer still work.'
                : 'The handheld could not say whether a game is running. Saves can’t be put on it until it can.'}
            </p>
          )}

          {preview.handheldNewer.length > 0 && (
            <>
              <h4>Newer on the handheld: copy to this computer</h4>
              <ul className="wifi-list" aria-label="Copy to this computer">
                {preview.handheldNewer.map((n) => (
                  <li key={n.id}>{n.name}</li>
                ))}
              </ul>
            </>
          )}

          {preview.computerNewer.length > 0 && (
            <>
              <h4>Newer on this computer: put on the handheld</h4>
              <p className="muted small">The handheld’s save is kept on this computer first, so Undo can put it back.</p>
              <ul className="wifi-list" aria-label="Put on the handheld">
                {preview.computerNewer.map((n) => (
                  <li key={n.id}>{n.name}</li>
                ))}
              </ul>
            </>
          )}

          {preview.both.length > 0 && (
            <>
              <h4>Changed on both sides: choose for each save</h4>
              <p className="muted small">Nothing is chosen for you. Pick one for each save below. A save with no choice is left alone.</p>
              {preview.both.map((n) => (
                <fieldset key={n.id} className="compare-choice">
                  <legend>{n.name}</legend>
                  <label>
                    <input type="radio" name={`choice-${n.id}`} checked={choices[n.id] === 'handheld'} onChange={() => setChoices({ ...choices, [n.id]: 'handheld' })} />
                    <span>Keep the handheld’s save</span>
                  </label>
                  <label>
                    <input type="radio" name={`choice-${n.id}`} checked={choices[n.id] === 'computer'} onChange={() => setChoices({ ...choices, [n.id]: 'computer' })} />
                    <span>Keep this computer’s save</span>
                  </label>
                </fieldset>
              ))}
            </>
          )}

          {preview.notChecked.length > 0 && (
            <>
              <p className="muted small">Not checked this time, so not changed:</p>
              <ul className="wifi-list" aria-label="Not checked">
                {preview.notChecked.map((name, i) => (
                  <li key={`n${i}`}>{name}</li>
                ))}
              </ul>
            </>
          )}

          <p className="muted small">
            {preview.leftOut > 0 ? `${countWords(preview.leftOut, 'save state', 'save states')} left out. ` : ''}
            {preview.computerOnly > 0 ? `${countWords(preview.computerOnly, 'save', 'saves')} only on this computer, not compared. ` : ''}
          </p>
          {preview.notes.map((note) => (
            <p key={note} className="muted small">
              {note}
            </p>
          ))}

          <div className="inline-actions">
            <button type="button" className="primary" disabled={!canYes} onClick={() => void yes()}>
              Yes, make these changes
            </button>
            <button type="button" className="outline" disabled={busy} onClick={() => setPreview(null)}>
              Cancel
            </button>
          </div>
          {nothingToDo && <p className="muted small">Nothing to change. The saves are the same on both sides.</p>}
          {unchosen > 0 && <p className="muted small">Choose for the {countWords(unchosen, 'save', 'saves')} that changed on both sides first.</p>}
        </section>
      )}

      {done && (
        <section className="section" aria-label="Result">
          <p role="status">{done.message}</p>
          {done.lines && done.lines.length > 0 && (
            <ul className="wifi-list" aria-label="What happened">
              {done.lines.map((line, i) => (
                <li key={`l${i}`}>
                  {line.name}: {line.result}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      <section className="section" aria-label="Put back">
        <h3>Put a save back</h3>
        <p className="muted small">Recent puts on the handheld. Undo puts the kept save back, the same way: checked, then renamed in. It is not done while a game is running.</p>
        {writes.length === 0 && <p className="muted small">No puts yet.</p>}
        {writes.map((w) => (
          <div key={w.id} className="compare-undo-row">
            <span>
              {w.name}
              <span className="muted small"> · {w.state === 'undone' ? 'undone' : w.state === 'written' ? 'put' : 'not finished'}</span>
            </span>
            {w.canUndo && (
              <button type="button" className="outline" disabled={busy} onClick={() => void undo(w.id)}>
                Undo
              </button>
            )}
          </div>
        ))}
      </section>

      {message && (
        <p role="alert" className="callout">
          {message}
        </p>
      )}
    </div>
  )
}
