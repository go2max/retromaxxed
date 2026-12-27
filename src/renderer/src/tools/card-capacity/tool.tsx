import { useEffect, useRef, useState } from 'react'
import type { ToolScreen, ToolScreenProps } from '..'
import type { ToolResult } from '../../../../core/tool-types'
import './tool.css'

/* The values the main process sends back. Checked by shape here. */
interface Refused {
  status: 'refused'
  reason: string
}
type Ready = {
  status: 'ready'
  token: string
  freeBytes: number
  testBytes: number
  fileCount: number
  existingEntries: number
  seconds: number
  bytesPerSecond: number
}
type Preview = Ready | Refused
interface Outcome {
  status: 'finished' | 'not-finished'
  heading: string
  lines: string[]
  cleanup?: { removed: number; kept: string[]; complete: boolean }
}
type Stopped = { status: 'stopped'; heading: string; lines: string[] }
interface RunInfo {
  phase: 'writing' | 'waiting' | 'reading' | 'leftover'
  totalBytes: number
  folderName: string
}
interface StatusValue {
  run: RunInfo | null
}

type View =
  | { kind: 'loading' }
  | { kind: 'home' }
  | { kind: 'checking' }
  | { kind: 'ready'; preview: Ready }
  | { kind: 'confirm'; preview: Ready }
  | { kind: 'writing' }
  | { kind: 'waiting'; totalBytes: number; folderName: string; note?: string }
  | { kind: 'reading' }
  | { kind: 'result'; outcome: Outcome }
  | { kind: 'leftover'; run: RunInfo }
  | { kind: 'forget'; folderName: string }
  | { kind: 'message'; text: string }

const GB = 1e9
const PROBLEM: Record<'busy' | 'card-gone' | 'cancelled' | 'failed', string> = {
  busy: 'Something else is using the card. Wait for it to finish, then try again.',
  'card-gone': 'The card was taken out. Put it back in and try again.',
  cancelled: 'Stopped.',
  failed: "That didn't work. Try again, and check the card is still in."
}
const EXISTING_WARNING =
  'Warning: this card is not empty. On a genuine card the test leaves those files alone. On a counterfeit card, filling the free space can overwrite them. For a true answer, use a new, empty card, or copy these files off first.'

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

export function CardCapacity({ run, cancel, progress }: ToolScreenProps) {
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

  /** Where to pick up. A run waiting for the card (or a read that was stopped) resumes at the reinsert step. */
  const routeFromStatus = (value: StatusValue): View => {
    if (!value.run) return { kind: 'home' }
    if (value.run.phase === 'waiting' || value.run.phase === 'reading') {
      return { kind: 'waiting', totalBytes: value.run.totalBytes, folderName: value.run.folderName }
    }
    return { kind: 'leftover', run: value.run }
  }

  // On open, see whether an earlier run is still saved, so the screen picks up where it was.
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

  const fail = (result: Exclude<ToolResult, { ok: true }>) => setView({ kind: 'message', text: PROBLEM[result.reason] })

  const checkCard = async () => {
    setView({ kind: 'checking' })
    // A saved run is shown first, so the owner gets the way out of it rather than a refusal.
    const before = await run('status')
    if (before.ok && (before.value as StatusValue).run) return setView(routeFromStatus(before.value as StatusValue))
    const result = await run('preview')
    if (!result.ok) return fail(result)
    const value = result.value as Preview
    if (value.status === 'refused') return setView({ kind: 'message', text: value.reason })
    setView({ kind: 'ready', preview: value })
  }

  const startWriting = async (preview: Ready) => {
    setView({ kind: 'writing' })
    startedAt.current = Date.now()
    const result = await run('start', { token: preview.token })
    startedAt.current = null
    if (!result.ok) return fail(result)
    const value = result.value as Refused | { status: 'written' } | Outcome
    if (value.status === 'refused') return setView({ kind: 'message', text: value.reason })
    if (value.status === 'written') {
      const status = await run('status')
      const folderName = status.ok ? (status.value as StatusValue).run?.folderName ?? '' : ''
      return setView({ kind: 'waiting', totalBytes: preview.testBytes, folderName })
    }
    setView({ kind: 'result', outcome: value })
  }

  const readBack = async (folderName: string, totalBytes: number) => {
    setView({ kind: 'reading' })
    startedAt.current = Date.now()
    const result = await run('verify')
    startedAt.current = null
    if (!result.ok) return fail(result)
    const value = result.value as Outcome | Stopped | Refused
    if (value.status === 'refused') return setView({ kind: 'message', text: value.reason })
    if (value.status === 'stopped') {
      // Stopped, not finished: the files are still on the card, so the person can put the card back in and read again.
      return setView({ kind: 'waiting', totalBytes, folderName, note: `${value.heading} ${value.lines.join(' ')}` })
    }
    setView({ kind: 'result', outcome: value })
  }

  const cleanUp = async () => {
    const result = await run('cleanup')
    if (!result.ok) return fail(result)
    const value = result.value as { status: string; removed?: number; kept?: string[]; folderName?: string } & Partial<Refused>
    if (value.status === 'refused') return setView({ kind: 'message', text: value.reason ?? '' })
    if (value.status === 'nothing') return setView({ kind: 'home' })
    if (value.status === 'not-here') {
      return setView({
        kind: 'message',
        text: `The test folder ${value.folderName ?? ''} isn't on this card. Put in the card it is on, or forget the test.`
      })
    }
    if (value.status === 'partly') {
      return setView({
        kind: 'message',
        text: `Removed ${value.removed ?? 0} test files. Some were left in place, because they are not this test's: ${(value.kept ?? []).join(', ')}.`
      })
    }
    setView({ kind: 'message', text: `Removed ${value.removed ?? 0} test files. The card has only its own files again.` })
  }

  const forgetTest = async () => {
    const result = await run('forget')
    if (!result.ok) return fail(result)
    const value = result.value as { status: string; folderName?: string }
    const folder = value.folderName ?? ''
    setView({
      kind: 'message',
      text: `Forgotten. Nothing on any card was changed. If the folder ${folder} is still on a card, delete that folder by hand.`
    })
  }

  const leftFiles = view.kind === 'result' && view.outcome.status === 'not-finished'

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
            Nothing is erased. The test writes its own files into one new folder and deletes them at the end. Files already on
            the card are not tested, and a counterfeit card can overwrite them. Use an empty card where you can.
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
          {view.preview.existingEntries === 0 ? (
            <p className="muted">The card has no files at its top level.</p>
          ) : (
            <p className="warn-text">
              {EXISTING_WARNING} The card has {view.preview.existingEntries} item
              {view.preview.existingEntries === 1 ? '' : 's'} at its top level.
            </p>
          )}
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
            this card. Nothing is erased on purpose, but a counterfeit card can overwrite files that are already on it.
          </p>
          {view.preview.existingEntries > 0 && <p className="warn-text">{EXISTING_WARNING}</p>}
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
          stopNote="If you stop now, there is no result, and the test has to start again."
          progress={progress}
          left={timeLeft(progress?.done ?? 0, progress?.total ?? 0, startedAt.current, now || Date.now())}
          onCancel={cancel}
        />
      )}

      {view.kind === 'waiting' && (
        <section>
          {view.note && <p className="warn-text">{view.note}</p>}
          <p>
            <strong>{view.note ? 'Ready to read again.' : 'Writing is finished.'}</strong> Take the card out of the computer,
            wait about 10 seconds, and put it back in.
          </p>
          <p className="muted">
            This step matters. The files must be read back from the card itself, not from the computer's memory. The app finds
            its folder again once the card is back, whatever drive name it has now.
          </p>
          <p>
            <strong>This screen closes when the card comes out.</strong> When the card is back, open <strong>Tools</strong> and
            this test again. It goes on from here.
          </p>
          <div className="capacity-actions">
            <button type="button" className="primary" onClick={() => void readBack(view.folderName, view.totalBytes)}>
              The card has been out and is back in
            </button>
          </div>
          <div className="capacity-actions">
            <button
              type="button"
              className="link"
              onClick={() => setView({ kind: 'leftover', run: { phase: 'waiting', totalBytes: view.totalBytes, folderName: view.folderName } })}
            >
              Remove the test files
            </button>
            <button type="button" className="link" onClick={() => setView({ kind: 'forget', folderName: view.folderName })}>
              Forget this test
            </button>
          </div>
        </section>
      )}

      {view.kind === 'reading' && (
        <Working
          label="Reading the test files back"
          stopNote="If you stop now, there is no result yet. You can read the files again later."
          progress={progress}
          left={timeLeft(progress?.done ?? 0, progress?.total ?? 0, startedAt.current, now || Date.now())}
          onCancel={cancel}
        />
      )}

      {view.kind === 'result' && (
        <section aria-live="polite">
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
            {leftFiles || view.outcome.cleanup?.complete === false ? (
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
            An earlier test did not finish. Its folder is named <code>{view.run.folderName}</code>, and it may still be on a
            card.
          </p>
          <p className="muted">It is not counted as a result. Removing the files deletes only the files that test made.</p>
          <div className="capacity-actions">
            <button type="button" className="outline" onClick={() => void cleanUp()}>
              Remove the test files
            </button>
            <button type="button" className="link" onClick={() => setView({ kind: 'forget', folderName: view.run.folderName })}>
              Forget this test
            </button>
            <button type="button" className="link" onClick={() => setView({ kind: 'home' })}>
              Back
            </button>
          </div>
        </section>
      )}

      {view.kind === 'forget' && (
        <section>
          <p>
            <strong>Forget this test?</strong> This clears the saved test on this computer only. It deletes nothing on any
            card. If the folder <code>{view.folderName}</code> is still on a card, you can delete that folder by hand.
          </p>
          <div className="capacity-actions">
            <button type="button" className="outline" onClick={() => void forgetTest()}>
              Forget this test
            </button>
            <button type="button" className="link" onClick={() => setView({ kind: 'home' })}>
              Back
            </button>
          </div>
        </section>
      )}

      {view.kind === 'message' && (
        <section>
          <p aria-live="polite">{view.text}</p>
          <div className="capacity-actions">
            <button type="button" className="outline" onClick={() => setView({ kind: 'home' })}>
              Back
            </button>
          </div>
        </section>
      )}
    </div>
  )
}

function Working({
  label,
  stopNote,
  progress,
  left,
  onCancel
}: {
  label: string
  stopNote: string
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
      <p className="muted small">{stopNote}</p>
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
