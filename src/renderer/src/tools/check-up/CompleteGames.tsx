import { useState } from 'react'
import type { ToolScreenProps } from '../index'
import { useHelpLevel } from '../../help-level/useHelpLevel'

/*
 * "Check that my games are complete". Reads every game's file in the main process, then lists only the games that
 * are not complete. Nothing is put aside until the person presses Yes after a preview. In "Do it for me" the
 * incomplete games are filled in as chosen; in "Let me decide" nothing is chosen.
 * The window sends row numbers only. Names and reasons come from the card, shown as plain text.
 */

interface Row {
  index: number
  fileName: string
  consoleName: string
  verdict: 'complete' | 'incomplete' | 'looks-damaged' | 'cannot-tell'
  reason: string
  share: number | null
  reinstall: boolean
}

interface CompleteReport {
  checked: number
  total: number
  limited: boolean
  stopped: boolean
  couldNotOpen: number
  maxGames: number
  counts: { complete: number; incomplete: number; damaged: number; cannotTell: number }
  rows: Row[]
}

interface Preview {
  planId: string
  games: number
  files: number
  bytes: number
  names: string[]
  skipped: string[]
  kept: string
}

const VERDICT_WORD: Record<Row['verdict'], string> = {
  complete: 'Complete',
  incomplete: 'Not complete',
  'looks-damaged': 'Looks damaged',
  'cannot-tell': "Can't tell"
}

/** Bytes in plain words: KB under a megabyte, MB above. */
function sizeWords(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024)).toLocaleString()} KB`
  return `${Math.round(bytes / (1024 * 1024)).toLocaleString()} MB`
}

function refusalText(value: unknown): string {
  const v = value as { reason?: unknown } | null
  return typeof v?.reason === 'string' ? v.reason : "That didn't work. Check the card is still in, then try again."
}

export function CompleteGames({ run, cancel, progress }: Pick<ToolScreenProps, 'run' | 'cancel' | 'progress'>) {
  const help = useHelpLevel()
  const auto = help.level === 'auto'
  const [busy, setBusy] = useState<string | null>(null)
  const [report, setReport] = useState<CompleteReport | null>(null)
  const [picked, setPicked] = useState<Set<number>>(new Set())
  const [preview, setPreview] = useState<Preview | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [undoable, setUndoable] = useState(false)

  const check = async () => {
    setProblem(null)
    setNote(null)
    setPreview(null)
    setBusy('check')
    const outcome = await run('completeCheck')
    setBusy(null)
    if (!outcome.ok) {
      setProblem(outcome.reason === 'cancelled' ? 'Stopped. Nothing was put aside.' : "That didn't work. Check the card is still in, then try again.")
      return
    }
    const value = outcome.value as { status?: string } & Partial<CompleteReport>
    if (value.status !== 'done') {
      setProblem(refusalText(outcome.value))
      return
    }
    const next = value as CompleteReport
    setReport(next)
    // In "Do it for me" the incomplete games are filled in; programs to install again are never filled in.
    setPicked(auto ? new Set(next.rows.filter((r) => r.verdict === 'incomplete' && !r.reinstall).map((r) => r.index)) : new Set())
  }

  const toggle = (index: number, on: boolean) => {
    const next = new Set(picked)
    if (on) next.add(index)
    else next.delete(index)
    setPicked(next)
    setPreview(null)
  }

  const askPreview = async () => {
    setProblem(null)
    setNote(null)
    setBusy('preview')
    const outcome = await run('completePreview', { indexes: [...picked] })
    setBusy(null)
    if (outcome.ok && (outcome.value as { status?: string }).status === 'ready') {
      setPreview(outcome.value as Preview)
    } else {
      setProblem(outcome.ok ? refusalText(outcome.value) : "That didn't work. Check the card is still in, then try again.")
    }
  }

  const yes = async () => {
    if (!preview) return
    setProblem(null)
    setBusy('apply')
    const outcome = await run('completeApply', { planId: preview.planId })
    setBusy(null)
    setPreview(null)
    const status = outcome.ok ? (outcome.value as { status?: string }).status : 'failed'
    if (status === 'done' || status === 'interrupted') {
      setUndoable(true)
      setNote(`Put aside ${preview.games} ${preview.games === 1 ? 'game' : 'games'}. Their saves were kept. You can undo this.`)
      await check()
    } else {
      setProblem(outcome.ok ? refusalText(outcome.value) : "Nothing was put aside. Check the card is still in, then try again.")
    }
  }

  const undo = async () => {
    setProblem(null)
    setBusy('undo')
    const outcome = await run('completeUndo')
    setBusy(null)
    if (outcome.ok && (outcome.value as { status?: string }).status === 'done') {
      setUndoable(false)
      setNote('The games were put back where they were.')
      await check()
    } else {
      setProblem(outcome.ok ? refusalText(outcome.value) : 'The games could not be put back. Nothing was overwritten. See History.')
    }
  }

  if (busy === 'check') {
    return (
      <section aria-live="polite" className="check-complete">
        <p>
          Checking every game's file. This only reads. Checking {progress?.done ?? 0} of {progress?.total ?? 0}.
        </p>
        <p>
          <button type="button" className="outline" onClick={cancel}>
            Stop
          </button>
        </p>
      </section>
    )
  }

  const incomplete = report?.rows.filter((r) => r.verdict === 'incomplete') ?? []
  const others = report?.rows.filter((r) => r.verdict !== 'incomplete') ?? []
  return (
    <section className="check-complete">
      <h3>Incomplete games</h3>
      <p className="muted small">
        Each game's own file is checked for its size and checksum. A game that is not whole is not copied to a card. Saves and memory cards are never touched.
      </p>
      <p>
        <button type="button" className="outline" onClick={check} disabled={busy !== null}>
          Check that my games are complete
        </button>
      </p>
      {report && (
        <>
          <p className="small" role="status">
            {report.stopped ? 'Stopped early. ' : ''}
            Checked {report.checked} of {report.total} games. Complete: {report.counts.complete}. Not complete: {report.counts.incomplete}. Looks damaged: {report.counts.damaged}. Can't tell: {report.counts.cannotTell}.
            {report.couldNotOpen > 0 ? ` Could not be opened: ${report.couldNotOpen}, shown as can't tell.` : ''}
          </p>
          {report.limited && (
            <p className="check-warning" role="alert">
              This card has more than {report.maxGames.toLocaleString()} games. Only the first {report.maxGames.toLocaleString()} were checked.
            </p>
          )}
          {incomplete.length === 0 && <p className="small">No game was found that is not whole.</p>}
          {incomplete.length > 0 && (
            <ul className="rows">
              {incomplete.map((r) => (
                <li key={r.index} className="check-step">
                  <div>
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={picked.has(r.index)}
                        disabled={r.reinstall}
                        onChange={(event) => toggle(r.index, event.target.checked)}
                      />
                      <span className="row-name">{r.fileName}</span>
                    </label>{' '}
                    <span className="check-verdict check-verdict-look">{VERDICT_WORD[r.verdict]}</span>
                    <p className="check-sentence small">
                      {r.consoleName}: {r.reason}
                    </p>
                    {r.reinstall && (
                      <p className="check-action small">This program is not complete. It is not set aside. Install it again from its official file.</p>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
          {others.length > 0 && (
            <p className="muted small">
              Other games: {others.length}. Looks damaged or can't tell are not set aside.
            </p>
          )}
          {incomplete.length > 0 && !preview && (
            <p>
              <button type="button" className="outline" onClick={askPreview} disabled={picked.size === 0 || busy !== null}>
                Put aside the incomplete ones
              </button>{' '}
              <span className="muted small">{picked.size} chosen. Nothing moves until you say Yes.</span>
            </p>
          )}
          {preview && (
            <div className="check-preview">
              <p>
                Put aside {preview.games} {preview.games === 1 ? 'game' : 'games'} ({preview.files} {preview.files === 1 ? 'file' : 'files'},{' '}
                {sizeWords(preview.bytes)}). They move to the archive folder on the card, and can be put back.
              </p>
              <ul className="muted small">
                {preview.names.map((name) => (
                  <li key={name}>{name}</li>
                ))}
              </ul>
              <p className="small">{preview.kept}</p>
              {preview.skipped.map((line) => (
                <p key={line} className="small">
                  {line}
                </p>
              ))}
              <p>
                <button type="button" className="primary" onClick={yes} disabled={busy !== null}>
                  Yes, put them aside
                </button>{' '}
                <button type="button" className="outline" onClick={() => setPreview(null)}>
                  Not now
                </button>
              </p>
            </div>
          )}
        </>
      )}
      {note && <p role="status">{note}</p>}
      {undoable && (
        <p>
          <button type="button" className="outline" onClick={undo} disabled={busy !== null}>
            Undo
          </button>
        </p>
      )}
      {problem && <p role="alert">{problem}</p>}
    </section>
  )
}
