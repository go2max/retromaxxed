import { useCallback, useEffect, useState } from 'react'
import type { CheckResult } from '../../../core/computer-check'
import { checkWord } from './text'
import { move } from './useMove'

/**
 * "Check this computer", at the top of the flow. It reads the disks, the battery and the unpacker, and changes
 * nothing. If the check can't be made at all, every line says "couldn't tell": nothing is shown as fine.
 */
export function ComputerCheck({ driveId }: { driveId: string }) {
  const [result, setResult] = useState<CheckResult | null>(null)
  const [looking, setLooking] = useState(true)
  const [failed, setFailed] = useState(false)

  const run = useCallback(() => {
    setLooking(true)
    setFailed(false)
    move
      .computerCheck(driveId)
      .then((r) => {
        setResult(r)
        setFailed(r === null)
      })
      .catch(() => {
        setResult(null)
        setFailed(true)
      })
      .finally(() => setLooking(false))
  }, [driveId])

  useEffect(() => run(), [run])

  return (
    <section className="section move-check" aria-labelledby="check-title">
      <h2 id="check-title">Check this computer</h2>
      <p className="muted">Looks at the free space, the battery and the unpacking program. It changes nothing.</p>

      {looking && <p role="status">Checking…</p>}
      {!looking && failed && (
        <p className="callout" role="alert">
          Couldn't check this computer. Nothing was changed. Try again.
        </p>
      )}

      {!looking && result && (
        <>
          <ul className="check-lines">
            {result.lines.map((line) => (
              <li key={line.id} className="check-line" data-state={line.state}>
                <span className="check-word">{checkWord(line.state)}</span>
                <span className="check-title">{line.title}</span>
                <span className="check-text">{line.text}</span>
              </li>
            ))}
          </ul>
          {result.blocked.length > 0 && (
            <ul className="callout problem" aria-label="Steps that can't go ahead yet">
              {result.blocked.map((b, i) => (
                <li key={`${b.step}-${i}`}>
                  Step {b.step}: {b.text}
                </li>
              ))}
            </ul>
          )}
        </>
      )}

      <p>
        <button className="outline" onClick={run} disabled={looking}>
          Check again
        </button>
      </p>
    </section>
  )
}
