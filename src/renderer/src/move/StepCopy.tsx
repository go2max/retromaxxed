import { SavePlaceLine } from '../SavePlaceLine'
import { useState } from 'react'
import type { MoveView } from '../../../main/move-state'
import { formatSize, fileCount } from '../format'
import { copyOutcomeText, secondsLeft, timeLeftText } from './text'
import { move, type CopyChoiceArg, type CopyPlanView, type Refused } from './useMove'
import { JobProgress, NextStep, type StepProps } from './MoveFlow'
import { HelpWord } from '../help/HelpWord'

/** Step 1: copy the games and saves to a folder on this computer. Read-only on the old card. */
export function StepCopy(props: StepProps) {
  const { driveId, view, apply, clearProgress, progressFor } = props
  const [plan, setPlan] = useState<CopyPlanView | null>(null)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<{ tone: 'good' | 'bad'; text: string } | null>(null)
  const copying = progressFor('copy')
  const copy = view.copy

  const run = async (label: string, job: () => Promise<unknown>) => {
    setBusy(true)
    setNote(null)
    try {
      await job()
    } catch {
      setNote({ tone: 'bad', text: `${label} couldn't be done. Nothing was changed.` })
    } finally {
      setBusy(false)
      clearProgress('copy')
    }
  }

  const [consoles, setConsoles] = useState<string[] | null>(null)
  const [picked, setPicked] = useState<Record<string, boolean>>({})

  /** A result that is a refusal shows its words; anything else is the new view. */
  const take = (result: MoveView | Refused | { status: 'failed'; why: string } | null) => {
    if (result && 'status' in result && result.status === 'refused') setNote({ tone: 'bad', text: result.text })
    else if (result && 'status' in result && result.status === 'failed') setNote({ tone: 'bad', text: 'That could not be changed. Nothing was changed.' })
    else apply(result as MoveView | null)
  }
  const choose = () => run('Choosing a folder', async () => take(await move.copyChoose(driveId)))
  const choice = (c: CopyChoiceArg, words: string) =>
    run('Changing what is copied', async () => {
      take(await move.copyChoice(driveId, c))
      setPlan(null)
      setNote({ tone: 'good', text: words })
    })
  const openConsoles = () =>
    run('Looking at the consoles', async () => {
      const list = await move.copyConsoles(driveId)
      setConsoles(list ?? [])
      setPicked(Object.fromEntries((list ?? []).map((c) => [c, true])))
    })
  const check = () =>
    run('Checking', async () => {
      setPlan(await move.copyPlan(driveId))
    })
  const start = () =>
    run('Copying', async () => {
      const result = await move.copyStart(driveId)
      if ('status' in result && result.status === 'refused') {
        setNote({ tone: 'bad', text: result.text })
        return
      }
      if ('why' in result) {
        setNote({ tone: 'bad', text: result.why === 'old-missing' ? 'Plug the old card in again, then carry on.' : result.why === 'no-room' ? 'There is not enough room in that folder. Nothing was changed.' : result.why === 'card-file-list' ? "This card's file list is damaged, so nothing was copied. Back up this card first." : 'The copy could not start. Nothing was changed.' })
        return
      }
      apply(result)
      const outcome = result.copy
      if (outcome.done) setNote({ tone: 'good', text: copyOutcomeText({ status: 'done', copied: outcome.copied, skipped: 0, bytes: plan?.bytes ?? 0, problems: outcome.problems }).body })
      else setNote({ tone: 'bad', text: 'Paused. Carry on when you are ready. Files already copied are kept.' })
    })
  const pause = () => void move.pause()
  const backup = () =>
    run('The backup', async () => {
      const result = await move.backup(driveId)
      if (result && 'why' in result) setNote({ tone: 'bad', text: result.why === 'card-file-list' ? "This card's file list is damaged. Nothing was changed on the card." : 'The backup could not be made. Nothing was changed on the card.' })
      else if (result?.status === 'incomplete') setNote({ tone: 'bad', text: `The backup was made, but ${result.missed.length} files couldn't be read. It is in the backup folder shown under Where backups are kept.` })
      else if (result?.status === 'complete') setNote({ tone: 'good', text: 'Backup finished and checked. It is in the backup folder shown under Where backups are kept.' })
      else setNote({ tone: 'bad', text: 'The backup did not finish. Nothing was changed on the card.' })
    })
  const skip = () => run('Skipping', async () => apply(await move.copySkip(driveId)))

  const seconds = copying ? secondsLeft(copying.samples, Date.now()) : null

  return (
    <div className="move-step-body">
      {copy.done ? (
        <p>
          Copied to <code>{copy.folder}</code>. Nothing was changed on the old card.
        </p>
      ) : (
        <>
          <p>
            Copy the games, saves, <HelpWord id="bios">BIOS files</HelpWord> and artwork from your old card to a folder on this computer. The old card is only read. Keep this folder: it is the safe copy.
          </p>
          {copy.folder ? (
            <p>
              Folder: <code>{copy.folder}</code>{' '}
              <button className="link" disabled={busy} onClick={() => void choose()}>
                Change folder
              </button>
            </p>
          ) : (
            <p>
              <button className="outline" disabled={busy} onClick={() => void choose()}>
                Choose a folder
              </button>
            </p>
          )}
          {copy.folder && !copying && (
            <>
              <p className="muted small">
                Copying: {copy.choice?.mode === 'saves' ? 'only the saves' : copy.choice?.mode === 'consoles' ? `only ${copy.choice.consoles.join(', ')}` : 'everything on the old card'}.
              </p>
              <p className="card-actions">
                <button className="outline" disabled={busy} onClick={() => void choice({ mode: 'all' }, 'Everything will be copied.')}>
                  Copy everything
                </button>
                <button className="outline" disabled={busy} onClick={() => void choice({ mode: 'saves' }, 'Only the saves will be copied.')}>
                  Copy only the saves
                </button>
                <button className="outline" disabled={busy} onClick={() => void openConsoles()}>
                  Choose consoles
                </button>
              </p>
              {consoles && (
                <fieldset className="check-consoles">
                  <legend>Consoles to copy</legend>
                  {consoles.length === 0 && <p className="muted">No console folders were found on the old card.</p>}
                  {consoles.map((c) => (
                    <p key={c}>
                      <label>
                        <input type="checkbox" checked={picked[c] !== false} onChange={(e) => setPicked({ ...picked, [c]: e.target.checked })} />{' '}
                        {c}
                      </label>
                    </p>
                  ))}
                  <p>
                    <button
                      className="outline"
                      disabled={busy || consoles.every((c) => picked[c] === false)}
                      onClick={() => {
                        const chosen = consoles.filter((c) => picked[c] !== false)
                        void choice({ mode: 'consoles', consoles: chosen }, `Only ${chosen.join(', ')} will be copied.`)
                        setConsoles(null)
                      }}
                    >
                      Use these consoles
                    </button>
                  </p>
                </fieldset>
              )}
              <p>
                <button className="outline" disabled={busy} onClick={() => void check()}>
                  Check what will be copied
                </button>
              </p>
            </>
          )}
          {plan?.status === 'ok' && (
            <ul className="rows">
              <li>
                <span className="row-name">Files</span>
                <span className="figure">{fileCount(plan.files ?? 0)}</span>
              </li>
              <li>
                <span className="row-name">Size</span>
                <span className="figure">{formatSize(plan.bytes ?? 0)}</span>
              </li>
              <li>
                <span className="row-name">Free space in the folder</span>
                <span className="figure">{plan.freeBytes == null ? 'Not known' : formatSize(plan.freeBytes)}</span>
              </li>
              {plan.existing ? (
                <li>
                  <span className="row-name">Already in the folder</span>
                  <span className="figure">{fileCount(plan.existing)}, left alone</span>
                </li>
              ) : null}
            </ul>
          )}
          {plan?.status === 'old-missing' && <p className="callout">Plug the old card in to check the copy.</p>}
          {plan?.refusal && <p className="callout">{plan.refusal}</p>}
          {plan?.tooBig && plan.tooBig.length > 0 && (
            <p className="muted">
              {plan.tooBig.length} file{plan.tooBig.length === 1 ? ' is' : 's are'} too big for this folder's format and will be left out.
            </p>
          )}
          {copy.folder && (
            <p className="card-actions">
              {copying ? (
                <button className="outline" onClick={pause}>
                  Pause
                </button>
              ) : (
                <button className="primary" disabled={busy || !plan || plan.status !== 'ok'} onClick={() => void start()}>
                  {copy.copied ? 'Carry on copying' : 'Copy now'}
                </button>
              )}
            </p>
          )}
          <JobProgress progress={copying} label="Copying" />
          {copying && <p className="muted small">{timeLeftText(seconds)}</p>}
          {!copy.done && (
            <p className="muted small">
              With one card reader, copy now: the games go to the new card from this computer. You can skip this only if you can plug in both cards at the same time in step 7.
            </p>
          )}
          {!copy.done && !copy.skipped && (
            <p>
              <button className="link" disabled={busy || copying !== null} onClick={() => void skip()}>
                Skip for now
              </button>
            </p>
          )}
          <p>
            <button className="link" disabled={busy || copying !== null} onClick={() => void backup()}>
              Also make a normal backup first
            </button>
          </p>
        </>
      )}
      {note && (
        <p className={note.tone === 'bad' ? 'callout' : 'muted'} role="status">
          {note.text}
        </p>
      )}
      {copy.done && <SavePlaceLine driveId={driveId} />}
      {copy.problems.length > 0 && (
        <details>
          <summary>{copy.problems.length} file{copy.problems.length === 1 ? '' : 's'} left out</summary>
          <ul className="problems">
            {copy.problems.map((p, i) => (
              <li key={i}>{p}</li>
            ))}
          </ul>
        </details>
      )}
      <NextStep props={props} step={1} label={copy.skipped && !copy.done ? 'Continue without copying' : 'Next'} />
    </div>
  )
}
