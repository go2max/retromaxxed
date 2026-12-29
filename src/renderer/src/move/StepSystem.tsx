import { useEffect, useState } from 'react'
import { formatSize } from '../format'
import { imageReasonText, toolText } from './text'
import { move, type ImageResult, type SystemOption } from './useMove'
import type { HashOutcome } from '../../../core/os-image'
import { JobProgress, NextStep, type StepProps } from './MoveFlow'
import { useHelpLevel } from '../help-level/useHelpLevel'
import { MoreChoices } from '../help-level/MoreChoices'
import { DownloadPanel } from './DownloadPanel'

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
  const { level, loaded } = useHelpLevel()

  // "Do it for me": fill in the system when the app can tell (the main process decides; see move:fill-system).
  useEffect(() => {
    if (!loaded || level !== 'auto') return
    let alive = true
    move
      .fillSystem(driveId)
      .then((next) => alive && next && apply(next))
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [driveId, level, loaded, apply])

  const choose = async (systemId: string) => {
    setBusy(true)
    try {
      apply(await move.chooseSystem(driveId, systemId))
    } finally {
      setBusy(false)
    }
  }

  /** One system. The filled-in one gets its reason in one line; the others are listed as today. */
  const renderOption = (option: SystemOption, chosen: boolean, kind: 'filled' | 'list') => {
    return (
          <li key={option.system.id} className="move-option">
            <div className="move-option-head">
              <h2>{option.system.name}</h2>
              {chosen && <span className="accent">Chosen</span>}
            </div>
            <p>{option.system.summary}</p>
            {kind === 'filled' && <p className="muted">{view.practice ? 'From the sample card' : 'From this card'}: its board is {view.systemFrom}.</p>}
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
  }

  if (failed) return <p className="callout">The list of systems couldn't be read. Nothing was changed.</p>
  if (!data) return <p>Looking for systems that suit this card…</p>

  const filledOption = level === 'auto' && view.systemFrom !== null ? data.systems.find((o) => o.system.id === view.systemId) ?? null : null
  const others = filledOption ? data.systems.filter((o) => o.system.id !== filledOption.system.id) : data.systems

  return (
    <div className="move-step-body">
      {data.board && view.practice ? (
        <p>
          The sample card's board is <strong>{data.board}</strong>. This is made up for practice: a real card's board is read from the card.
        </p>
      ) : data.board ? (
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
      {filledOption ? (
        <>
          <p className="muted">Chosen for you {view.practice ? 'from the sample card' : 'from this card'}. To pick another, use Other systems below.</p>
          {renderOption(filledOption, true, 'filled')}
          <MoreChoices title="Other systems">
            <ul className="move-options">{others.map((option) => renderOption(option, false, 'list'))}</ul>
          </MoreChoices>
        </>
      ) : (
        <ul className="move-options">{data.systems.map((option) => renderOption(option, view.systemId === option.system.id, 'list'))}</ul>
      )}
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
  const [comparing, setComparing] = useState(false)
  const [compare, setCompare] = useState<HashOutcome | null>(null)
  const checking = progressFor('image')
  const system = data?.systems.find((s) => s.system.id === view.systemId) ?? null
  const published = system?.system.publishedHash ?? null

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
    setComparing(true)
    setCompare(null)
    try {
      setCompare(await move.hashCheck(driveId, text))
      const fresh = await move.view(driveId)
      if (fresh) apply(fresh)
    } catch {
      setCompare({ status: 'nothing-to-compare', algorithm: null, matched: null, note: "The hash couldn't be compared. Nothing was changed.", warning: null, computed: [] })
    } finally {
      setComparing(false)
      clearProgress('image')
    }
  }

  const tickUnchecked = async (on: boolean) => {
    const fresh = await move.acknowledgeUnchecked(driveId, on)
    if (fresh) apply(fresh)
  }

  if (!view.systemId) return <p>Choose a system in step 2 first.</p>

  // The last comparison made now, or the one kept for this file. Only a real match is ever called a match.
  const shown = compare ?? view.hash
  const matched = shown?.status === 'matches'
  const refused = shown?.status === 'does-not-match'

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
          <DownloadPanel driveId={driveId} systemId={system.system.id} apply={apply} />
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
      <JobProgress progress={checking} label={comparing ? 'Computing the hash' : 'Checking the file'} />
      {result?.status === 'refused' && <p className="callout">{imageReasonText(result.reason)}</p>}
      {result?.status === 'cancelled' && <p className="muted">{imageReasonText('cancelled')}</p>}
      {result?.status === 'failed' && <p className="callout">{result.reason === 'tool' ? toolText() : imageReasonText('other')}</p>}
      {view.image && (
        <section className="section">
          <h3>Check the file</h3>
          <p className="muted">
            {published
              ? `The project publishes a ${published.kind === 'sha1' ? 'SHA-1' : published.kind === 'sha256' ? 'SHA-256' : 'MD5'} hash of ${published.of === 'download' ? 'the download' : 'the image'}. Paste it here.`
              : 'The project publishes no hash. You can paste one from another source, or go on without a check.'}{' '}
            SHA-256 and SHA-1 are the usual ones. An MD5 is compared only when a project publishes nothing else, and it catches a bad download, not a tampered one.
          </p>
          <label className="block">
            <span className="row-name">Hash</span>
            <input className="search" value={typed} onChange={(e) => setTyped(e.target.value)} spellCheck={false} />
          </label>
          <p>
            <button className="outline" disabled={!typed.trim() || comparing || busy} onClick={() => void doCompare()}>
              Compare
            </button>
          </p>

          {matched && (
            <p role="status">
              <strong>Matches.</strong> {shown?.note}
            </p>
          )}
          {refused && (
            <p className="callout" role="status">
              <strong>Does not match.</strong> {shown?.note} This file can't be written. Download it again, then check it.
            </p>
          )}
          {shown && !matched && !refused && (
            <p className="muted" role="status">
              {shown.note}
            </p>
          )}
          {!shown && (
            <p className="muted" role="status">
              Not checked. Nothing has been compared with a hash yet.
            </p>
          )}
          {shown?.warning && <p className="muted">{shown.warning}</p>}

          {shown && shown.computed.length > 0 && (
            <div>
              <p className="muted">The hashes of the file, to compare by hand:</p>
              {shown.computed.map((f) => (
                <div key={f.role + f.name} className="hairline-block">
                  <p>
                    <span className="row-name">{f.role === 'image' ? 'The .img file' : 'The file you downloaded'}</span> {f.name}
                  </p>
                  <p>
                    <span className="muted">SHA-256</span> <code className="hw-hash">{f.hashes.sha256}</code>
                  </p>
                  <p>
                    <span className="muted">SHA-1</span> <code className="hw-hash">{f.hashes.sha1}</code>
                  </p>
                  <p>
                    <span className="muted">MD5</span> <code className="hw-hash">{f.hashes.md5}</code>
                  </p>
                </div>
              ))}
            </div>
          )}

          {!matched && !refused && (
            <label className="check">
              <input type="checkbox" checked={view.uncheckedOk} onChange={(e) => void tickUnchecked(e.target.checked)} />
              <span>I understand this file is not checked against a published hash, and I still want to go on.</span>
            </label>
          )}
        </section>
      )}
      <NextStep props={props} step={3} />
    </div>
  )
}
