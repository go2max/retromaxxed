import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import type { CardReport } from '../../../core/types'
import type { MoveView } from '../../../main/move-state'
import { percent, STEP_TITLES, STEP_WORDS, stageText, type StepWord } from './text'
import { move, useProgress, type Progress, type ProgressKind } from './useMove'
import { StepCopy } from './StepCopy'
import { StepSystem, StepDownload } from './StepSystem'
import { StepWrite } from './StepWrite'
import { StepHandheld } from './StepHandheld'
import { StepStart, StepGames } from './StepStartGames'
import { ComputerCheck } from './ComputerCheck'

/** What every step gets. The step never sends a path or a folder: those come from dialogs in the main process. */
export interface StepProps {
  driveId: string
  view: MoveView
  /** Replaces the flow's view with the one the main process returned. Null is ignored. */
  apply: (view: MoveView | null) => void
  /** Moves to a step, if it is allowed. */
  goTo: (step: number) => void
  progress: Progress | null
  clearProgress: (kind?: ProgressKind) => void
  /** Progress for one job kind, or null when another job is running. */
  progressFor: (kind: ProgressKind) => Progress | null
}

/** Whether a step's work is finished. Matches the main process's rules. */
export function stepDone(view: MoveView, step: number): boolean {
  switch (step) {
    case 1:
      return view.copy.done || view.copy.skipped
    case 2:
      return view.systemId !== null
    // Done only once the file is matched, or the person has ticked that it goes on unchecked. A mismatch is never done.
    case 3:
      return view.image !== null && (view.hash?.status === 'matches' || view.uncheckedOk)
    case 4:
      return view.written !== null
    case 5:
      return view.model !== null
    case 6:
      return view.started
    case 7:
      return view.bring !== null
    default:
      return false
  }
}

export function stepWord(view: MoveView, step: number): StepWord {
  if (step === 1 && view.copy.skipped && !view.copy.done) return 'skipped'
  if (stepDone(view, step)) return 'done'
  return step <= view.furthest ? 'open' : 'not-yet'
}

export function MoveFlow({ card, onExit }: { card: CardReport; onExit: () => void }) {
  const driveId = card.driveId
  const practice = card.isSample
  const [view, setView] = useState<MoveView | null>(null)
  const [status, setStatus] = useState<'loading' | 'ready' | 'not-arkos' | 'gone' | 'error'>('loading')
  const [open, setOpen] = useState<number | null>(null)
  const [confirmOver, setConfirmOver] = useState(false)
  // Keyboard: the question opens on "Keep going"; when it closes, focus goes back to the button that opened it.
  const overOpener = useRef<HTMLButtonElement>(null)
  const overKeep = useRef<HTMLButtonElement>(null)
  const overWasOpen = useRef(false)
  useEffect(() => {
    if (confirmOver) overKeep.current?.focus()
    else if (overWasOpen.current) overOpener.current?.focus()
    overWasOpen.current = confirmOver
  }, [confirmOver])
  const { progress, clear } = useProgress()
  // A big card takes a while to look at: after 10 seconds the page says so and offers Stop, so it never waits for ever.
  const [slow, setSlow] = useState(false)

  useEffect(() => {
    let alive = true
    const slowTimer = window.setTimeout(() => alive && setSlow(true), 10_000)
    move
      .begin(driveId)
      .then((result) => {
        if (!alive) return
        if (result.status === 'ok') {
          setView(result.view)
          setOpen(result.view.step)
          setStatus('ready')
        } else {
          setStatus(result.status)
        }
      })
      .catch(() => alive && setStatus('error'))
      .finally(() => window.clearTimeout(slowTimer))
    return () => {
      alive = false
      window.clearTimeout(slowTimer)
    }
  }, [driveId])

  const apply = useCallback((next: MoveView | null) => {
    if (next) setView(next)
  }, [])

  const goTo = useCallback(
    (step: number) => {
      setOpen(step)
      void move.go(driveId, step).then(apply).catch(() => undefined)
    },
    [apply, driveId]
  )

  const progressFor = useCallback((kind: ProgressKind) => (progress?.kind === kind ? progress : null), [progress])

  const startOver = async () => {
    await move.startOver(driveId)
    onExit()
  }

  // The page shows at once. The card's own look (the flow's first read) may take a while on a big card, so the
  // check at the top, which reads only disks and folders, is shown now and the steps come when they are ready.
  const checkKey = view ? JSON.stringify([view.copy.folder, view.copy.choice ?? null, view.copy.done, view.copy.skipped, view.copy.plannedBytes ?? null, view.image !== null]) : ''
  if (status === 'loading') {
    return (
      <section className="move" aria-labelledby="move-title">
        <header className="move-head">
          <div className="card-title">
            <h1 id="move-title">Move to a new system</h1>
            <div className="card-actions">
              <button className="outline" onClick={onExit}>
                Back to the card
              </button>
            </div>
          </div>
        </header>
        <ComputerCheck driveId={driveId} refreshKey={checkKey} />
        <p className="muted" role="status">
          Looking at the card… the steps will show when this is done.
        </p>
        {slow && (
          <div className="move-slow">
            <p className="callout" role="status">
              Large cards take longer to look at. Looking only reads the card. You can wait, or stop here.
            </p>
            <p>
              <button className="outline" onClick={onExit}>
                Stop
              </button>
            </p>
          </div>
        )}
      </section>
    )
  }
  if (status === 'gone') return <p className="callout problem" role="alert">That card is no longer connected. Plug it back in to try again.</p>
  if (status === 'error') return <p className="callout problem" role="alert">The move couldn't be started. Nothing was changed.</p>
  if (status === 'not-arkos' || !view) {
    return (
      <section className="move">
        <p className="callout problem" role="alert">This card doesn't hold ArkOS, so there is nothing to move from here.</p>
        <p>
          <button className="outline" onClick={onExit}>
            Back to the card
          </button>
        </p>
      </section>
    )
  }

  const current = open ?? view.step
  const shared = { driveId, view, apply, goTo, progress, clearProgress: clear, progressFor }

  return (
    <section className="move" aria-labelledby="move-title">
      <header className="move-head">
        <div className="card-title">
          <h1 id="move-title">Move to a new system</h1>
          <div className="card-actions">
            <button className="outline" onClick={onExit}>
              Back to the card
            </button>
          </div>
        </div>
        {practice && (
          <p className="callout" role="note">
            <strong>Practice.</strong> These cards, images and folders are made up, in temporary folders. Nothing on your computer or in your cards is changed.
          </p>
        )}
        <p className="muted">
          Work through the steps in order. Your progress is kept, so you can close the app and carry on later. Your old card is only read, and never changed.
        </p>
      </header>

      <ComputerCheck driveId={driveId} />

      <ul className="move-steps">
        {STEP_TITLES.map((title, i) => {
          const step = i + 1
          const word = stepWord(view, step)
          const expanded = current === step
          return (
            <li key={step} className="move-step" data-word={word}>
              <button
                className="move-step-head"
                aria-expanded={expanded}
                aria-controls={`move-step-${step}`}
                disabled={word === 'not-yet'}
                onClick={() => setOpen(expanded ? null : step)}
              >
                <span className="move-num" aria-hidden="true">
                  {step}
                </span>
                <span className="move-title">{title}</span>
                <span className="move-word">{STEP_WORDS[word]}</span>
              </button>
              {expanded && (
                <div className="move-body" id={`move-step-${step}`} role="region" aria-label={`Step ${step}: ${title}`}>
                  {renderStep(step, shared)}
                </div>
              )}
            </li>
          )
        })}
      </ul>

      <footer className="move-foot">
        {!confirmOver ? (
          <button ref={overOpener} className="outline" onClick={() => setConfirmOver(true)}>
            Start over
          </button>
        ) : (
          <div className="callout move-over">
            <p>Start over clears your progress. Files already copied to this computer are not deleted.</p>
            <p className="card-actions">
              <button className="outline danger" onClick={() => void startOver()}>
                Clear my progress
              </button>
              <button ref={overKeep} className="link" onClick={() => setConfirmOver(false)}>
                Keep going
              </button>
            </p>
          </div>
        )}
      </footer>
    </section>
  )
}

function renderStep(step: number, props: StepProps): ReactNode {
  switch (step) {
    case 1:
      return <StepCopy {...props} />
    case 2:
      return <StepSystem {...props} />
    case 3:
      return <StepDownload {...props} />
    case 4:
      return <StepWrite {...props} />
    case 5:
      return <StepHandheld {...props} />
    case 6:
      return <StepStart {...props} />
    case 7:
      return <StepGames {...props} />
    default:
      return null
  }
}

/** The "Next" control at the end of a step. Enabled only when the step is finished. */
export function NextStep({ props, step, label = 'Next' }: { props: StepProps; step: number; label?: string }) {
  const done = stepDone(props.view, step)
  return (
    <p>
      <button className="primary" disabled={!done} onClick={() => props.goTo(step + 1)}>
        {label}
      </button>
    </p>
  )
}

/** A progress bar for one job. Shown only while that job runs. The time left comes from the samples kept for it. */
export function JobProgress({ progress, label }: { progress: Progress | null; label: string }) {
  if (!progress) return null
  // The stage is the label when the caller uses it as one: say it once, not twice.
  const stage = progress.stage ? stageText(progress.stage) : null
  const detail = stage !== null && stage !== label ? stage : null
  return (
    <div className="backup-progress" role="status" aria-live="polite">
      <span>
        {label}
        {detail && <span className="muted"> — {detail}</span>}
      </span>
      <progress value={progress.done} max={Math.max(progress.total, 1)} aria-label={label} />
      <span className="muted small">{percent(progress.done, progress.total)}%</span>
    </div>
  )
}
