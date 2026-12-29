import { useCallback, useEffect, useState } from 'react'
import type { CheckResult, DiskRow } from '../../../core/computer-check'
import { formatFreeUp } from '../../../core/space-words'
import { checkWord } from './text'
import { move } from './useMove'

/**
 * "Check this computer", at the top of the flow. It reads the disks, the battery and the unpacker, and changes
 * nothing. If the check can't be made at all, every line says "couldn't tell": nothing is shown as fine.
 * When all is fine, one line says so. Otherwise only the lines that need attention or couldn't be told show; the
 * rest sit behind "Details".
 */
export function ComputerCheck({ driveId, refreshKey = '' }: { driveId: string; refreshKey?: string }) {
  const [result, setResult] = useState<CheckResult | null>(null)
  const [looking, setLooking] = useState(true)
  const [failed, setFailed] = useState(false)

  // The first answer comes at once; slow facts show "Looking…" and the window asks again until none is left.
  const run = useCallback(() => {
    setLooking(true)
    setFailed(false)
    move
      .computerCheck(driveId, true)
      .then((r) => {
        setResult(r)
        setFailed(r === null)
        setLooking(false)
      })
      .catch(() => {
        setResult(null)
        setFailed(true)
        setLooking(false)
      })
  }, [driveId])

  // Runs again when the folder or the copy's choice changes, so the check never shows an old choice.
  useEffect(() => run(), [run, refreshKey])

  const busy = result?.busy === true
  useEffect(() => {
    if (!busy) return
    let alive = true
    const timer = setTimeout(() => {
      move
        .computerCheck(driveId, false)
        .then((r) => {
          if (alive && r) setResult(r)
          if (alive && r === null) setFailed(true)
        })
        .catch(() => alive && setFailed(true))
    }, 400)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [busy, driveId, result])

  const visible = result?.lines.filter((l) => l.state !== 'fine') ?? []
  const hidden = result?.lines.filter((l) => l.state === 'fine') ?? []

  return (
    <section className="section move-check" aria-labelledby="check-title">
      <h2 id="check-title">Check this computer</h2>
      <p className="muted">Looks at the free space, the battery and the unpacking program. It changes nothing.</p>

      {looking && <p role="status">Looking…</p>}
      {!looking && failed && (
        <p className="callout" role="alert">
          Couldn't check this computer. Nothing was changed. Try again.
        </p>
      )}

      {result && (
        <>
          {result.ready ? (
            <p role="status">
              <strong>This computer is ready.</strong> {spaceSummary(result.disks)}
            </p>
          ) : (
            <ul className="check-lines">
              {visible.map((line) => (
                <li key={line.id} className="check-line" data-state={line.state}>
                  <span className="check-word">{checkWord(line.state)}</span>
                  <span className="check-title">{line.title}</span>
                  <span className="check-text">{line.text}</span>
                </li>
              ))}
            </ul>
          )}
          {result.blocked.length > 0 && (
            <ul className="callout problem" role="alert" aria-label="Steps that can't go ahead yet">
              {result.blocked.map((b, i) => (
                <li key={`${b.step}-${i}`}>
                  Step {b.step}: {b.text}
                </li>
              ))}
            </ul>
          )}
          {hidden.length > 0 && (
            <details className="check-details">
              <summary>Details</summary>
              <ul className="check-lines">
                {(result.ready ? result.lines : hidden).map((line) => (
                  <li key={line.id} className="check-line" data-state={line.state}>
                    <span className="check-word">{checkWord(line.state)}</span>
                    <span className="check-title">{line.title}</span>
                    <span className="check-text">{line.text}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}

      <p>
        <button className="outline" onClick={run} disabled={looking || busy}>
          Check again
        </button>
      </p>
    </section>
  )
}

/** "Needs 15.2 GB, 54.2 GB free." per disk, in plain words. */
function spaceSummary(disks: DiskRow[]): string {
  if (disks.length === 0) return ''
  return disks
    .map((d) => (d.needed === 0 ? `${d.name} has enough space for the steps still to do.` : `${d.name} needs ${formatFreeUp(d.needed)} and has ${formatFreeUp(d.free ?? 0)} free.`))
    .join(' ')
}
