import { useEffect, useState } from 'react'
import type { CheckablePartition, CheckAnswer, CheckResult } from '../../../../core/card-errors'
import type { Compare, Counted, Gate, RepairStep } from '../../../../core/card-repair'
import { problemText, type ToolScreen, type ToolScreenProps } from '../index'
import './tool.css'

interface ListView {
  platform: string
  refusal: string | null
  unavailable: string | null
  partitions: CheckablePartition[]
}

/** The check's result, plus the steps and whether the result was saved. */
interface Checked extends CheckResult {
  steps: RepairStep[]
  recorded: boolean
}

interface BackupView {
  status: 'complete' | 'incomplete' | 'nothing' | 'failed'
  name?: string
  files?: number
  check?: string
  reason?: string
}

type Doing = 'check' | 'backup' | 'compare' | null

const TONE: Record<CheckAnswer, 'good' | 'bad' | 'unknown'> = {
  'no-errors': 'good',
  'errors-found': 'bad',
  'could-not-check': 'unknown'
}

function size(bytes: number | null): string {
  if (!bytes) return 'size unknown'
  return bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`
}

/** Plain list of paths, with the count always shown in full. */
function Files({ title, list }: { title: string; list: Counted }) {
  if (list.count === 0) return null
  return (
    <div className="card-repair-list">
      <p className="small">
        {title}: {list.count}
      </p>
      <ul className="muted small">
        {list.paths.map((path) => (
          <li key={path}>{path}</li>
        ))}
      </ul>
      {list.count > list.paths.length && <p className="muted small">The first {list.paths.length} are shown.</p>}
    </div>
  )
}

function Screen({ run, cancel }: ToolScreenProps) {
  const [list, setList] = useState<ListView | null>(null)
  const [loadProblem, setLoadProblem] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [choice, setChoice] = useState<number | null>(null)
  const [doing, setDoing] = useState<Doing>(null)
  const [result, setResult] = useState<Checked | null>(null)
  const [errorsAgain, setErrorsAgain] = useState(false)
  const [details, setDetails] = useState(false)
  const [gate, setGate] = useState<Gate | null>(null)
  const [backup, setBackup] = useState<BackupView | null>(null)
  const [compare, setCompare] = useState<Compare | null>(null)
  const [macSteps, setMacSteps] = useState<RepairStep[]>([])

  // Loads the list once. `run` changes on each render of the tab, so it is left out on purpose.
  useEffect(() => {
    let alive = true
    void run('list').then((outcome) => {
      if (!alive) return
      if (!outcome.ok) return setLoadProblem(problemText(outcome))
      const view = outcome.value as ListView
      setList(view)
      if (view.partitions.length === 1) setChoice(view.partitions[0]!.index)
    })
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const mac = list?.platform === 'darwin'

  // On a Mac the First Aid steps come from the app, for the partition picked. Other systems get them with the result.
  useEffect(() => {
    if (!mac || choice === null) return setMacSteps([])
    let alive = true
    void run('steps', { partition: choice }).then((outcome) => {
      if (alive && outcome.ok) setMacSteps(outcome.value as RepairStep[])
    })
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mac, choice])

  const refreshGate = async () => {
    const outcome = await run('gate')
    if (outcome.ok) setGate(outcome.value as Gate)
    else setProblem(problemText(outcome))
  }

  const check = async () => {
    if (choice === null) return
    const wasErrors = result?.answer === 'errors-found'
    setDoing('check')
    setProblem(null)
    setDetails(false)
    setCompare(null)
    const outcome = await run('check', { partition: choice })
    setDoing(null)
    if (!outcome.ok) return setProblem(problemText(outcome))
    const next = outcome.value as Checked
    setResult(next)
    setErrorsAgain(wasErrors && next.answer === 'errors-found')
    await refreshGate()
  }

  const makeBackup = async () => {
    setDoing('backup')
    setProblem(null)
    setBackup(null)
    const outcome = await run('backup')
    setDoing(null)
    if (!outcome.ok) return setProblem(problemText(outcome))
    setBackup(outcome.value as BackupView)
    await refreshGate()
  }

  const runCompare = async () => {
    setDoing('compare')
    setProblem(null)
    setCompare(null)
    const outcome = await run('compare')
    setDoing(null)
    if (!outcome.ok) return setProblem(problemText(outcome))
    setCompare(outcome.value as Compare)
  }

  if (loadProblem) return <p className="muted">{loadProblem}</p>
  if (!list) return <p className="muted">Looking at the card…</p>
  if (list.refusal) return <p className="callout">Could not check. {list.refusal}</p>
  if (list.partitions.length === 0) return <p className="muted">This card has no FAT32 or exFAT partitions to check.</p>

  const open = gate?.open === true
  const busy = doing !== null
  const showErrors = result?.answer === 'errors-found'
  // The repair steps show only when the result was saved. Otherwise the gate could match an older record.
  // A Mac has no check here, so there the backup alone opens them.
  const stepsOpen = open && (mac || result?.recorded === true)
  const steps = mac ? macSteps : (result?.steps ?? [])

  return (
    <div className="section">
      {list.unavailable && <p className="muted">{list.unavailable}</p>}

      <fieldset className="card-errors-choices">
        <legend className="muted small">{mac ? 'Partition to repair with First Aid.' : 'Partition to check. This only reads it.'}</legend>
        {list.partitions.map((partition) => (
          <label key={partition.index}>
            <input
              type="radio"
              name="card-errors-partition"
              checked={choice === partition.index}
              disabled={busy}
              onChange={() => setChoice(partition.index)}
            />
            <span>
              {partition.label ?? 'No name'} · {partition.filesystem} · {size(partition.size)}
            </span>
          </label>
        ))}
      </fieldset>

      {list.platform === 'win32' && (
        <p className="muted small">If Windows offers to format a drive, click Cancel. Never click Format.</p>
      )}

      {doing && (
        <div className="status">
          <span className="muted">
            {doing === 'check' && 'Checking. This only reads the card.'}
            {doing === 'backup' && 'Making a backup. The card is only read.'}
            {doing === 'compare' && 'Comparing with the backup. This only reads.'}
          </span>
          <button type="button" className="link" onClick={cancel}>
            Cancel
          </button>
        </div>
      )}

      {!mac && !doing && (
        <div>
          <button type="button" onClick={() => void check()} disabled={choice === null}>
            Check for errors
          </button>
        </div>
      )}

      {problem && <p className="muted">{problem}</p>}

      {!mac && result && (
        <section className="card-errors-result" aria-live="polite">
          <p className="status">
            <span className="dot" data-tone={TONE[result.answer]} aria-hidden="true" />
            <span>{result.message}</span>
          </p>
          {errorsAgain && (
            <p className="callout">
              Errors came back after the repair. Stop using this card for saves. Do not repair it again until you have a new
              backup, and if the errors keep coming back, the card is probably failing.
            </p>
          )}
          {result.answer === 'could-not-check' && (
            <p className="muted small">If this keeps happening, or files on the card won&apos;t open, stop using the card.</p>
          )}
          {result.command && (
            <pre className="card-errors-command">
              <code>{result.command}</code>
            </pre>
          )}
          <div>
            <button type="button" className="outline" onClick={() => setDetails((open) => !open)} aria-expanded={details}>
              {details ? 'Hide details' : 'Show details'}
            </button>
          </div>
          {details && (
            <>
              <pre className="card-errors-details">{result.output || 'The check printed nothing.'}</pre>
              {result.outputTruncated && <p className="muted small">Only the first 1 MB of output is shown.</p>}
            </>
          )}
        </section>
      )}

      {(mac || showErrors) && (
        <section className="card-repair" aria-label="Steps for repairing the card">
          <div className="card-repair-step">
            <h3>1. Make a backup</h3>
            <p className="muted small">
              {mac
                ? 'First Aid can repair the card at once. Make a backup first.'
                : 'A repair can move or lose damaged files. Make a backup first.'}{' '}
              The backup copies the card&apos;s start-up files, saves, BIOS files and settings. It does not copy games.
            </p>
            <div>
              <button type="button" onClick={() => void makeBackup()} disabled={busy}>
                Make a backup
              </button>
            </div>
            {backup && <BackupLine backup={backup} />}
          </div>

          <div className="card-repair-step">
            <h3>2. {mac ? 'Repair with Disk Utility' : "Repair with your computer's own tool"}</h3>
            {stepsOpen && steps.length > 0 ? (
              <ol className="card-repair-steps">
                {steps.map((step, i) => (
                  <li key={i}>
                    <p>{step.text}</p>
                    {step.command && (
                      <pre className="card-errors-command">
                        <code>{step.command}</code>
                      </pre>
                    )}
                  </li>
                ))}
              </ol>
            ) : (
              <p className="muted small">
                Locked.{' '}
                {gate?.open === false
                  ? gate.reason
                  : showErrors && result?.recorded === false
                    ? 'The result could not be saved.'
                    : 'Checking the backup…'}
              </p>
            )}
          </div>

          {!mac && (
            <div className="card-repair-step">
              <h3>3. Check again</h3>
              <p className="muted small">Runs the same read-only check. It changes nothing.</p>
              <div>
                <button type="button" onClick={() => void check()} disabled={!stepsOpen || busy || choice === null}>
                  Check again
                </button>
              </div>
            </div>
          )}

          <div className="card-repair-step">
            <h3>{mac ? '3' : '4'}. Compare with your backup</h3>
            <p className="muted small">Lists the files that are missing, changed or new since the backup. It only reads.</p>
            <div>
              <button type="button" onClick={() => void runCompare()} disabled={!open || busy}>
                Compare with your backup
              </button>
            </div>
            {compare && <CompareView compare={compare} />}
          </div>
        </section>
      )}
    </div>
  )
}

function BackupLine({ backup }: { backup: BackupView }) {
  if (backup.status === 'failed') {
    return <p className="callout">The backup was not made. {backup.reason ?? ''} Nothing on the card was changed.</p>
  }
  if (backup.status === 'nothing') return <p className="callout">The backup was not made: nothing could be copied from the card.</p>
  const checked =
    backup.check === 'good'
      ? 'The backup passed its check.'
      : backup.check === 'damaged'
        ? 'The backup did not pass its check. Do not use it. Try the backup again.'
        : "The backup couldn't be checked."
  return (
    <p className="small">
      Backup made: {backup.files ?? 0} files{backup.status === 'incomplete' ? ', but some files could not be copied' : ''}. {checked}{' '}
      The check shows the copy matches its own list. It cannot show that the card's files were fine when they were copied.
    </p>
  )
}

function CompareView({ compare }: { compare: Compare }) {
  if (compare.status === 'refused') return <p className="callout">{compare.reason}</p>
  const same = compare.missing.count + compare.changed.count + compare.added.count + compare.unreadable.count === 0
  return (
    <div className="card-repair-compare" aria-live="polite">
      <p className="small">
        Compared with the backup made {new Date(compare.backup.created).toLocaleString()}.{' '}
        {same ? 'Every file in the backup matches the card.' : `${compare.matched} files match.`}
      </p>
      <Files title="Missing from the card" list={compare.missing} />
      <Files title="Changed since the backup" list={compare.changed} />
      <Files title="New since the backup" list={compare.added} />
      <Files title="Could not be read on the card" list={compare.unreadable} />
      {compare.notes.map((note) => (
        <p key={note} className="muted small">
          {note}
        </p>
      ))}
    </div>
  )
}

export const tool: ToolScreen = {
  id: 'card-errors',
  title: 'Check the card for errors',
  summary: 'Checks the FAT32 or exFAT partitions for file system errors. It only reads the card.',
  group: 'Check and repair',
  Screen
}
