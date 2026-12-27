import { useEffect, useRef, useState } from 'react'
import type { ToolScreen, ToolScreenProps } from '..'
import type { ToolResult } from '../../../../core/tool-types'
import './tool.css'

/** Values the main process sends back. Checked by shape here, since the window never trusts more than this. */
interface Refused {
  status: 'refused'
  reason: string
}
type Preview =
  | { status: 'ready'; token: string; freeBytes: number; testBytes: number; fileCount: number; existingEntries: number; seconds: number; bytesPerSecond: number }
  | Refused
interface Outcome {
  status: 'finished' | 'not-finished'
  heading: string
  lines: string[]
  cleanup?: { removed: number; kept: string[]; complete: boolean }
}
interface StatusValue {
  run: null | { phase: 'writing' | 'waiting' | 'reading' | 'leftover'; totalBytes: number; onThisCard: boolean }
}

type View =
  | { kind: 'loading' }
  | { kind: 'home' }
  | { kind: 'checking' }
  | { kind: 'ready'; preview: Extract<Preview, { status: 'ready' }> }
  | { kind: 'confirm'; preview: Extract<Preview, { status: 'ready' }> }
  | { kind: 'writing' }
  | { kind: 'waiting'; totalBytes: number }
  | { kind: 'reading' }
  | { kind: 'result'; outcome: Outcome }
  | { kind: 'leftover'; run: NonNullable<StatusValue['run']> }
  | { kind: 'message'; text: string; retry?: 'home' }

const GB = 1e9
const PROBLEM: Record<'busy' | 'card-gone' | 'cancelled' | 'failed', string> = {
  busy: 'Something else is using the card. Wait for it to finish, then try again.',
  'card-gone': 'The card was taken out. Put it back in and try again.',
  cancelled: 'Stopped.',
  failed: "That didn't work. Try again, and check the card is still in."
}

function gb(bytes: number): string {
  return (bytes / GB).toFixed(1)
}

function duration(seconds: number): string {
  if (seconds < 90) return 'about a minute'
  const minutes = Math.round(seconds / 60)
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  if (hours === 0) return `about ${minutes} minutes`
  return rest === 0 ? `about ${hours} hours` : `about ${hours} hours ${rest} minutes`
}

/** Time left from how far the work has got, so far. Empty until there is something to go on. */
function timeLeft(done: number, total: number, startedAt: number | null, now: number): string | null {
  if (!startedAt || done <= 0 || done >= total) return null
  const elapsed = (now - startedAt) / 1000
  if (elapsed < 5) return null
  return `About ${duration(((total - done) * elapsed) / done)} left.`
}

export function CardCapacity({ driveId, run, cancel, progress }: ToolScreenProps) {
  const [view, setView] = useState<View>({ kind: 'loading' })
  const [now, setNow] = useState(0)
  const startedAt = useRef<number | null>(null)
  const busy = view.kind === 'checking' || view.kind === 'writing' || view.kind === 'reading'

  // Ticks once a second while work runs, so the time left stays current.
  useEffect(() => {
    if (!busy) return
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [busy])

  // On open, see whether an earlier run is still on the card, so the screen can pick up where it was.
  useEffect(() => {
    let alive = true
    void run('status').then((result) => {
      if (!alive) return
      setView(result.ok ? routeFromStatus(result.value as StatusValue) : { kind: 'home' })
    })
    return () => {
      alive = false
    }
    // Only on open: the tool runs one action at a time, and this is the first.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /** Where to pick up: a run waiting for the card to go back in resumes there; anything else is shown as left over. */
  const routeFromStatus = (value: StatusValue): View => {
    if (!value.run) return { kind: 'home' }
    if (value.run.onThisCard && value.run.phase === 'waiting') return { kind: 'waiting', totalBytes: value.run.totalBytes }
    return { kind: 'leftover', run: value.run }
  }

  const fail = (result: Exclude<ToolResult, { ok: true }>) => setView({ kind: 'message', text: PROBLEM[result.reason], retry: 'home' })

  const checkCard = async () => {
    setView({ kind: 'checking' })
    // An earlier run's files are cleaned up first, so the owner is shown that rather than a refusal.
    const before = await run('status')
    if (before.ok && (before.value as StatusValue).run) return setView(routeFromStatus(before.value as StatusValue))
    const result = await run('preview')
    if (!result.ok) return fail(result)
    const value = result.value as Preview
    if (value.status === 'refused') return setView({ kind: 'message', text: value.reason, retry: 'home' })
    setView({ kind: 'ready', preview: value })
  }

  const startWriting = async (preview: Extract<Preview, { status: 'ready' }>) => {
    setView({ kind: 'writing' })
    startedAt.current = Date.now()
    const result = await run('start', { token: preview.token })
    startedAt.current = null
    if (!result.ok) return fail(result)
    const value = result.value as Refused | { status: 'written' } | Outcome
    if (value.status === 'refused') return setView({ kind: 'message', text: value.reason, retry: 'home' })
    if (value.status === 'written') return setView({ kind: 'waiting', totalBytes: preview.testBytes })
    setView({ kind: 'result', outcome: value })
  }

  const readBack = async () => {
    setView({ kind: 'reading' })
    startedAt.current = Date.now()
    const result = await run('verify')
    startedAt.current = null
    if (!result.ok) return fail(result)
    const value = result.value as Outcome | Refused
    if (value.status === 'refused') return setView({ kind: 'message', text: value.reason, retry: 'home' })
    setView({ kind: 'result', outcome: value })
  }

  const cleanUp = async () => {
    const result = await run('cleanup')
    if (!result.ok) return fail(result)
    const value = result.value as { status: string; removed?: number; kept?: string[] } & Partial<Refused>
    if (value.status === 'refused') return setView({ kind: 'message', text: value.reason ?? '', retry: 'home' })
    if (value.status === 'nothing') return setView({ kind: 'home' })
    if (value.status === 'partly') {
      return setView({
        kind: 'message',
        text: `Removed ${value.removed ?? 0} test files. Some were left in place, because they could not be confirmed as this test's: ${(value.kept ?? []).join(', ')}.`,
        retry: 'home'
      })
    }
    setView({ kind: 'message', text: `Removed ${value.removed ?? 0} test files. The card has only its own files again.`, retry: 'home' })
  }

  const leftFiles = view.kind === 'result' && (view.outcome.status === 'not-finished' || view.outcome.cleanup?.complete === false)

  return (
    <div className="capacity">
      {view.kind === 'loading' && <p className="muted">Checking the card…</p>}

      {view.kind === 'home' && (
        <section>
          <p>
            This test fills the free space on the card with its own files, then reads every byte back. Counterfeit cards
            report a large size but lose data past their real size. This test finds that out.
          </p>
          <p className="muted">
            Nothing is erased. Files already on the card are not tested or changed. The test files are deleted at the end.
          </p>
          <p className="muted">
            There is one depth, full. A quick check would miss the faults this test is for. Large cards can take hours.
          </p>
          <div className="capacity-actions">
            <button type="button" className="primary" onClick={() => void checkCard()}>
              Check how much this card really holds
            </button>
          </div>
        </section>
      )}

      {view.kind === 'checking' && <p className="muted">Measuring the card's speed. This takes a few seconds…</p>}

      {view.kind === 'ready' && (
        <section>
          <p>
            The test uses {gb(view.preview.freeBytes)} GB of free space, less 16 MB, so about {gb(view.preview.testBytes)} GB
            in {view.preview.fileCount} files of at most 1 GB.
          </p>
          <p>
            At the speed measured here, it takes {duration(view.preview.seconds)} to write and read back, plus the time to
            take the card out and put it back in.
          </p>
          <p className="muted">
            {view.preview.existingEntries === 0
              ? 'The card has no files on its top level.'
              : `The card already has ${view.preview.existingEntries} item${view.preview.existingEntries === 1 ? '' : 's'} at its top level. They are not tested or changed.`}
          </p>
          <div className="capacity-actions">
            <button type="button" className="primary" onClick={() => setView({ kind: 'confirm', preview: view.preview })}>
              Continue
            </button>
            <button type="button" className="link" onClick={() => setView({ kind: 'home' })}>
              Back
            </button>
          </div>
        </section>
      )}

      {view.kind === 'confirm' && (
        <section>
          <p>
            <strong>Second check.</strong> The test will write about {gb(view.preview.testBytes)} GB of its own files onto
            this card. Nothing is erased, and your own files stay where they are.
          </p>
          <div className="capacity-actions">
            <button type="button" className="primary" onClick={() => void startWriting(view.preview)}>
              Start the test
            </button>
            <button type="button" className="link" onClick={() => setView({ kind: 'ready', preview: view.preview })}>
              Back
            </button>
          </div>
        </section>
      )}

      {view.kind === 'writing' && (
        <Working
          label="Writing test files"
          progress={progress}
          left={timeLeft(progress?.done ?? 0, progress?.total ?? 0, startedAt.current, now || Date.now())}
          onCancel={cancel}
        />
      )}

      {view.kind === 'waiting' && (
        <section>
          <p>
            <strong>Writing is finished.</strong> Now take the card out of the computer, wait about 10 seconds, and put it
            back in.
          </p>
          <p className="muted">
            This step matters. The files must be read back from the card itself, not from the computer's memory. The app
            finds its folder again once the card is back.
          </p>
          <div className="capacity-actions">
            <button type="button" className="primary" onClick={() => void readBack()}>
              I've taken the card out and put it back in
            </button>
            <button
              type="button"
              className="link"
              onClick={() => setView({ kind: 'leftover', run: { phase: 'waiting', totalBytes: view.totalBytes, onThisCard: true } })}
            >
              Stop here and remove the test files
            </button>
          </div>
        </section>
      )}

      {view.kind === 'reading' && (
        <Working
          label="Reading the test files back"
          progress={progress}
          left={timeLeft(progress?.done ?? 0, progress?.total ?? 0, startedAt.current, now || Date.now())}
          onCancel={cancel}
        />
      )}

      {view.kind === 'result' && (
        <section aria-live="polite">
          {/* Files are left on the card when a run did not finish, or when some could not be deleted. */}
          <h3>{view.outcome.heading}</h3>
          {view.outcome.lines.map((line) => (
            <p key={line} className={view.outcome.status === 'not-finished' ? 'muted' : undefined}>
              {line}
            </p>
          ))}
          {view.outcome.cleanup && (
            <p className="muted small">
              {view.outcome.cleanup.complete
                ? `The test deleted its ${view.outcome.cleanup.removed} files.`
                : `Some test files were left in place: ${view.outcome.cleanup.kept.join(', ')}.`}
            </p>
          )}
          <div className="capacity-actions">
            {leftFiles ? (
              <button type="button" className="outline" onClick={() => void cleanUp()}>
                Remove the test files
              </button>
            ) : (
              <button type="button" className="outline" onClick={() => setView({ kind: 'home' })}>
                Run the test again
              </button>
            )}
          </div>
        </section>
      )}

      {view.kind === 'leftover' && (
        <section>
          <p>
            {view.run.onThisCard
              ? 'An earlier test did not finish. Its files may still be on this card.'
              : 'An earlier test did not finish on another card. Its files are on that card.'}
          </p>
          <p className="muted">It is not counted as a result. Cleaning up deletes only the files that test made.</p>
          <div className="capacity-actions">
            {view.run.onThisCard ? (
              <button type="button" className="outline" onClick={() => void cleanUp()}>
                Remove the test files
              </button>
            ) : (
              <button type="button" className="link" onClick={() => setView({ kind: 'home' })}>
                Back
              </button>
            )}
          </div>
        </section>
      )}

      {view.kind === 'message' && (
        <section>
          <p aria-live="polite">{view.text}</p>
          {view.retry === 'home' && (
            <div className="capacity-actions">
              <button type="button" className="outline" onClick={() => setView({ kind: 'home' })}>
                Back
              </button>
            </div>
          )}
        </section>
      )}
    </div>
  )
}

function Working({
  label,
  progress,
  left,
  onCancel
}: {
  label: string
  progress: ToolScreenProps['progress']
  left: string | null
  onCancel: () => void
}) {
  const done = progress?.done ?? 0
  const total = progress?.total ?? 0
  const percent = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0
  return (
    <section>
      <p>
        {label}: {percent}%
      </p>
      <progress max={100} value={percent} aria-label={label}>
        {percent}%
      </progress>
      <p className="muted small">
        {total > 0 ? `${gb(done)} of ${gb(total)} GB. ` : ''}
        {left ?? 'Working out the time left…'}
      </p>
      <p className="muted small">If you stop now, the result is "not finished", never a pass.</p>
      <div className="capacity-actions">
        <button type="button" className="outline" onClick={onCancel}>
          Stop
        </button>
      </div>
    </section>
  )
}

export const tool: ToolScreen = {
  id: 'card-capacity',
  title: "Is this card's size real?",
  summary: 'Fills the free space with test files, reads them back, and shows how much the card really holds.',
  group: 'Check and repair',
  Screen: CardCapacity
}
