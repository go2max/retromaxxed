import { useId, useState } from 'react'
import type { ToolScreen, ToolScreenProps } from '../index'
import { formatSize } from '../../format'
import './tool.css'

const pictureCount = (n: number) => (n === 1 ? '1 picture' : `${n.toLocaleString()} pictures`)

/** The window's copy of the core preview. Names are card names, shown as text. Never a computer path. */
interface Skipped {
  name: string
  reason: string
}

interface Preview {
  width: 320 | 480
  found: number
  totalBytes: number
  shrinkCount: number
  shrinkBytes: number
  unchangedCount: number
  skipped: Skipped[]
  estimateAfterBytes: number | null
  samples: number
  neededBytes: number
  freeBytes: number | null
  enoughSpace: boolean | null
  notes: string[]
}

type Answer = { ok: true; preview: Preview } | { ok: false; reason: string }

const SHOWN_SKIPPED = 50

function Screen({ run, cancel, progress }: ToolScreenProps) {
  const radioName = useId()
  const [width, setWidth] = useState<320 | 480>(480)
  const [busy, setBusy] = useState(false)
  const [answer, setAnswer] = useState<Answer | null>(null)
  const [problem, setProblem] = useState<string | null>(null)

  const check = async () => {
    setBusy(true)
    setProblem(null)
    setAnswer(null)
    const result = await run('preview', { width })
    setBusy(false)
    if (!result.ok) {
      setProblem(
        result.reason === 'card-gone'
          ? 'The card was taken out. Put it back in and try again.'
          : result.reason === 'busy'
            ? 'Something else is using the card. Wait for it to finish, then try again.'
            : "That didn't work. Try again, and check the card is still in."
      )
      return
    }
    setAnswer(result.value as Answer)
  }

  return (
    <div className="art-resizer">
      <fieldset className="segmented">
        <legend>Largest width</legend>
        <label>
          <input type="radio" name={radioName} value="320" checked={width === 320} onChange={() => setWidth(320)} />
          <span>320 pixels</span>
        </label>
        <label>
          <input type="radio" name={radioName} value="480" checked={width === 480} onChange={() => setWidth(480)} />
          <span>480 pixels (suggested)</span>
        </label>
      </fieldset>
      <p className="muted small">Pictures taller than 480 pixels are made shorter as well. Pictures smaller than this are never made bigger.</p>

      <p>
        <button type="button" className="primary" onClick={check} disabled={busy}>
          {busy ? 'Checking…' : 'Check pictures'}
        </button>
      </p>
      {busy && progress && (
        <p className="muted small">
          Checked {progress.done.toLocaleString()} of {progress.total.toLocaleString()}.
        </p>
      )}
      {busy && (
        <p>
          <button type="button" className="outline" onClick={cancel}>
            Cancel
          </button>
        </p>
      )}
      {problem && <p className="callout result">{problem}</p>}
      {answer && !answer.ok && <p className="callout result">{answer.reason}</p>}
      {answer && answer.ok && <Report preview={answer.preview} />}
    </div>
  )
}

function Report({ preview: p }: { preview: Preview }) {
  const shown = p.skipped.slice(0, SHOWN_SKIPPED)
  return (
    <section className="result" aria-live="polite">
      <p>
        Found {pictureCount(p.found)} in the artwork folders. Together they take {formatSize(p.totalBytes)}.
      </p>
      <p>
        {p.shrinkCount === 0
          ? 'None is bigger than the width you chose.'
          : `${pictureCount(p.shrinkCount)} would be made smaller. Now they take ${formatSize(p.shrinkBytes)}.`}
        {p.unchangedCount > 0 && ` ${pictureCount(p.unchangedCount)} already fit and stay as they are.`}
      </p>
      {p.estimateAfterBytes !== null && (
        <p>
          Estimate: about {formatSize(p.estimateAfterBytes)} after shrinking. This is an estimate, measured on {p.samples} sample{' '}
          {p.samples === 1 ? 'picture' : 'pictures'}. The real figure may be different.
        </p>
      )}
      {p.enoughSpace === true && <p>There is enough free space on the card for the undo copies.</p>}
      {p.enoughSpace === false && (
        <p className="warn-text">
          Not enough free space on the card. Making these smaller needs about {formatSize(p.neededBytes)} free, and the card has{' '}
          {formatSize(p.freeBytes)}.
        </p>
      )}
      <p>
        Each original would be kept on the card as an undo copy, in its rk3326-studio folder, until you remove it. Space is only freed
        once those copies are gone. This version of the app can't remove them, so the card would hold more data after shrinking, not less.
      </p>
      {p.notes.map((note) => (
        <p key={note} className="muted small">
          {note}
        </p>
      ))}
      {p.skipped.length > 0 && (
        <details>
          <summary>
            Left alone: {pictureCount(p.skipped.length)}
          </summary>
          <ul className="rows">
            {shown.map((item) => (
              <li key={item.name}>
                <div>
                  <span className="row-name">{item.name}</span>
                  <span className="muted small block">{item.reason}</span>
                </div>
              </li>
            ))}
          </ul>
          {p.skipped.length > SHOWN_SKIPPED && <p className="muted small">and {(p.skipped.length - SHOWN_SKIPPED).toLocaleString()} more</p>}
        </details>
      )}
      <p className="muted small">Nothing has been changed. Changing pictures isn't turned on yet, so this screen can only show what would happen.</p>
    </section>
  )
}

export const tool: ToolScreen = {
  id: 'art-resizer',
  title: 'Shrink big artwork',
  summary: 'Shows which oversized pictures could be made smaller, and the room that would take. Nothing changes yet.',
  group: 'Tidy up',
  Screen
}
