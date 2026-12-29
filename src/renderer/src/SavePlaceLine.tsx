import { useEffect, useState, type ReactElement } from 'react'
import type { SavePlaceReport } from '../../core/save-place'
import { MAX_NAMED_PROBLEMS } from '../../core/save-place-words'

const COULD_NOT = "Couldn't check where the saves are, so nothing is said about them."

/**
 * One short line under a result: whether the saves sit where the emulator looks for them. Reads only, so it never
 * holds the card's busy flag. Shows nothing until the check answers. "Show all" lists every problem when the line
 * names only some.
 */
export function SavePlaceLine({ driveId }: { driveId: string }): ReactElement | null {
  const [report, setReport] = useState<SavePlaceReport | null>(null)
  const [all, setAll] = useState(false)
  useEffect(() => {
    let live = true
    window.studio
      .runTool(driveId, 'save-place', 'check')
      .then((result) => {
        if (!live) return
        const value = result.ok ? (result.value as SavePlaceReport | null) : null
        setReport(value && typeof value.line === 'string' ? value : { status: 'unreadable', counted: 0, fits: 0, notKnown: 0, problems: [], line: COULD_NOT })
      })
      .catch(() => live && setReport({ status: 'unreadable', counted: 0, fits: 0, notKnown: 0, problems: [], line: COULD_NOT }))
    return () => {
      live = false
    }
  }, [driveId])
  if (report === null) return null
  const more = report.problems.length > MAX_NAMED_PROBLEMS
  return (
    <div className="save-place">
      <p className="muted small" role="status">
        Saves: {report.line}
      </p>
      {more && (
        <p>
          <button className="link" aria-expanded={all} onClick={() => setAll((v) => !v)}>
            {all ? 'Hide the list' : 'Show all'}
          </button>
        </p>
      )}
      {more && all && (
        <ul className="problems">
          {report.problems.map((p, i) => (
            <li key={i}>
              {p.name}: {p.reason}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
