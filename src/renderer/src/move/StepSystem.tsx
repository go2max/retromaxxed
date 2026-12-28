import { useEffect, useState } from 'react'
import { formatSize } from '../format'
import { imageReasonText, toolText } from './text'
import { move, type ImageResult, type SystemOption } from './useMove'
import { JobProgress, NextStep, type StepProps } from './MoveFlow'

/** Loads the systems that suit this card, with the board the card gives (or none). */
function useSystems(driveId: string) {
  const [data, setData] = useState<{ board: string | null; systems: SystemOption[] } | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let alive = true
    move
      .systems(driveId)
      .then((result) => alive && setData(result ?? { board: null, systems: [] }))
      .catch(() => alive && setFailed(true))
    return () => {
      alive = false
    }
  }, [driveId])
  return { data, failed }
}

/** Step 2: which maintained system. The list is in the project's order; nothing is marked best. */
export function StepSystem(props: StepProps) {
  const { driveId, view, apply } = props
  const { data, failed } = useSystems(driveId)
  const [busy, setBusy] = useState(false)

  const choose = async (systemId: string) => {
    setBusy(true)
    try {
      apply(await move.chooseSystem(driveId, systemId))
    } finally {
      setBusy(false)
    }
  }

  if (failed) return <p className="callout">The list of systems couldn't be read. Nothing was changed.</p>
  if (!data) return <p>Looking for systems that suit this card…</p>

  return (
    <div className="move-step-body">
      {data.board ? (
        <p>
          The board on this card is <strong>{data.board}</strong>.
        </p>
      ) : (
        <>
          <p>We can't tell which board this card is for from its files.</p>
          <p className="muted">
            The board name is printed on the circuit board inside the handheld. Only open the handheld if you are comfortable doing that. You don't need the name now: the handheld model is chosen later, in step 5.
          </p>
        </>
      )}
      {data.systems.length === 0 && (
        <p className="callout">
          {data.board
            ? "No maintained system lists this board. Check the project's pages for your handheld before you go on."
            : "No system can be suggested from the card alone. Check the project's pages for your handheld."}
        </p>
      )}
      <ul className="move-options">
        {data.systems.map((option) => {
          const chosen = view.systemId === option.system.id
          return (
            <li key={option.system.id} className="move-option">
              <div className="move-option-head">
                <h2>{option.system.name}</h2>
                {chosen && <span className="accent">Chosen</span>}
              </div>
              <p>{option.system.summary}</p>
              <p className="muted">{option.reason}</p>
              <ul className="rows">
                {option.boards.map((b) => (
                  <li key={b.board}>
                    <span className="row-name">{b.board}</span>
                    <span className="value">Status: {b.status}</span>
                  </li>
                ))}
              </ul>
              {option.system.warnings.map((w) => (
                <p key={w} className="callout">
                  {w}
                </p>
              ))}
              <p className="card-actions">
                <button className="link" onClick={() => void move.openLink(option.system.id, 'releases')}>
                  Release page
                </button>
                <button className="link" onClick={() => void move.openLink(option.system.id, 'guide')}>
                  Guide
                </button>
              </p>
              <p>
                <button className={chosen ? 'outline' : 'primary'} disabled={busy || chosen} onClick={() => void choose(option.system.id)}>
                  {chosen ? 'Chosen' : 'Choose this system'}
                </button>
              </p>
            </li>
          )
        })}
      </ul>
      <NextStep props={props} step={2} />
    </div>
  )
}

/** Step 3: download the image from the project's page, then check the file. */
export function StepDownload(props: StepProps) {
  const { driveId, view, apply, progressFor, clearProgress } = props
  const { data } = useSystems(driveId)
  const [result, setResult] = useState<ImageResult | null>(null)
  const [busy, setBusy] = useState(false)
  const [typed, setTyped] = useState('')
  const [compare, setCompare] = useState<string | null>(null)
  const checking = progressFor('image')
  const system = data?.systems.find((s) => s.system.id === view.systemId) ?? null

  const pick = async (practice: boolean) => {
    setBusy(true)
    setResult(null)
    try {
      const outcome = practice ? await move.practiceImage(driveId) : await move.pickImage(driveId)
      setResult(outcome)
      if (outcome.status === 'checked') apply(outcome.view)
    } catch {
      setResult({ status: 'failed', reason: 'other' })
    } finally {
      setBusy(false)
      clearProgress('image')
    }
  }

  const doCompare = async () => {
    const text = typed.trim()
    if (!text) return
    const outcome = await move.hashCheck(driveId, text)
    setCompare(outcome ? outcome.note : 'Nothing to compare.')
  }

  if (!view.systemId) return <p>Choose a system in step 2 first.</p>

  return (
    <div className="move-step-body">
      {system ? (
        <>
          <p>
            Download <strong>{system.system.name}</strong> from its release page. Save the file somewhere you can find it.
          </p>
          <p>
            <button className="outline" onClick={() => void move.openLink(system.system.id, 'releases')}>
              Open the release page
            </button>
          </p>
        </>
      ) : (
        <p className="muted">The system you chose isn't on the list for this card. Go back to step 2 and choose again.</p>
      )}
      {view.image ? (
        <p>
          Checked: <strong>{view.image.name}</strong> ({formatSize(view.image.size)}). {view.image.practice ? 'This is the practice image.' : ''}
        </p>
      ) : null}
      <p className="card-actions">
        {view.practice ? (
          <button className="outline" disabled={busy} onClick={() => void pick(true)}>
            Use the practice image
          </button>
        ) : (
          <button className="outline" disabled={busy} onClick={() => void pick(false)}>
            {view.image ? 'Choose another file' : 'Choose the file you downloaded'}
          </button>
        )}
        {checking && (
          <button className="link" onClick={() => void move.cancelCheck()}>
            Cancel the check
          </button>
        )}
      </p>
      <JobProgress progress={checking} label="Checking the file" />
      {result?.status === 'refused' && <p className="callout">{imageReasonText(result.reason)}</p>}
      {result?.status === 'cancelled' && <p className="muted">{imageReasonText('cancelled')}</p>}
      {result?.status === 'failed' && <p className="callout">{result.reason === 'tool' ? toolText() : imageReasonText('other')}</p>}
      {system?.system.publishedHash && (
        <section className="section">
          <h3>Compare with the published hash (optional)</h3>
          <p className="muted">
            The project publishes a {system.system.publishedHash.kind.toUpperCase()} hash of {system.system.publishedHash.of === 'download' ? 'the download' : 'the image'}. Paste it here to check the file.
          </p>
          <label className="block">
            <span className="row-name">Published hash</span>
            <input className="search" value={typed} onChange={(e) => setTyped(e.target.value)} spellCheck={false} />
          </label>
          <p>
            <button className="outline" disabled={!typed.trim() || !view.image} onClick={() => void doCompare()}>
              Compare
            </button>
          </p>
          {compare && (
            <p className="muted" role="status">
              {compare}
            </p>
          )}
        </section>
      )}
      <NextStep props={props} step={3} />
    </div>
  )
}
