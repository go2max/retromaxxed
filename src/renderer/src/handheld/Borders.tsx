import { useCallback, useEffect, useId, useMemo, useState } from 'react'
import type { BordersRead, BorderSave } from '../../../core/border-card'
import { BORDER_CORES, gameArea, type BorderCore } from '../../../core/border'
import { BUSY_TEXT, REMOVED_TEXT } from './text'

/*
 * The Handheld tab's "Borders" section. A border is one PNG (640 by 480, see-through middle) that the person chooses for
 * one console. The picture is checked when it is chosen and again when it is saved. The preview shows the PNG over a
 * plain grey game picture. Off takes the console out of the list; the handheld removes its copy at its next start.
 * Not checked on a real handheld yet.
 */

type Load = { kind: 'loading' } | { kind: 'removed' } | { kind: 'failed'; text: string } | { kind: 'ok'; cores: BorderCore[]; version: string | null }

export function Borders({ driveId }: { driveId: string }) {
  const [load, setLoad] = useState<Load>({ kind: 'loading' })
  const [core, setCore] = useState<BorderCore>(BORDER_CORES[0].core)
  const [png, setPng] = useState<Uint8Array | null>(null)
  const [note, setNote] = useState<{ tone: 'ok' | 'warn'; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const idBase = useId()

  const reload = useCallback(async () => {
    const result: BordersRead | null = await window.studio.readBorders(driveId).catch(() => null)
    if (result === null) return setLoad({ kind: 'removed' })
    if (result.status === 'failed') return setLoad({ kind: 'failed', text: `The border list on the card could not be read. ${result.detail ?? ''}`.trim() })
    setLoad({ kind: 'ok', cores: result.cores, version: result.version })
  }, [driveId])

  useEffect(() => {
    void reload()
  }, [reload])

  const url = useMemo(() => (png ? URL.createObjectURL(new Blob([new Uint8Array(png)], { type: 'image/png' })) : null), [png])
  useEffect(() => () => {
    if (url) URL.revokeObjectURL(url)
  }, [url])

  if (load.kind === 'loading') return null
  if (load.kind === 'removed') return <p className="callout">{REMOVED_TEXT}</p>
  const header = (
    <>
      <h2 id="hh-borders">Borders</h2>
      <p>A border is a picture with a clear middle, drawn around one console’s games. Choose a PNG of 640 by 480 pixels.</p>
    </>
  )
  if (load.kind === 'failed') return <section className="section borders" aria-labelledby="hh-borders">{header}<p className="callout">{load.text}</p></section>

  const area = gameArea(core)
  const onList = load.cores.includes(core)

  async function choose(): Promise<void> {
    setNote(null)
    const result = await window.studio.pickBorder(driveId, core).catch(() => null)
    if (result === null) return setNote({ tone: 'warn', text: REMOVED_TEXT })
    if (result.status === 'cancelled') return
    if (result.status === 'refused') return setNote({ tone: 'warn', text: `Not used: ${result.reason}` })
    setPng(result.png)
    setNote({ tone: 'ok', text: 'This picture passes the checks. Look at the preview, then set it.' })
  }

  async function save(bytes: Uint8Array | null): Promise<void> {
    setBusy(true)
    setNote(null)
    const outcome: BorderSave | { status: 'failed'; reason: 'refused'; detail: string } | { status: 'busy' } | null = await window.studio
      .saveBorder(driveId, core, bytes, load.kind === 'ok' ? load.version : null)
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

  return (
    <section className="section borders" aria-labelledby="hh-borders">
      {header}
      <div className="layout-fields">
        <label htmlFor={`${idBase}-core`} className="small">Console</label>{' '}
        <select id={`${idBase}-core`} value={core} onChange={(e) => { setCore(e.target.value as BorderCore); setPng(null); setNote(null) }}>
          {BORDER_CORES.map((c) => <option key={c.core} value={c.core}>{c.core}</option>)}
        </select>{' '}
        <span className="muted small">{onList ? 'A border is set.' : 'No border.'}</span>
      </div>

      <div className="console-save">
        <button type="button" onClick={() => void choose()} disabled={busy}>Choose a PNG</button>
      </div>

      {url && area && (
        <div className="border-preview" role="img" aria-label={`Preview: the border over a grey game picture for ${core}`}>
          <div className="border-screen">
            <div className="border-game" style={{ left: `${(area.x / 640) * 100}%`, top: `${(area.y / 480) * 100}%`, width: `${(area.width / 640) * 100}%`, height: `${(area.height / 480) * 100}%` }} />
            <img className="border-png" src={url} alt="" />
          </div>
          <p className="muted small">The grey part is the game picture, at its own shape.</p>
        </div>
      )}

      <p className="muted small">Not checked on a real handheld yet.</p>

      <div className="console-save" role="region" aria-label="Save the border">
        <p className="console-save-state" aria-live="polite">{note?.text ?? ''}</p>
        {onList && <button type="button" className="link" disabled={busy} onClick={() => void save(null)}>Off</button>}
        <button type="button" className="primary" disabled={busy || png === null} onClick={() => void (png && save(png))}>Set this border</button>
      </div>
    </section>
  )
}
