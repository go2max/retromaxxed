import { useCallback, useEffect, useId, useMemo, useState } from 'react'
import type { BorderContext, BordersRead, BorderSave } from '../../../core/border-card'
import { BORDER_CORES, BORDER_SCREENS, gameArea, type BorderCore, type BorderScreen, type BorderShape } from '../../../core/border'
import { BUSY_TEXT, REMOVED_TEXT } from './text'

/*
 * The Handheld tab's "Borders" section. A border is one PNG, the size of this card's screen, with a clear middle where
 * the game picture goes. The screen comes from the card; the screen shape comes from the card's saved choice for the
 * console (Screen shape, #64). The picture is checked when it is chosen and again when it is saved. Not checked on a
 * real handheld yet.
 */

const SHAPE_WORDS: Record<BorderShape, string> = { original: 'Original shape', fill: 'Fill the screen', integer: 'Sharp pixels' }

function sizeWords(screen: BorderScreen): string {
  return `${screen.width} by ${screen.height}`
}

type Load = { kind: 'loading' } | { kind: 'removed' } | { kind: 'failed'; text: string } | { kind: 'ok'; read: Extract<BordersRead, { status: 'ok' }> }

/*
 * `settingsVersion` is the handheld settings' version as last read: when the person saves the screen shape, the
 * border's check is read again, so the shape it is checked against is the card's current one.
 */
export function Borders({ driveId, settingsVersion }: { driveId: string; settingsVersion: string | null }) {
  const [load, setLoad] = useState<Load>({ kind: 'loading' })
  const [core, setCore] = useState<BorderCore>(BORDER_CORES[0].core)
  const [context, setContext] = useState<BorderContext | null | 'loading'>('loading')
  // The screen the person names, only used when the card does not give one.
  const [asked, setAsked] = useState<BorderScreen | null>(null)
  const [png, setPng] = useState<{ bytes: Uint8Array; screen: BorderScreen; shape: BorderShape } | null>(null)
  const [note, setNote] = useState<{ tone: 'ok' | 'warn'; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const idBase = useId()

  const reload = useCallback(async () => {
    const result: BordersRead | null = await window.studio.readBorders(driveId).catch(() => null)
    if (result === null) return setLoad({ kind: 'removed' })
    if (result.status === 'failed') return setLoad({ kind: 'failed', text: `The border list on the card could not be read. ${result.detail ?? ''}`.trim() })
    setLoad({ kind: 'ok', read: result })
  }, [driveId])

  // Reads the card's screen and shape. The last answer stays on screen until the new one comes (no flicker after a save).
  const readContext = useCallback(async (next: BorderCore) => {
    const found: BorderContext | null = await window.studio.borderContext(driveId, next).catch(() => null)
    setContext(found)
  }, [driveId])

  useEffect(() => {
    void reload()
  }, [reload])

  useEffect(() => {
    void readContext(core)
  }, [readContext, core, settingsVersion])

  const url = useMemo(() => (png ? URL.createObjectURL(new Blob([new Uint8Array(png.bytes)], { type: 'image/png' })) : null), [png])
  useEffect(() => () => {
    if (url) URL.revokeObjectURL(url)
  }, [url])

  if (load.kind === 'loading') return null
  if (load.kind === 'removed') return <p className="callout">{REMOVED_TEXT}</p>
  const header = (
    <>
      <h2 id="hh-borders">Borders</h2>
      <p>A border is a picture with a clear middle, drawn around one console’s games. It is the size of the handheld’s screen.</p>
    </>
  )
  if (load.kind === 'failed') return <section className="section borders" aria-labelledby="hh-borders">{header}<p className="callout">{load.text}</p></section>

  const row = load.read.rows.find((r) => r.core === core) ?? null
  const version = load.read.version
  const screen: BorderScreen | null = context === 'loading' || context === null ? null : context.screen
  const shape = context === 'loading' || context === null ? null : context.shape
  // The screen to check against: the card's, else the one the person named.
  const useScreen = screen ?? asked
  const shapeOk = shape === 'original' || shape === 'integer'
  const canChoose = useScreen !== null && shapeOk && !busy
  const box = useScreen && shape ? gameArea(core, useScreen, shape) : null
  const previewScreen = png?.screen ?? useScreen

  // A border checked for another screen or shape is said so in one line, with a check again.
  const mismatch = row && useScreen && shape
    ? row.screen.width !== useScreen.width || row.screen.height !== useScreen.height || row.shape !== shape
    : false
  const checkedWords = row ? `It was checked for ${sizeWords(row.screen)} and ${SHAPE_WORDS[row.shape]}.` : ''

  async function choose(): Promise<void> {
    setNote(null)
    const result = await window.studio.pickBorder(driveId, core, asked).catch(() => null)
    if (result === null) return setNote({ tone: 'warn', text: REMOVED_TEXT })
    if (result.status === 'cancelled') return
    if (result.status === 'refused') return setNote({ tone: 'warn', text: `Not used: ${result.reason}` })
    setPng({ bytes: result.png, screen: result.screen, shape: result.shape })
    setNote({ tone: 'ok', text: 'This picture passes the checks. Look at the preview, then set it.' })
  }

  async function save(bytes: Uint8Array | null): Promise<void> {
    setBusy(true)
    setNote(null)
    const outcome: BorderSave | { status: 'failed'; reason: 'refused'; detail: string } | { status: 'busy' } | null = await window.studio
      .saveBorder(driveId, core, bytes, version, asked)
      .catch(() => null)
    setBusy(false)
    if (outcome === null) return setNote({ tone: 'warn', text: REMOVED_TEXT })
    if (outcome.status === 'busy') return setNote({ tone: 'warn', text: BUSY_TEXT })
    if (outcome.status === 'changed') {
      await reload()
      return setNote({ tone: 'warn', text: 'The card changed since it was read. Nothing was saved. Look again, then save.' })
    }
    if (outcome.status === 'done') {
      setPng(null)
      await reload()
      return setNote({ tone: 'ok', text: bytes ? 'Saved. The handheld sets this border at its next start.' : 'Off. The handheld takes this border away at its next start.' })
    }
    setNote({ tone: 'warn', text: outcome.status === 'failed' && 'detail' in outcome && outcome.detail ? `Not saved: ${outcome.detail}` : 'Not saved. Try again.' })
  }

  async function checkAgain(): Promise<void> {
    setBusy(true)
    setNote(null)
    const outcome = await window.studio.recheckBorder(driveId, core, version, asked).catch(() => null)
    setBusy(false)
    if (outcome === null) return setNote({ tone: 'warn', text: REMOVED_TEXT })
    if (outcome.status === 'busy') return setNote({ tone: 'warn', text: BUSY_TEXT })
    if (outcome.status === 'refused') return setNote({ tone: 'warn', text: `The border does not pass for this shape: ${outcome.reason}` })
    if (outcome.status === 'changed') {
      await reload()
      return setNote({ tone: 'warn', text: 'The card changed since it was read. Nothing was changed. Look again.' })
    }
    if (outcome.status === 'done') {
      await reload()
      return setNote({ tone: 'ok', text: 'Checked again. The border passes for the current screen and shape.' })
    }
    setNote({ tone: 'warn', text: 'Not checked. Try again.' })
  }

  return (
    <section className="section borders" aria-labelledby="hh-borders">
      {header}
      <div className="layout-fields">
        <label htmlFor={`${idBase}-core`} className="small">Console</label>{' '}
        <select id={`${idBase}-core`} value={core} onChange={(e) => { setContext('loading'); setCore(e.target.value as BorderCore); setPng(null); setNote(null); setAsked(null) }}>
          {BORDER_CORES.map((c) => <option key={c.core} value={c.core}>{c.core}</option>)}
        </select>
      </div>

      {context === 'loading' && <p className="muted small">Reading the card’s screen and shape…</p>}
      {context !== 'loading' && context !== null && screen && (
        <p className="small">The handheld’s screen is {sizeWords(screen)}, read from the card.</p>
      )}
      {context !== 'loading' && context !== null && !screen && (
        <fieldset className="layout-target">
          <legend className="small">The app can’t tell this card’s screen size. Which screen does the handheld have?</legend>
          {BORDER_SCREENS.map((s) => (
            <label key={`${s.width}x${s.height}`} className="check-line">
              <input type="radio" name={`${idBase}-screen`} checked={asked?.width === s.width && asked.height === s.height} onChange={() => { setAsked(s); setPng(null) }} />{' '}
              <span>{sizeWords(s)}</span>
            </label>
          ))}
        </fieldset>
      )}
      {context !== 'loading' && context !== null && shape === null && (
        <p className="callout">This console’s screen shape is “leave as it is”. Choose Original shape or Sharp pixels for it in Screen shape, so the border can be checked.</p>
      )}
      {context !== 'loading' && shape === 'fill' && (
        <p className="callout">With “Fill the screen” the game picture covers the whole screen, so a border cannot show. Choose Original shape or Sharp pixels in Screen shape.</p>
      )}
      {context !== 'loading' && shape !== null && shape !== 'fill' && <p className="small">Game picture: {SHAPE_WORDS[shape]}.</p>}

      {row && <p className="small">A border is set for this console. {checkedWords}</p>}
      {row && mismatch && (
        <p className="callout">
          The screen or screen shape has changed since this border was checked. <button type="button" className="link" disabled={busy} onClick={() => void checkAgain()}>Check it again</button>
        </p>
      )}
      {!row && <p className="muted small">No border is set for this console.</p>}

      <div className="console-save">
        <button type="button" onClick={() => void choose()} disabled={!canChoose}>Choose a PNG</button>
      </div>

      {url && previewScreen && box && (
        <div className="border-preview" role="img" aria-label={`Preview: the border over a grey game picture for ${core}`}>
          <div className="border-screen" style={{ aspectRatio: `${previewScreen.width} / ${previewScreen.height}` }}>
            <div className="border-game" style={{ left: `${(box.x / previewScreen.width) * 100}%`, top: `${(box.y / previewScreen.height) * 100}%`, width: `${(box.width / previewScreen.width) * 100}%`, height: `${(box.height / previewScreen.height) * 100}%` }} />
            <img className="border-png" src={url} alt="" />
          </div>
          <p className="muted small">The grey part is the game picture, at its own shape on a {sizeWords(previewScreen)} screen.</p>
        </div>
      )}

      <p className="muted small">Not checked on a real handheld yet.</p>

      <div className="console-save" role="region" aria-label="Save the border">
        <p className="console-save-state" aria-live="polite">{note?.text ?? ''}</p>
        {row && <button type="button" className="link" disabled={busy} onClick={() => void save(null)}>Off</button>}
        <button type="button" className="primary" disabled={busy || png === null} onClick={() => void (png && save(png.bytes))}>Set this border</button>
      </div>
    </section>
  )
}
