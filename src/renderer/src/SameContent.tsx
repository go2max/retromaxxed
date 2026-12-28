import { useState } from 'react'
import type { DuplicateGroup } from '../../core/types'
import { plural } from './ListParts'

/** Results of a byte-for-byte check: which copies are the same file, and how far the check got. */
export interface SameState {
  /** Game ids of copies that have an identical copy in the same group, mapped to that other copy's name. */
  sameAs: Map<string, string>
  checked: number
  stopped: boolean
  unreadable: number
}

/** Ids in every group. Only these are compared, so nothing outside the list is read. */
function idsOf(groups: DuplicateGroup[]): string[] {
  return [...new Set(groups.flatMap((g) => g.copies.map((c) => c.game.id)))]
}

/**
 * Compares copies byte for byte, but only when asked. Shows progress and a stop button.
 * Matching files are reported only, never ticked: the person decides.
 */
export function CompareContents({
  driveId,
  groups,
  onResult
}: {
  driveId: string
  groups: DuplicateGroup[]
  onResult: (state: SameState | null) => void
}) {
  const [running, setRunning] = useState<{ done: number; total: number } | null>(null)
  const [summary, setSummary] = useState<string | null>(null)

  async function start() {
    const ids = idsOf(groups)
    setSummary(null)
    setRunning({ done: 0, total: 0 })
    const stopListening = window.studio.onCompareProgress((progress) => setRunning(progress))
    const result = await window.studio.compareCopies(driveId, ids).catch(() => null)
    stopListening()
    setRunning(null)
    if (!result) {
      setSummary('The card could not be checked right now. Try again when it is ready.')
      return
    }
    const nameOf = new Map<string, string>()
    for (const g of groups) for (const c of g.copies) nameOf.set(c.game.id, c.game.fileName)
    const sameAs = new Map<string, string>()
    for (const group of result.groups) {
      for (const id of group) {
        const other = group.find((o) => o !== id)
        if (other) sameAs.set(id, nameOf.get(other) ?? 'another copy')
      }
    }
    onResult({ sameAs, checked: result.checked, stopped: result.stopped, unreadable: result.unreadable.length })
    const same = sameAs.size
    const parts = [
      `Checked ${result.checked.toLocaleString()} ${plural(result.checked, 'file', 'files')}.`,
      same > 0
        ? `${same.toLocaleString()} ${plural(same, 'copy is', 'copies are')} the same file as another copy.`
        : 'No copies are the same file.',
      result.unreadable.length > 0
        ? `${result.unreadable.length.toLocaleString()} could not be checked, so they are not marked either way.`
        : null,
      result.stopped ? 'Stopped early. Results are partial.' : null
    ]
    setSummary(parts.filter(Boolean).join(' '))
  }

  return (
    <div className="compare-contents">
      {running ? (
        <p className="muted small" role="status">
          Checking contents{running.total > 0 ? `: ${running.done.toLocaleString()} of ${running.total.toLocaleString()} files` : '…'}{' '}
          <button type="button" className="link" onClick={() => void window.studio.stopCompare()}>
            Stop
          </button>
        </p>
      ) : (
        <button type="button" className="link" onClick={() => void start()} disabled={groups.length === 0}>
          Compare contents byte for byte
        </button>
      )}
      {summary && !running && <p className="muted small" role="status">{summary}</p>}
    </div>
  )
}
