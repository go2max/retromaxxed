import { useState } from 'react'
import { fileCount, formatSize } from '../../format'
import type { ToolScreen, ToolScreenProps } from '../index'
import './tool.css'

interface Offer {
  id: number
  console: string
  archive: string
  bytes: number
  files: { name: string; bytes: number }[]
}

interface Skipped {
  consoleName: string
  archiveName: string
  reason: string
}

interface Scan {
  planId: string
  freeBytes: number
  fat: boolean
  offers: Offer[]
  skipped: Skipped[]
  notes: string[]
}

interface Outcome {
  status: 'done' | 'failed' | 'interrupted'
  files: number
  message: string
  setAside?: { changeId: string; archives: number }
}

interface SetAsidePreview {
  status: 'preview' | 'failed'
  message?: string
  planId?: string
  archives?: { console: string; name: string; bytes: number }[]
  bytes?: number
}

interface SetAsideOutcome {
  status: 'done' | 'failed' | 'interrupted'
  message: string
}

type Stage = 'start' | 'scanning' | 'listed' | 'confirm' | 'unpacking' | 'done'

const MESSAGES: Record<string, string> = {
  busy: 'Something else is using the card. Wait for it to finish, then try again.',
  'card-gone': 'The card was taken out. Put it back in and try again.',
  cancelled: 'Stopped. Nothing was unpacked, and nothing is left behind.',
  failed: "That didn't work. Try again, and check the card is still in. Nothing was left behind.",
  'card-removed': 'The card was taken out. Nothing was unpacked.'
}

function Screen({ run, cancel, progress }: ToolScreenProps) {
  const [stage, setStage] = useState<Stage>('start')
  const [scan, setScan] = useState<Scan | null>(null)
  const [chosen, setChosen] = useState<Set<number>>(new Set())
  const [message, setMessage] = useState<string | null>(null)
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  const [preview, setPreview] = useState<SetAsidePreview | null>(null)
  const [asideDone, setAsideDone] = useState<SetAsideOutcome | null>(null)
  const [asideBusy, setAsideBusy] = useState(false)

  // Offered only after the unpack finished and read back. Off unless the person presses the buttons below.
  const previewAside = async (changeId: string) => {
    setAsideBusy(true)
    setPreview(null)
    const result = await run('previewSetAside', { changeId })
    setAsideBusy(false)
    if (!result.ok) {
      setAsideDone({ status: 'failed', message: MESSAGES[result.reason] ?? MESSAGES.failed! })
      return
    }
    const value = result.value as SetAsidePreview
    if (value.status !== 'preview') {
      setAsideDone({ status: 'failed', message: value.message ?? MESSAGES.failed! })
      return
    }
    setPreview(value)
  }

  const setAsideNow = async () => {
    if (!preview?.planId) return
    setAsideBusy(true)
    const result = await run('setAside', { planId: preview.planId })
    setAsideBusy(false)
    setPreview(null)
    if (!result.ok) {
      setAsideDone({ status: 'failed', message: MESSAGES[result.reason] ?? MESSAGES.failed! })
      return
    }
    setAsideDone(result.value as SetAsideOutcome)
  }

  const look = async () => {
    setStage('scanning')
    setMessage(null)
    setOutcome(null)
    const result = await run('scan')
    if (!result.ok) {
      setStage('start')
      setMessage(MESSAGES[result.reason] ?? MESSAGES.failed!)
      return
    }
    const value = result.value as Scan
    setScan(value)
    setChosen(new Set(value.offers.map((o) => o.id)))
    setStage('listed')
  }

  const unpack = async () => {
    if (!scan) return
    setStage('unpacking')
    setMessage(null)
    const ids = scan.offers.filter((o) => chosen.has(o.id)).map((o) => o.id)
    const result = await run('unpack', { planId: scan.planId, ids })
    if (!result.ok) {
      setStage('listed')
      setScan(null)
      setMessage(MESSAGES[result.reason] ?? MESSAGES.failed!)
      return
    }
    setScan(null)
    setPreview(null)
    setAsideDone(null)
    setOutcome(result.value as Outcome)
    setStage('done')
  }

  const toggle = (id: number, on: boolean) => {
    setChosen((current) => {
      const next = new Set(current)
      if (on) next.add(id)
      else next.delete(id)
      return next
    })
    setStage((current) => (current === 'confirm' ? 'listed' : current))
  }

  const busy = stage === 'scanning' || stage === 'unpacking'
  const picked = scan ? scan.offers.filter((o) => chosen.has(o.id)) : []
  const pickedBytes = picked.reduce((sum, o) => sum + o.bytes, 0)
  const pickedFiles = picked.reduce((sum, o) => sum + o.files.length, 0)
  const tooBig = scan !== null && pickedBytes > scan.freeBytes

  return (
    <>
      {message && <p role="status">{message}</p>}

      {stage === 'start' && (
        <button type="button" className="primary" onClick={look}>
          Look for zipped games
        </button>
      )}

      {stage === 'scanning' && (
        <>
          <p className="muted">Looking through the card. Nothing is changed.</p>
          <p>
            <button type="button" className="link" onClick={cancel}>
              Stop
            </button>
          </p>
        </>
      )}

      {(stage === 'listed' || stage === 'confirm') && scan && (
        <>
          {scan.offers.length === 0 ? (
            <p>No zipped or 7z games need unpacking.</p>
          ) : (
            <>
              <p>
                {scan.offers.length} {scan.offers.length === 1 ? 'archive' : 'archives'} can be unpacked:{' '}
                {fileCount(scan.offers.reduce((sum, o) => sum + o.files.length, 0))},{' '}
                {formatSize(scan.offers.reduce((sum, o) => sum + o.bytes, 0))}. The card has {formatSize(scan.freeBytes)} free.
              </p>
              <p className="inline-actions">
                <button type="button" className="link" onClick={() => setChosen(new Set(scan.offers.map((o) => o.id)))} disabled={busy}>
                  Choose all
                </button>
                <button type="button" className="link" onClick={() => setChosen(new Set())} disabled={busy}>
                  Choose none
                </button>
              </p>
              <ul className="rows unpack-list">
                {scan.offers.map((offer) => (
                  <li key={offer.id} className="unpack-row">
                    <label className="unpack-pick">
                      <input
                        type="checkbox"
                        checked={chosen.has(offer.id)}
                        disabled={busy}
                        onChange={(event) => toggle(offer.id, event.target.checked)}
                      />
                      <span>
                        <span className="row-name">{offer.archive}</span>
                        <span className="muted small block">
                          In {offer.console}: {offer.files.map((f) => `${f.name} (${formatSize(f.bytes)})`).join(', ')}
                        </span>
                      </span>
                    </label>
                    <span className="muted figure">{formatSize(offer.bytes)}</span>
                  </li>
                ))}
              </ul>
              <p className="muted small">The original archives stay on the card and still take up their space.</p>
            </>
          )}

          {scan.skipped.length > 0 && (
            <>
              <p className="muted small unpack-skipped-head">Not unpacked</p>
              <ul className="muted small unpack-skipped">
                {scan.skipped.map((s, i) => (
                  <li key={`${s.consoleName}-${s.archiveName}-${i}`}>
                    {s.archiveName} in {s.consoleName}: {s.reason}
                  </li>
                ))}
              </ul>
            </>
          )}
          {scan.notes.map((note) => (
            <p key={note} className="muted small">
              {note}
            </p>
          ))}

          {scan.offers.length > 0 && (
            <p className="inline-actions">
              {tooBig ? (
                <span className="small">
                  These need {formatSize(pickedBytes)}, but the card has {formatSize(scan.freeBytes)} free.
                </span>
              ) : (
                <span className="muted small">
                  {pickedFiles === 0 ? 'Nothing chosen.' : `${fileCount(pickedFiles)}, ${formatSize(pickedBytes)} chosen.`}
                </span>
              )}
              {stage === 'listed' && (
                <button
                  type="button"
                  className="primary"
                  disabled={picked.length === 0 || tooBig}
                  onClick={() => setStage('confirm')}
                >
                  Unpack {picked.length} {picked.length === 1 ? 'archive' : 'archives'}
                </button>
              )}
            </p>
          )}

          {stage === 'confirm' && (
            <div className="confirm">
              <p>
                Unpack {picked.length} {picked.length === 1 ? 'archive' : 'archives'} ({fileCount(pickedFiles)},{' '}
                {formatSize(pickedBytes)})?
              </p>
              <p className="muted small">
                The files go next to each archive. Nothing already on the card is replaced. History can take them back.
              </p>
              <div className="inline-actions">
                <button type="button" className="primary" onClick={unpack}>
                  Unpack these
                </button>
                <button type="button" className="outline" onClick={() => setStage('listed')}>
                  Back
                </button>
              </div>
            </div>
          )}
        </>
      )}

      {stage === 'unpacking' && (
        <div className="backup-progress">
          {progress ? (
            <progress max={progress.total || 1} value={progress.done} aria-label="Unpacking" />
          ) : (
            <progress aria-label="Unpacking" />
          )}
          <p className="muted small">
            {progress
              ? `Unpacked ${formatSize(progress.done)} of ${formatSize(progress.total)}…`
              : 'Starting…'}
          </p>
          <p>
            <button type="button" className="link" onClick={cancel}>
              Stop
            </button>
          </p>
        </div>
      )}

      {stage === 'done' && outcome && (
        <>
          <p role="status">{outcome.message}</p>

          {outcome.status === 'done' && outcome.setAside && asideDone === null && (
            <section className="set-aside" aria-labelledby="set-aside-head">
              <h3 id="set-aside-head">Set the original archive aside?</h3>
              <p className="muted small">
                This is off unless you choose it. The archive moves into a folder on this card, and the unpacked games stay
                where they are. It is a separate change in History, so you can undo it there on its own.
              </p>
              {preview === null ? (
                <p>
                  <button
                    type="button"
                    className="outline"
                    disabled={asideBusy}
                    onClick={() => previewAside(outcome.setAside!.changeId)}
                  >
                    Preview
                  </button>
                </p>
              ) : (
                <>
                  <ul className="rows">
                    {(preview.archives ?? []).map((a) => (
                      <li key={`${a.console}-${a.name}`}>
                        <span className="row-name">{a.name}</span>
                        <span className="muted small block">In {a.console}, {formatSize(a.bytes)}</span>
                      </li>
                    ))}
                  </ul>
                  <div className="inline-actions">
                    <button type="button" className="primary" disabled={asideBusy} onClick={setAsideNow}>
                      Set aside {preview.archives?.length === 1 ? 'this archive' : 'these archives'}
                    </button>
                    <button type="button" className="outline" disabled={asideBusy} onClick={() => setPreview(null)}>
                      Keep them
                    </button>
                  </div>
                </>
              )}
            </section>
          )}

          {asideDone !== null && <p role="status">{asideDone.message}</p>}

          <p>
            <button type="button" className="outline" onClick={look}>
              Look again
            </button>
          </p>
        </>
      )}
    </>
  )
}

export const tool: ToolScreen = {
  id: 'unpack-games',
  title: 'Unpack zipped games',
  summary: 'Unpacks zipped games that the handheld cannot read yet, such as a zipped PSP game. The original archive stays on the card.',
  group: 'Games',
  Screen
}
