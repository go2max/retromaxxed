import { useState } from 'react'
import { SET_UP_STEPS, setUpStart } from '../../../core/set-up'

/**
 * The start on the Cards page. It lists the steps in order, then the cards plugged in. The person picks the handheld's
 * card; nothing is picked for them. The picked card opens the existing move flow, which opens the first step not done.
 */
export function SetUp({ driveIds, names, onPick }: { driveIds: string[]; names: Map<string, string>; onPick: (driveId: string) => void }) {
  const [asked, setAsked] = useState(false)
  const start = setUpStart(driveIds)
  return (
    <section className="set-up" aria-labelledby="set-up-title">
      <h2 id="set-up-title">Set up my handheld</h2>
      <ol className="set-up-steps">
        {SET_UP_STEPS.map((step) => (
          <li key={step.id}>{step.title}</li>
        ))}
      </ol>
      {start.kind === 'no-cards' ? (
        <p className="muted">Plug in the handheld's card to start.</p>
      ) : !asked ? (
        <p>
          <button className="primary" onClick={() => setAsked(true)}>
            Set up my handheld
          </button>
        </p>
      ) : (
        <>
          <p>Which card is your handheld's card? Pick one. Nothing is changed until you say yes in each step.</p>
          <ul className="rows">
            {start.driveIds.map((id) => (
              <li key={id}>
                <button className="outline" onClick={() => onPick(id)}>
                  {names.get(id) ?? 'Card'}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  )
}
