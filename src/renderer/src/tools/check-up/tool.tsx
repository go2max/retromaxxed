import { useState, type ReactNode } from 'react'
import type { ToolScreen, ToolScreenProps } from '../index'
import type { CheckStep, CheckUpResult, Verdict } from '../../../../core/check-up-types'
import { GENUINE_NOTE, HANDHELD_CHECKS, VERDICT_WORD } from '../../../../core/check-up-types'
import { CompleteGames } from './CompleteGames'
import { SafeCheck } from './SafeCheck'
import { ProblemList } from './ProblemList'
import './check-up.css'
import { HelpWord } from '../../help/HelpWord'

type Ticks = Partial<Record<string, boolean>>

/** What the quick test will write, from the main process. Numbers and an id only. */
interface SpeedPreview {
  previewId: string
  testMegabytes: number
  freeMegabytes: number
  freeAfterMegabytes: number
}

const SAVED_TEXT: Record<string, string> = {
  saved: 'Report saved.',
  cancelled: 'Saving was stopped. Nothing was saved.'
}

const BUSY_TEXT: Record<string, string> = {
  backup: 'Making a backup. This can take a while. Nothing on the card is changed.',
  speed: 'Running the quick test. It removes its temporary file when it ends.',
  damaged: 'Looking for damaged files. This only reads. Nothing on the card is changed.'
}

function verdictClass(verdict: Verdict): string {
  return verdict === 'look' ? 'check-verdict check-verdict-look' : 'check-verdict'
}

function StepRow({ step, children }: { step: CheckStep; children?: ReactNode }) {
  return (
    <li className="check-step">
      <div>
        <span className="row-name">{step.title}</span>
        <span className={verdictClass(step.verdict)}>{VERDICT_WORD[step.verdict]}</span>
        <p className="check-sentence">{step.sentence}</p>
        {step.action && <p className="check-action">{step.action}</p>}
        {step.details.length > 0 && (
          <ul className="check-details muted small">
            {step.details.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        )}
        {children}
      </div>
    </li>
  )
}

function Screen({ driveId, run, cancel, progress, openTool }: ToolScreenProps) {
  const [result, setResult] = useState<CheckUpResult | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [ticks, setTicks] = useState<Ticks>({})
  const [saved, setSaved] = useState<string | null>(null)
  const [preview, setPreview] = useState<SpeedPreview | null>(null)
  const [damage, setDamage] = useState<DamagedReport | null>(null)

  /** Looks for damaged files. Read only; the list is shown in full, worst first. */
  const lookForDamage = async () => {
    setProblem(null)
    const outcome = await act('damaged', 'damaged')
    if (outcome.ok) setDamage(outcome.value as DamagedReport)
    else setProblem(outcome.reason === 'cancelled' ? 'Stopped.' : problemFor(outcome.reason))
  }

  /** Runs one action with its busy text. The steps are read again afterwards, so the report shows what was done. */
  const act = async (label: string, action: string, args?: unknown) => {
    setBusy(label)
    const outcome = await run(action, args)
    setBusy(null)
    return outcome
  }

  const read = async (action: 'run' | 'look') => {
    setProblem(null)
    setSaved(null)
    const outcome = await act('check', action)
    if (outcome.ok) setResult(outcome.value as CheckUpResult)
    else setProblem(outcome.reason === 'cancelled' ? 'Stopped. Nothing was checked.' : problemFor(outcome.reason))
  }

  const start = () => {
    setPreview(null)
    return read('run')
  }

  const makeBackup = async () => {
    setProblem(null)
    const outcome = await act('backup', 'backup')
    if (!outcome.ok) {
      setProblem(outcome.reason === 'cancelled' ? 'Stopped. The backup may be incomplete, so make it again.' : problemFor(outcome.reason))
      return
    }
    await read('look')
  }

  /** Shows what the quick test will write. Nothing is written until the person presses Start the test. */
  const askSpeed = async () => {
    setProblem(null)
    const outcome = await run('speedPreview')
    const value = outcome.ok ? (outcome.value as { status: string } & Partial<SpeedPreview>) : null
    if (value?.status === 'ready' && value.previewId) {
      setPreview(value as SpeedPreview)
    } else {
      setProblem(outcome.ok ? refusedText(outcome.value) : problemFor(outcome.reason))
    }
  }

  const startSpeed = async () => {
    if (!preview) return
    setProblem(null)
    const outcome = await act('speed', 'speedStart', { previewId: preview.previewId })
    setPreview(null)
    if (!outcome.ok) {
      setProblem(outcome.reason === 'cancelled' ? 'Stopped.' : problemFor(outcome.reason))
      return
    }
    const value = outcome.value as { status?: string }
    const ran = value.status === 'done' || value.status === 'mismatch' || value.status === 'stopped'
    // Read the steps again first: reading clears the message line, so a refusal is set after it.
    await read('look')
    if (!ran) setProblem(refusedText(outcome.value))
  }

  const save = async () => {
    setProblem(null)
    setSaved(null)
    const outcome = await run('save', { ticks })
    if (outcome.ok) setSaved(SAVED_TEXT[(outcome.value as { status: string }).status] ?? null)
    else setProblem(problemFor(outcome.reason))
  }

  if (busy) {
    const done = progress?.done ?? 0
    const total = progress?.total ?? 11
    if (busy === 'damaged') {
      return (
        <section aria-live="polite">
          <p>{BUSY_TEXT.damaged} Files looked at so far: {done}.</p>
          <p>
            <button type="button" className="outline" onClick={cancel}>
              Stop
            </button>
          </p>
        </section>
      )
    }
    const text = busy === 'check' ? `Checking the card… ${done} of ${total}` : (BUSY_TEXT[busy] ?? 'Working…')
    return (
      <section aria-live="polite">
        <p>{text}</p>
        {busy === 'check' && <progress value={done} max={total} aria-label="Check-up progress" />}
        <p>
          <button type="button" className="outline" onClick={cancel}>
            Cancel
          </button>
        </p>
      </section>
    )
  }

  if (!result) {
    return (
      <section>
        <ProblemList run={run} cancel={cancel} progress={progress} openTool={openTool} />
        <p>Plug in the stock card and leave it as it is. If Windows offers to format it, do not click Format.</p>
        <p className="muted">This check only reads the card. Nothing on it is changed.</p>
        {problem && <p role="alert">{problem}</p>}
        <p>
          <button type="button" className="primary" onClick={start}>
            Start the check
          </button>
        </p>
        <SafeCheck driveId={driveId} />
      </section>
    )
  }

  const tickedCount = HANDHELD_CHECKS.filter((c) => ticks[c] === true).length
  return (
    <section>
      <ProblemList run={run} cancel={cancel} progress={progress} openTool={openTool} />
      {result.warnings.map((warning) => (
        <p key={warning} className="check-warning" role="alert">
          {warning}
        </p>
      ))}
      <ul className="rows check-steps">
        {result.steps.map((step) => (
          <StepRow key={step.id} step={step}>
            {step.id === 'speed-test' && step.verdict === 'not-run' && (
              <SpeedOffer preview={preview} onAsk={askSpeed} onStart={startSpeed} onNotNow={() => setPreview(null)} />
            )}
            {step.id === 'backup' && step.verdict !== 'fine' && (
              <p className="check-offer">
                <button type="button" className="outline" onClick={makeBackup}>
                  Make a backup now
                </button>
                <span className="muted small"> Copies the card's start-up files, saves, <HelpWord id="bios">BIOS files</HelpWord> and settings to this computer. The card is not changed.</span>
              </p>
            )}
          </StepRow>
        ))}
      </ul>

      <p className="muted small check-genuine">{GENUINE_NOTE}</p>

      <DamageSection report={damage} onLook={lookForDamage} />

      <CompleteGames run={run} cancel={cancel} progress={progress} />

      <SafeCheck driveId={driveId} />

      <h3>Your own answers</h3>
      <p className="muted small">
        This app cannot test buttons, the screen or sound. Try each one yourself and tick it if it works. These ticks are your answers, not checks by this app.
      </p>
      <div className="check-ticks">
        {HANDHELD_CHECKS.map((check) => (
          <label key={check} className="check">
            <input
              type="checkbox"
              checked={ticks[check] === true}
              onChange={(event) => setTicks({ ...ticks, [check]: event.target.checked })}
            />
            <span>{check}</span>
          </label>
        ))}
      </div>
      <p className="muted small">{tickedCount} of {HANDHELD_CHECKS.length} ticked.</p>

      {problem && <p role="alert">{problem}</p>}
      {saved && <p role="status">{saved}</p>}
      <p className="check-actions">
        <button type="button" className="primary" onClick={save}>
          Save the report
        </button>{' '}
        <button type="button" className="outline" onClick={start}>
          Check again
        </button>
      </p>
    </section>
  )
}

interface DamagedFinding {
  partition: string
  path: string
  severity: 'damaged' | 'worth-a-look'
  cutOff?: boolean
  reason: string
  advice: string
}

interface DamagedReport {
  checked: number
  stopped: boolean
  cancelled: boolean
  couldNotRead: { partition: string; path: string }[]
  findings: DamagedFinding[]
  manyAdvice: string | null
}

/** The damaged-files section: a button, then one list, worst first. Shows "couldn't read" separately, never as fine. */
function DamageSection({ report, onLook }: { report: DamagedReport | null; onLook: () => void }) {
  return (
    <section className="check-damage">
      <h3>Damaged files</h3>
      <p className="muted small">
        Looks at the start and end of the card's files. It only reads. A file that looks wrong is not always lost, but copy it again from its original download if the game does not start.
      </p>
      <p>
        <button type="button" className="outline" onClick={onLook}>
          Look for damaged files
        </button>
      </p>
      {report && (
        <>
          <p className="small" role="status">
            {report.cancelled || report.stopped ? 'Stopped early. ' : ''}Looked at {report.checked} files. Found {report.findings.filter((f) => f.severity === 'damaged').length} damaged and {report.findings.filter((f) => f.severity === 'worth-a-look').length} worth a look.
          </p>
          {report.manyAdvice && (
            <p className="check-warning" role="alert">
              {report.manyAdvice}
            </p>
          )}
          {report.findings.length === 0 && !report.stopped && report.couldNotRead.length === 0 && (
            <p className="small">No damaged files were found in the files that were looked at.</p>
          )}
          {report.findings.length > 0 && (
            <ul className="rows">
              {report.findings.map((f) => (
                <li key={`${f.partition}/${f.path}`} className="check-step">
                  <div>
                    <span className="row-name">{f.path}</span>
                    <span className={f.severity === 'damaged' ? 'check-verdict check-verdict-look' : 'check-verdict'}>
                      {f.severity === 'damaged' ? 'Damaged' : 'Worth a look'}
                    </span>
                    <p className="check-sentence small">
                      {f.partition}: {f.reason}
                    </p>
                    <p className="check-action small">{f.advice}</p>
                  </div>
                </li>
              ))}
            </ul>
          )}
          {report.couldNotRead.length > 0 && (
            <>
              <p className="small">Could not be read, so not checked ({report.couldNotRead.length}):</p>
              <ul className="muted small">
                {report.couldNotRead.map((c) => (
                  <li key={`${c.partition}/${c.path}`}>
                    {c.partition}: {c.path}
                  </li>
                ))}
              </ul>
            </>
          )}
          <p className="muted small">
            Known problems with cards and games are listed on the Known problems tool.
          </p>
        </>
      )}
    </section>
  )
}

/** The quick test offer: a button, then what it will write, then Start or Not now. Nothing runs before Start. */
function SpeedOffer({
  preview,
  onAsk,
  onStart,
  onNotNow
}: {
  preview: SpeedPreview | null
  onAsk: () => void
  onStart: () => void
  onNotNow: () => void
}) {
  if (!preview) {
    return (
      <p className="check-offer">
        <button type="button" className="outline" onClick={onAsk}>
          Run the quick test
        </button>
      </p>
    )
  }
  return (
    <div className="check-offer">
      <p className="small">
        This writes one temporary file of {preview.testMegabytes} MB to the card, reads it back and removes it. Free space is{' '}
        {preview.freeMegabytes} MB now and about {preview.freeAfterMegabytes} MB after the test. Start only if you agree.
      </p>
      <p>
        <button type="button" className="primary" onClick={onStart}>
          Start the test
        </button>{' '}
        <button type="button" className="outline" onClick={onNotNow}>
          Not now
        </button>
      </p>
    </div>
  )
}

function refusedText(value: unknown): string {
  const reason = (value as { reason?: unknown } | null)?.reason
  return typeof reason === 'string' ? reason : "That didn't work. Check the card is still in, then try again."
}

function problemFor(reason: string): string {
  if (reason === 'card-gone') return 'The card was taken out. Put it back in and try again.'
  if (reason === 'busy') return 'Something else is using the card. Wait for it to finish, then try again.'
  return "That didn't work. Check the card is still in, then try again."
}

export const tool: ToolScreen = {
  id: 'check-up',
  title: "Check a new handheld's card",
  summary: 'A first-day check of the card, ending in a short report you can save.',
  group: 'Check and repair',
  Screen
}
