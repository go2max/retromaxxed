import { NOT_THIS_CARD } from '../../../../core/card-messages'
import { useEffect, useState } from 'react'
import type { ApplyOutcome } from '../../../../core/types'
import type { ToolScreen, ToolScreenProps } from '../index'
import './tool.css'

/* The start-up picture (logo.bmp on the BOOT partition). The window sends choices and plan ids only. */

interface Shape {
  width: number
  height: number
  bpp: number
  topDown: boolean
}

type Status =
  | { state: 'found'; shape: Shape; bytes: number; bmpsFolder: boolean; freeBytes: number | null; current: string }
  | { state: 'missing'; bmpsFolder: boolean; freeBytes: number | null; guess: Shape }
  | { state: 'refused' | 'unreadable'; reason: string; bmpsFolder?: boolean }
  | { state: 'no-boot' }

interface Picked {
  ok: boolean
  reason?: string
  message?: string
  width?: number
  height?: number
}

type Fit = 'fit' | 'fill'
type Turn = 0 | 90 | 180 | 270

interface Preview {
  planId?: string
  blocked?: string
  needsGuess?: boolean
  guess?: Shape
  shape?: Shape
  guessed?: boolean
  bytes?: number
  neededBytes?: number
  freeBytes?: number | null
  bmpsFolder?: boolean
  notes?: string[]
  asStored?: string
  asSeen?: string
  shown?: { width: number; height: number }
}

const MESSAGES: Record<string, string> = {
  busy: 'Something else is using the card. Wait for it to finish, then try again.',
  'card-gone': 'The card was taken out. Put it back in and try again.',
  cancelled: 'Stopped. Nothing was changed.',
  failed: "That didn't work. Try again, and check the card is still in.",
  'changed-since-preview': 'Something changed on the card since the preview, so nothing was changed. Preview again.',
  'other-card': NOT_THIS_CARD,
  other: "That didn't work, so nothing was changed. Try again, and check the card is still in."
}

const png = (data: string) => `data:image/png;base64,${data}`

function describe(shape: Shape): string {
  return `${shape.width} by ${shape.height} pixels, ${shape.bpp}-bit, rows ${shape.topDown ? 'top first' : 'bottom first'}`
}

function Screen({ run, cancel, progress }: ToolScreenProps) {
  const [status, setStatus] = useState<Status | null>(null)
  const [picked, setPicked] = useState<Picked | null>(null)
  const [fit, setFit] = useState<Fit>('fit')
  const [turn, setTurn] = useState<Turn>(0)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const fail = (reason: string) => setMessage(MESSAGES[reason] ?? MESSAGES.failed!)

  const look = async () => {
    setBusy(true)
    const result = await run('status')
    setBusy(false)
    if (!result.ok) return fail(result.reason)
    setStatus(result.value as Status)
  }

  useEffect(() => {
    void look()
    // Looked at once when the screen opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const choose = async () => {
    setBusy(true)
    setMessage(null)
    setPreview(null)
    const result = await run('choose')
    setBusy(false)
    if (!result.ok) return fail(result.reason)
    const value = result.value as Picked
    setPicked(value)
    if (value.ok) await makePreview(value, fit, turn, false)
  }

  const makePreview = async (chosen: Picked | null, nextFit: Fit, nextTurn: Turn, guess: boolean) => {
    if (!chosen?.ok) return
    setBusy(true)
    setMessage(null)
    const result = await run('preview', { fit: nextFit, turn: nextTurn, guess })
    setBusy(false)
    if (!result.ok) return fail(result.reason)
    const value = result.value as Preview
    if (value.blocked) {
      setPreview(null)
      setMessage(value.blocked)
      return
    }
    if (value.needsGuess) {
      setPreview(null)
      setMessage('There is no logo.bmp on this card. Use the guess button first if you want to set a size.')
      return
    }
    setPreview(value)
  }

  const write = async () => {
    if (!preview?.planId) return
    setBusy(true)
    const result = await run('apply', { planId: preview.planId })
    setBusy(false)
    if (!result.ok) return fail(result.reason)
    const outcome = result.value as ApplyOutcome | { status: 'refused'; reason: string } | { status: 'done'; changed: boolean }
    setPreview(null)
    setPicked(null)
    if (outcome.status === 'done') {
      setMessage(
        'changed' in outcome && !outcome.changed
          ? 'The card already had this picture. Nothing was changed.'
          : 'The start-up picture was written. History can put the old one back.'
      )
      void look()
    } else if (outcome.status === 'interrupted') {
      setMessage('The picture was not finished. Open History and press Undo on this change, then try again.')
      void look()
    } else if (outcome.status === 'refused') {
      setMessage(outcome.reason)
    } else {
      setMessage(MESSAGES[outcome.reason] ?? MESSAGES.other!)
    }
  }

  const changeFit = (next: Fit) => {
    setFit(next)
    void makePreview(picked, next, turn, false)
  }
  const changeTurn = (next: Turn) => {
    setTurn(next)
    void makePreview(picked, fit, next, false)
  }

  return (
    <>
      <section className="start-block">
        <h3>The picture the handheld shows at start</h3>
        {status === null ? (
          <p className="muted small">Looking at the card…</p>
        ) : status.state === 'found' ? (
          <>
            <p>
              The card's logo.bmp is {describe(status.shape)}. It is {status.bytes.toLocaleString()} bytes. A new picture keeps
              this size and depth, and the old file stays for Undo.
            </p>
            <img className="start-current" src={png(status.current)} alt="The picture now on the card" />
          </>
        ) : status.state === 'missing' ? (
          <>
            <p>There is no logo.bmp on this card, so the size is not known.</p>
            <p className="muted small">
              The usual size is 640 by 480, 24 bit. It is only a guess, so nothing is changed unless you choose it.
            </p>
            <button type="button" className="link" onClick={() => void makePreview(picked, fit, turn, true)} disabled={busy || !picked?.ok}>
              Guess 640 by 480, 24 bit
            </button>
          </>
        ) : status.state === 'no-boot' ? (
          <p>This card has no single BOOT partition, so nothing can be changed here.</p>
        ) : (
          <p>{status.reason}</p>
        )}
        {status && 'bmpsFolder' in status && status.bmpsFolder && (
          <p className="muted small">
            This card has a BMPs folder. Pictures in it may win over this choice, so the handheld may not show this one.
          </p>
        )}
        <p className="muted small">Pictures are checked by their header first. Use a JPG or PNG from your own computer.</p>
      </section>

      <section className="start-block">
        <button type="button" className="primary" onClick={choose} disabled={busy || !status || status.state === 'no-boot'}>
          Choose a picture…
        </button>
        {picked && !picked.ok && <p className="start-problem">{picked.message ?? 'That picture cannot be used.'}</p>}
        {picked?.ok && (
          <fieldset className="start-fit">
            <legend>Fit the picture</legend>
            <label>
              <input type="radio" name="start-fit" checked={fit === 'fit'} onChange={() => changeFit('fit')} /> Fit (whole picture, black edges)
            </label>
            <label>
              <input type="radio" name="start-fit" checked={fit === 'fill'} onChange={() => changeFit('fill')} /> Fill (crops the edges)
            </label>
            <label className="start-turn">
              Turn the file as the handheld shows it
              <select value={turn} onChange={(e) => changeTurn(Number(e.target.value) as Turn)}>
                <option value={0}>Not turned: it shows upright</option>
                <option value={90}>Shown turned 90° clockwise</option>
                <option value={180}>Shown turned 180°</option>
                <option value={270}>Shown turned 270° clockwise</option>
              </select>
            </label>
            <p className="muted small">
              The app cannot tell how your handheld shows the file. If it appears sideways, choose the turn that matches what you see.
            </p>
          </fieldset>
        )}
      </section>

      {preview?.planId && (
        <section className="start-block" aria-label="Preview">
          <h3>Preview</h3>
          <div className="start-pair">
            <figure>
              <img src={preview.asStored ? png(preview.asStored) : undefined} alt="The picture as stored in the file" />
              <figcaption>
                As stored in the file: {preview.shape ? `${preview.shape.width} by ${preview.shape.height}` : ''}
              </figcaption>
            </figure>
            <figure>
              <img src={preview.asSeen ? png(preview.asSeen) : undefined} alt="The picture as it will be seen" />
              <figcaption>
                As it will be seen{turn ? `, if the handheld turns it ${turn}°` : ''}: {preview.shown ? `${preview.shown.width} by ${preview.shown.height}` : ''}
              </figcaption>
            </figure>
          </div>
          <p>
            The new file is {(preview.bytes ?? 0).toLocaleString()} bytes.
            {preview.guessed ? ' This size is a guess, because there is no logo.bmp on the card.' : ''}
          </p>
          {preview.notes?.map((note) => (
            <p key={note} className="muted small">
              {note}
            </p>
          ))}
          <p className="inline-actions">
            <button type="button" className="primary" onClick={write} disabled={busy}>
              Write the picture
            </button>
            <button
              type="button"
              className="link"
              onClick={() => {
                setPreview(null)
                setPicked(null)
              }}
              disabled={busy}
            >
              Cancel
            </button>
          </p>
        </section>
      )}

      {message && <p className="start-problem" role="status">{message}</p>}
      {busy && (
        <p className="inline-actions">
          <button type="button" className="link" onClick={cancel}>
            Stop
          </button>
          {progress && <span className="muted small">{`${progress.done} of ${progress.total}`}</span>}
        </p>
      )}
    </>
  )
}

export const tool: ToolScreen = {
  id: 'start-picture',
  title: 'Start-up picture',
  summary: 'Change the picture the handheld shows when it starts, keeping the size the card already uses.',
  group: 'Pictures and sound',
  Screen
}
