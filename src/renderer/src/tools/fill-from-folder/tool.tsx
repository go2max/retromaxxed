import { SavePlaceLine } from '../../SavePlaceLine'
import { fillDoneText, joinRuns, type FillRunResult } from '../../../../core/fill-result'
import { useRef, useState } from 'react'
import type { ToolResult } from '../../../../core/tool-types'
import { fillTimeRange, timeLeftSeconds } from '../../../../core/fill-estimate'
import { formatSize } from '../../format'
import { useHelpLevel } from '../../help-level/useHelpLevel'
import type { ToolScreen, ToolScreenProps } from '../index'
import './tool.css'

/*
 * Fill this card from a folder (issue #349). The folder stays on this computer. The window sees names, counts and
 * sizes only, and asks the main process for each step.
 */

interface Section {
  key: string
  name: string
  isConsole: boolean
  files: number
  bytes: number
  alreadyOnCard: number
  differentOnCard: number
  doneEarlier: number
  leftOutReason: string | null
}

interface View {
  refusal: string | null
  sections: Section[]
  leftOut: { rel: string; reason: string }[]
  leftOutCount: number
  notes: string[]
  neededBytes: number
  blockBytes: number
  freeBytes: number | null
  marginBytes: number
  shortBytes: number | null
}

interface Picked extends View {
  cancelled: boolean
  planId?: string
}

type RunResult = FillRunResult

interface Row {
  index: number
  rel: string
  status: 'differs' | 'changed-since-copy' | 'missing' | 'unreadable'
  kind: string
}

interface CheckView {
  checked: number
  notRecorded: number
  stopped: boolean
  fine: number
  differs: number
  changedSinceCopy: number
  missing: number
  unreadable: number
  rows: Row[]
  note: string
}

interface AgainView {
  movedCount: number
  asks: string[]
  failed: string[]
  forgotten: number
}

type Stage = 'start' | 'preview' | 'running' | 'result' | 'checked'

const MESSAGES: Record<string, string> = {
  busy: 'Something else is using the card. Wait for it to finish, then try again.',
  'card-gone': 'The card was taken out. Put it back in and try again.',
  cancelled: 'Stopped. Files already copied are kept. Go on later to carry on.',
  failed: "That didn't work. Files already copied are kept. Go on later to carry on."
}

const UNDO_NOTE = "This can't be undone from History. To empty the card again, make it new."

/** The app's one size formatter (decimal: 1 GB = 1,000,000,000 bytes, as macOS and card labels show it). */
function bytesText(n: number | null): string {
  return n === null ? 'not known' : formatSize(n)
}

/** "28 to 107 minutes", or "28 minutes" when the two ends round to the same. The sentence adds "about". */
function minutesRange(fastSeconds: number, slowSeconds: number): string {
  const low = Math.max(1, Math.round(fastSeconds / 60))
  const high = Math.round(slowSeconds / 60)
  const word = (m: number) => (m === 1 ? 'minute' : 'minutes')
  return high <= low ? `${low} ${word(low)}` : `${low} to ${high} ${word(high)}`
}

function timeText(seconds: number): string {
  if (seconds < 90) return `about ${seconds} seconds left`
  const minutes = Math.round(seconds / 60)
  return `about ${minutes} ${minutes === 1 ? 'minute' : 'minutes'} left`
}

const STATUS_WORDS: Record<Row['status'], string> = {
  differs: 'Different from the copy. A fault: it was changed or damaged.',
  'changed-since-copy': 'Changed since it was copied, probably by play. Not a fault.',
  missing: 'Not on the card any more.',
  unreadable: "Couldn't be read. Not a fault yet: check again after putting the card back in."
}

function Screen({ driveId, run, cancel, progress }: ToolScreenProps) {
  const { level: savedLevel } = useHelpLevel()
  const technical = savedLevel === 'technical'
  const [stage, setStage] = useState<Stage>('start')
  const [view, setView] = useState<View | null>(null)
  const [planId, setPlanId] = useState<string | null>(null)
  const [ticked, setTicked] = useState<Record<string, boolean>>({})
  const [message, setMessage] = useState<string | null>(null)
  const [savesDone, setSavesDone] = useState(false)
  const [result, setResult] = useState<RunResult | null>(null)
  const [check, setCheck] = useState<CheckView | null>(null)
  const [again, setAgain] = useState<AgainView | null>(null)
  const [picked, setPicked] = useState<Record<number, boolean>>({})
  const startedAt = useRef(0)

  async function call<T>(action: string, args?: unknown): Promise<T | null> {
    const res: ToolResult = await run(action, args)
    if (!res.ok) {
      setMessage(res.message ?? MESSAGES[res.reason] ?? MESSAGES.failed!)
      return null
    }
    return res.value as T
  }

  async function chooseFolder(kind: 'folder' | 'copy' = 'folder') {
    setMessage(null)
    const got = await call<Picked>('pick', { kind })
    if (!got || got.cancelled) return
    setPlanId(got.planId ?? null)
    setView(got)
    setTicked(Object.fromEntries(got.sections.filter((s) => s.isConsole || s.leftOutReason === null).map((s) => [s.key, s.files > 0 && s.leftOutReason === null])))
    setStage('preview')
  }

  const chosen = () => Object.keys(ticked).filter((k) => ticked[k])

  async function copy() {
    if (!planId) return
    setMessage(null)
    setSavesDone(false)
    setStage('running')
    startedAt.current = Date.now()
    const sections = chosen()
    const first = await call<RunResult>('run', { planId, sections, part: 'saves' })
    if (!first) return setStage('preview')
    if (first.status !== 'done') {
      setResult(first)
      setMessage(first.message)
      return setStage('result')
    }
    setSavesDone(true)
    // The second run counts its own bytes from zero, so its clock starts now.
    startedAt.current = Date.now()
    const second = await call<RunResult>('run', { planId, sections, part: 'rest' })
    // One result for both runs, so a save with a problem is never hidden by the rest going well.
    const both = joinRuns(first, second)
    setResult(both)
    if (second) setMessage(both.status === 'done' ? null : both.message)
    setStage('result')
  }

  async function stop() {
    await cancel()
  }

  async function checkNow() {
    setMessage(null)
    setStage('checked')
    const got = await call<CheckView>('check')
    if (got) setCheck(got)
    setPicked({})
  }

  async function copyAgain() {
    if (!check) return
    const indices = Object.keys(picked).filter((k) => picked[Number(k)]).map(Number)
    const res = await call<AgainView>('again', { indices })
    if (!res) return
    setAgain(res)
    setStage('running')
    startedAt.current = Date.now()
    const out = await call<RunResult>('run', { planId, sections: chosen(), part: 'all' })
    if (out) setResult(out)
    setStage('result')
  }

  // The time left comes from the real speed so far (files and bytes), not from the start.
  const remaining =
    progress && progress.total > 0
      ? timeLeftSeconds(Date.now() - startedAt.current, { files: progress.files?.done ?? 0, bytes: progress.done }, { files: progress.files?.total ?? 0, bytes: progress.total })
      : null
  // The preview's time range and the room note, for the sections ticked now.
  const tickedSections = view ? view.sections.filter((s) => ticked[s.key]) : []
  const tickedFiles = tickedSections.reduce((n, s) => n + s.files, 0)
  const tickedBytes = tickedSections.reduce((n, s) => n + s.bytes, 0)
  const time = tickedFiles > 0 ? fillTimeRange(tickedFiles, tickedBytes) : null
  const allBytes = view ? view.sections.reduce((n, s) => n + s.bytes, 0) : 0
  // Many small files take more room than their bytes: each file takes whole blocks of the card's size.
  const blockNote = view && view.blockBytes > 0 && view.neededBytes > allBytes * 1.05

  return (
    <div className="fill-screen">
      <p className="fill-lead">
        Copies the consoles from a folder on this computer onto this card. The folder is only read. Saves are copied first, so they are safe even if you stop.
      </p>

      {message && <p className="fill-message" role="alert">{message}</p>}

      {stage === 'start' && (
        <section className="fill-block">
          <p>{UNDO_NOTE}</p>
          <button type="button" className="primary" onClick={() => void chooseFolder('folder')}>
            Choose the folder
          </button>
          <button type="button" className="outline" onClick={() => void chooseFolder('copy')}>
            From a copy of my old card
          </button>
        </section>
      )}

      {stage === 'preview' && view && (
        <section className="fill-block">
          {view.refusal ? (
            <p className="fill-message">{view.refusal}</p>
          ) : (
            <>
              <p>{UNDO_NOTE}</p>
              {!technical ? (
                <p>
                  Everything recognised is ticked. {folderCount(view.sections.filter((s) => ticked[s.key]).length)} will be copied.
                </p>
              ) : null}
              {view.sections.map((s) => (
                <label key={s.key} className="fill-row">
                  <input
                    type="checkbox"
                    checked={!!ticked[s.key]}
                    disabled={s.leftOutReason !== null}
                    onChange={(e) => setTicked({ ...ticked, [s.key]: e.target.checked })}
                  />
                  <span>
                    <strong>{s.name}</strong> {s.files} files, {bytesText(s.bytes)}
                    {s.leftOutReason && <span className="fill-note"> Left out: {s.leftOutReason}</span>}
                    {technical && s.alreadyOnCard + s.doneEarlier + s.differentOnCard > 0 && (
                      <span className="fill-note">
                        {' '}
                        {s.doneEarlier} copied earlier, {s.alreadyOnCard} already on the card, {s.differentOnCard} different and left alone
                      </span>
                    )}
                  </span>
                </label>
              ))}
              {time && (
                <p>
                  Copying {tickedFiles.toLocaleString('en-US')} files takes about {minutesRange(time.fastSeconds, time.slowSeconds)}, then about{' '}
                  {minutesRange(time.checkFastSeconds, time.checkSlowSeconds)} to check. A new card is at the fast end, an old one at the slow end.
                </p>
              )}
              <p>
                Needs {bytesText(view.neededBytes)}. The files are {bytesText(allBytes)}.
                {blockNote && ` Many small files take more room on a card: each one takes whole blocks of ${formatSize(view.blockBytes)}.`}
                {' '}Free on the card: {bytesText(view.freeBytes)}.
                {view.shortBytes !== null && (
                  <span className="fill-message"> Not enough room: {bytesText(view.shortBytes)} short. Untick a console to make room.</span>
                )}
              </p>
              {technical && view.leftOut.length > 0 && (
                <details>
                  <summary>Left out ({view.leftOutCount})</summary>
                  <ul>
                    {view.leftOut.map((l, i) => (
                      <li key={i}>
                        {l.rel}: {l.reason}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
              <button type="button" className="primary" disabled={chosen().length === 0 || view.shortBytes !== null} onClick={() => void copy()}>
                {technical ? 'Start the copy' : 'Fill the card'}
              </button>
            </>
          )}
        </section>
      )}

      {stage === 'running' && (
        <section className="fill-block" aria-live="polite">
          <p>{savesDone ? 'Your saves are on the card. Leave it in until the rest is copied.' : 'Copying the saves first.'}</p>
          {progress && (
            <p>
              {bytesText(progress.done)} of {bytesText(progress.total)}
              {progress.files && progress.files.total > 0 ? `, ${progress.files.done.toLocaleString('en-US')} of ${progress.files.total.toLocaleString('en-US')} files` : ''}
              {remaining !== null ? `, ${timeLeft(remaining)}` : ''}
            </p>
          )}
          <button type="button" className="outline" onClick={() => void stop()}>
            Stop
          </button>
        </section>
      )}

      {stage === 'result' && result && (
        <section className="fill-block">
          <p>
            {result.status === 'done'
              ? fillDoneText(result)
              : 'Not finished. Files already copied are kept. Go on later to carry on.'}
          </p>
          {result.problems.length > 0 && (
            <ul>
              {result.problems.map((p, i) => (
                <li key={i}>{p}</li>
              ))}
            </ul>
          )}
          {result.status === 'done' && <SavePlaceLine driveId={driveId} />}
          {result.status !== 'done' && (
            <button type="button" className="primary" onClick={() => void copy()}>
              Go on
            </button>
          )}
          <button type="button" className="primary" onClick={() => void checkNow()}>
            Check the copy
          </button>
        </section>
      )}

      {stage === 'checked' && check && (
        <section className="fill-block">
          <p>
            Checked {check.checked} files{check.stopped ? ' (stopped early)' : ''}. Fine: {check.fine}.
            {check.notRecorded > 0 && ` ${check.notRecorded} were already on the card before this copy and were not read here.`}
          </p>
          <p className="fill-note">{check.note}</p>
          {check.rows.length === 0 ? (
            <p>Every file read back the same.</p>
          ) : (
            <ul className="fill-list">
              {check.rows.map((r) => (
                <li key={r.index}>
                  <label className="fill-row">
                    <input
                      type="checkbox"
                      checked={!!picked[r.index]}
                      disabled={r.status === 'unreadable'}
                      onChange={(e) => setPicked({ ...picked, [r.index]: e.target.checked })}
                    />
                    <span>
                      {r.rel} <span className="fill-note">{STATUS_WORDS[r.status]}</span>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          )}
          {again && (
            <p>
              Set aside {again.movedCount} files. {again.asks.length > 0 && `${again.asks.length} saves or lists changed: asked, not moved.`}
            </p>
          )}
          {check.rows.length > 0 && (
            <button type="button" className="primary" onClick={() => void copyAgain()} disabled={!Object.values(picked).some(Boolean)}>
              Copy these again
            </button>
          )}
          <button type="button" className="outline" onClick={() => void eject()}>
            Eject the card
          </button>
        </section>
      )}
    </div>
  )

  async function eject() {
    const ejected = await window.studio.ejectCard(driveId)
    const words: Record<string, string> = {
      done: 'The card can be taken out now.',
      'in-use': 'Something is still using the card. Close it and try again.',
      busy: 'Something is still writing to the card. Wait, then try again.',
      failed: 'The card could not be ejected. Nothing was changed.'
    }
    setMessage(words[ejected.status] ?? words.failed!)
  }
}

function timeLeft(seconds: number): string {
  return timeText(seconds)
}

const folderCount = (n: number): string => (n === 1 ? '1 folder' : `${n} folders`)

export const tool: ToolScreen = {
  id: 'fill-from-folder',
  title: 'Fill this card from a folder',
  summary: 'Copy games and saves from a folder on this computer onto this card.',
  group: 'Games',
  Screen
}
