import { useEffect, useState } from 'react'
import type { StockChoice } from '../../core/stock-card'

/** What the main process returns for the stock-card tool's status action. */
interface Status {
  show: boolean
  reasons: string[]
  choice: StockChoice | null
}

/**
 * Shown at the top of the Overview tab when the card matches a known stock-card signature. Calm, never blocks.
 * Shows nothing when the check can't run: a card that couldn't be checked is not called fine or stock.
 */
export function StockCardBanner({ driveId, onBackup }: { driveId: string; onBackup: () => void }) {
  const [status, setStatus] = useState<Status | null>(null)

  useEffect(() => {
    let live = true
    setStatus(null)
    window.studio
      .runTool(driveId, 'stock-card', 'status')
      .then((result) => {
        if (live && result.ok) setStatus(result.value as Status)
      })
      .catch(() => {
        // Nothing to show when the check fails.
      })
    return () => {
      live = false
    }
  }, [driveId])

  const remember = (choice: StockChoice) => {
    window.studio
      .runTool(driveId, 'stock-card', 'set', { choice })
      .then((result) => {
        if (!result.ok) return
        // "It isn't" and hiding take the banner away. "This is my stock card" keeps it, with the words changed.
        setStatus((now) => (now ? { ...now, choice, show: choice === 'mine' } : now))
      })
      .catch(() => {
        // The banner stays as it was. Nothing is lost.
      })
  }

  if (!status?.show) return null
  const mine = status.choice === 'mine'

  return (
    <section className="callout stock-card" aria-labelledby="stock-card-title">
      <h3 id="stock-card-title">This may be the card that came with your handheld</h3>
      <p>
        {mine
          ? 'You told us this is your stock card.'
          : "We can't be sure. We found these signs:"}
      </p>
      <ul>
        {status.reasons.map((reason) => (
          <li key={reason}>{reason}</li>
        ))}
      </ul>
      <p>Before you change anything, make a backup of this card on the Backup tab. It may be the only copy of your files.</p>
      <p className="stock-card-actions">
        <button className="outline" onClick={onBackup}>
          Back up this card
        </button>
        {!mine && (
          <button className="outline" onClick={() => remember('mine')}>
            This is my stock card
          </button>
        )}
        <button className="outline" onClick={() => remember('not-mine')}>
          It isn't a stock card
        </button>
        <button className="link" onClick={() => remember('dismissed')}>
          Hide this message
        </button>
      </p>
    </section>
  )
}
