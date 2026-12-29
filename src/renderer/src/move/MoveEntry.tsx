import { NOT_MAINTAINED } from './text'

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
        <p>
          <button className="outline" onClick={onFormat}>
            Make a games card
          </button>
        </p>
      )}
    </section>
  )
}
