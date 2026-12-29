import { NOT_MAINTAINED } from './text'
import { HelpWord } from '../help/HelpWord'

/** The quiet section on the Overview of an ArkOS card. It names no exact system. */
export function MoveEntry({ onMove, onFormat }: { onMove: () => void; onFormat?: () => void }) {
  return (
    <section className="section move-entry" aria-labelledby="this-system">
      <h3 id="this-system">This system</h3>
      <p>{NOT_MAINTAINED}</p>
      <p>
        <button className="outline" onClick={onMove}>
          Move to a new system
        </button>
      </p>
      {onFormat && (
        <p className="muted small">
          <HelpWord id="make-games-card">A games card</HelpWord> holds only games and saves. Making one erases the card you choose.
        </p>
      )}
      {onFormat && (
        <p>
          <button className="outline" onClick={onFormat}>
            Make a games card
          </button>
        </p>
      )}
    </section>
  )
}
