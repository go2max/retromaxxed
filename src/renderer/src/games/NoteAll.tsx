import { useEffect, useState } from 'react'
import type { NoteSummary } from '../../../core/game-notes'
import './NoteAll.css'

/*
 * "Note language and version for all games" (issue #382). Plan first: the numbers are shown and nothing changes.
 * Then save, once. Undo puts the earlier note file back. Stop ends the reading, and nothing is changed.
 */
type Phase =
  | { kind: 'idle' }
  | { kind: 'reading'; done: number; total: number }
  | { kind: 'planned'; summary: NoteSummary }
  | { kind: 'saved'; summary: NoteSummary }
  | { kind: 'undone' }
  | { kind: 'message'; text: string }

type Outcome = { status: string; summary?: NoteSummary; reason?: string }

/** The app's answer to one action. A failed call is shown as a failure, never as a result. */
function outcomeOf(result: { ok: true; value: unknown } | { ok: false; reason: string; message?: string }): Outcome {
  if (!result.ok) return { status: 'failed', reason: result.message ?? 'That couldn’t be done. Nothing was changed.' }
  return (result.value ?? { status: 'failed' }) as Outcome
}

function count(n: number, one: string, many: string): string {
  return `${n.toLocaleString('en-GB')} ${n === 1 ? one : many}`
}

function summaryLines(s: NoteSummary): string[] {
  return [
    `${count(s.games, 'game', 'games')} on the card.`,
    `${count(s.withLanguage, 'game has', 'games have')} a language.`,
    `${count(s.withVersion, 'game has', 'games have')} a version or build number.`,
    `${count(s.nothing, 'game has', 'games have')} nothing to note.`,
    s.notRead > 0 ? `${count(s.notRead, 'game', 'games')} could not be read, so ${s.notRead === 1 ? 'it is' : 'they are'} not counted as having nothing.` : null,
    s.changed > 0 ? `${count(s.changed, 'note', 'notes')} will be added, changed or taken away.` : 'Nothing will change.'
  ].filter((line): line is string => line !== null)
}

export function NoteAll({ driveId, onSaved }: { driveId: string; onSaved: () => void }) {
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' })
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    return window.studio.onToolProgress((tool, progress, forDrive) => {
      if (tool !== 'game-notes' || forDrive !== driveId) return
      setPhase((current) => (current.kind === 'reading' ? { kind: 'reading', done: progress.done, total: progress.total } : current))
    })
  }, [driveId])

  async function act(action: 'plan' | 'save' | 'undo') {
    setBusy(true)
    if (action === 'plan') setPhase({ kind: 'reading', done: 0, total: 0 })
    try {
      const outcome = outcomeOf(await window.studio.runTool(driveId, 'game-notes', action))
      if (action === 'plan') {
        if (outcome.status === 'planned' && outcome.summary) setPhase({ kind: 'planned', summary: outcome.summary })
        else if (outcome.status === 'cancelled') setPhase({ kind: 'idle' })
        else setPhase({ kind: 'message', text: outcome.reason ?? 'Nothing was read.' })
      } else if (action === 'save') {
        if (outcome.status === 'done' && outcome.summary) {
          setPhase({ kind: 'saved', summary: outcome.summary })
          onSaved()
        } else setPhase({ kind: 'message', text: outcome.reason ?? 'The notes were not saved.' })
      } else {
        if (outcome.status === 'done') {
          setPhase({ kind: 'undone' })
          onSaved()
        } else setPhase({ kind: 'message', text: outcome.reason ?? 'Nothing was put back.' })
      }
    } catch {
      setPhase({ kind: 'message', text: 'That couldn’t be done. Nothing was changed.' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="note-all" aria-label="Notes for all games">
      {phase.kind === 'idle' && (
        <button type="button" className="link" disabled={busy} onClick={() => void act('plan')}>
          Note language and version for all games
        </button>
      )}

      {phase.kind === 'reading' && (
        <div className="note-all-reading" role="status">
          <p className="small muted">
            {phase.total > 0 ? `Reading game ${phase.done.toLocaleString('en-GB')} of ${phase.total.toLocaleString('en-GB')}…` : 'Reading the games…'}
          </p>
          <progress value={phase.done} max={Math.max(1, phase.total)} aria-label="Reading the games" />
          <button type="button" className="link small" onClick={() => void window.studio.cancelTool(driveId, 'game-notes')}>
            Stop
          </button>
        </div>
      )}

      {phase.kind === 'planned' && (
        <div className="note-all-result">
          {summaryLines(phase.summary).map((line) => (
            <p key={line} className="small">
              {line}
            </p>
          ))}
          <p className="note-all-actions">
            <button type="button" disabled={busy || phase.summary.changed === 0} onClick={() => void act('save')}>
              Save these notes
            </button>{' '}
            <button type="button" className="link" disabled={busy} onClick={() => setPhase({ kind: 'idle' })}>
              Close
            </button>
          </p>
        </div>
      )}

      {phase.kind === 'saved' && (
        <div className="note-all-result">
          <p className="small">Saved.</p>
          {summaryLines(phase.summary).map((line) => (
            <p key={line} className="small">
              {line}
            </p>
          ))}
          <p className="note-all-actions">
            <button type="button" className="link" disabled={busy} onClick={() => void act('undo')}>
              Undo
            </button>
          </p>
        </div>
      )}

      {phase.kind === 'undone' && <p className="small muted">The earlier notes are back.</p>}
      {phase.kind === 'message' && <p className="small muted">{phase.text}</p>}
    </section>
  )
}
