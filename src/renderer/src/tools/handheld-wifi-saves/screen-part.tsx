import { useState } from 'react'
import type { ToolScreenProps } from '../index'
import LivePart from './live-part'

/** What "screen-take" returns when a picture was taken. The picture is PNG bytes, shown only; nothing is kept here. */
interface Picture {
  status: 'picture'
  png: string
  width: number
  height: number
  turn: number
  blended: boolean
  notes: string[]
}

/** Any other answer: one plain sentence. */
interface Stop {
  status: 'stop' | 'refused' | 'cancelled' | 'saved'
  message: string
}

/** One picture of the handheld's screen, on this page. Nothing is kept or sent; Save as PNG writes it where the person chooses. */
export default function ScreenPart({ run }: ToolScreenProps) {
  const [picture, setPicture] = useState<Picture | null>(null)
  const [turn, setTurn] = useState(0)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)

  async function take(extra: number) {
    setBusy(true)
    setMessage(null)
    const result = await run('screen-take', { turn: extra })
    setBusy(false)
    if (!result.ok) {
      setPicture(null)
      setMessage('That did not work. Nothing was changed.')
      return
    }
    const value = result.value as Picture | Stop
    if (value.status !== 'picture') {
      setPicture(null)
      setMessage(value.message)
      return
    }
    setPicture(value)
    setTurn(extra)
  }

  async function save() {
    setMessage(null)
    const result = await run('screen-save', {})
    if (!result.ok) {
      setMessage('That did not work. Nothing was saved.')
      return
    }
    setMessage((result.value as Stop).message)
  }

  return (
    <div className="wifi-screen">
      <section className="section" aria-label="What this does">
        <h3>Picture of the handheld’s screen</h3>
        <p className="muted small">
          Takes one picture of the handheld’s screen as it is now, and shows it here. The screen is only read: nothing on the
          handheld or the card is changed. Nothing is kept or sent.
        </p>
        <p className="muted small">
          Everything visible on the screen is in the picture, including Wi-Fi passwords and any other text that is typed.
        </p>
        <p className="muted small">Not tried on a real handheld yet.</p>
      </section>

      <section className="section" aria-label="Take a picture">
        <div className="inline-actions">
          <button type="button" className="primary" disabled={busy} onClick={() => void take(0)}>
            Take a picture of the handheld’s screen
          </button>
        </div>
        {busy && <p role="status">Reading the screen. This takes a few seconds.</p>}
      </section>

      {picture && (
        <section className="section" aria-label="The picture">
          <img
            className="wifi-screen-picture"
            alt="Picture of the handheld’s screen"
            src={`data:image/png;base64,${picture.png}`}
            width={picture.width}
            height={picture.height}
          />
          <p className="muted small">
            {picture.width} by {picture.height} pixels. If it is sideways or upside down, press Turn until it is upright.
          </p>
          {picture.blended && <p className="muted small">Several parts of the screen are drawn separately. This picture is the top part only.</p>}
          {picture.notes.map((note, i) => (
            <p key={i} className="muted small">
              {note}
            </p>
          ))}
          <div className="inline-actions">
            <button type="button" className="outline" disabled={busy} onClick={() => void take((turn + 90) % 360)}>
              Turn
            </button>
            <button type="button" className="outline" disabled={busy} onClick={() => void save()}>
              Save as PNG
            </button>
          </div>
        </section>
      )}

      <LivePart run={run} />

      {message && (
        <p role="alert" className="callout">
          {message}
        </p>
      )}
    </div>
  )
}
