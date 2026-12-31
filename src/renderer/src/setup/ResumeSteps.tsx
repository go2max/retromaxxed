import { useEffect, useRef, useState } from 'react'

/**
 * The new-cards entry when steps were saved half way. It stays English as a whole block: its "Start over" question says
 * the steps are forgotten, and those words are kept English until a native speaker has checked them.
 */
export function ResumeSteps({ onGo, onChanged }: { onGo: () => void; onChanged: () => void }) {
  const [askStart, setAskStart] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  // Keyboard: the question opens on "Keep going"; when it closes, focus goes back to "Start over".
  const startOpener = useRef<HTMLButtonElement>(null)
  const startKeep = useRef<HTMLButtonElement>(null)
  const startWasOpen = useRef(false)
  useEffect(() => {
    if (askStart) startKeep.current?.focus()
    else if (startWasOpen.current) startOpener.current?.focus()
    startWasOpen.current = askStart
  }, [askStart])

  const startOver = async () => {
    setNote(null)
    try {
      const view = await window.studio.newCards.event({ type: 'start-over' })
      if (view.notice) setNote(view.notice)
      setAskStart(false)
      onChanged()
    } catch {
      setNote("Couldn't start over. The steps stay as they were, and nothing was changed.")
    }
  }

  return (
    <section className="set-up" aria-labelledby="new-cards-entry">
      <h2 id="new-cards-entry">New cards for my handheld</h2>
      <p>You started making new cards before. Your steps are saved.</p>
      <p>
        <button className="primary" onClick={onGo}>
          Go on with my new cards
        </button>{' '}
        <button ref={startOpener} className="link" onClick={() => setAskStart(true)}>
          Start over
        </button>
      </p>
      {askStart && (
        <div className="callout" role="alert">
          <p>Start over? The steps are forgotten. The copy of the old card is kept. No card is touched.</p>
          <p className="card-actions">
            <button className="outline" onClick={() => void startOver()}>
              Yes, start over
            </button>
            <button ref={startKeep} className="link" onClick={() => setAskStart(false)}>
              Keep going
            </button>
          </p>
        </div>
      )}
      {note && <p className="callout problem" role="alert">{note}</p>}
    </section>
  )
}
