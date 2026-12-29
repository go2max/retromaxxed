import { useEffect, useState } from 'react'
import { dayWords } from '../../core/job-time'

/*
 * One quiet line on the card's page when a finished format may have left this card's history under its old fingerprint.
 * It asks nothing itself: the question is answered on the card's history page (opened from here).
 */
export function NewLifeLine({ driveId, onOpen }: { driveId: string; onOpen: () => void }) {
  const [carry, setCarry] = useState<{ date: string } | null>(null)

  useEffect(() => {
    let stale = false
    setCarry(null)
    void (async () => {
      const result = await window.studio.runTool(driveId, 'card-health', 'status').catch(() => null)
      const view = result && result.ok ? (result.value as { carry?: { date: string } | null } | null) : null
      if (!stale && view?.carry) setCarry({ date: view.carry.date })
    })()
    return () => {
      stale = true
    }
  }, [driveId])

  if (!carry) return null
  return (
    <p className="muted new-life-line" role="note">
      This card was made ready for games on {dayWords(carry.date)}. Is it the same card with a new life?{' '}
      <button type="button" className="link" onClick={onOpen}>
        Answer on its history
      </button>
    </p>
  )
}
