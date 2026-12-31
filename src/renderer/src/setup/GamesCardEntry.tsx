import { HelpWord } from '../help/HelpWord'

/**
 * The games-card entry on the start page. It stays English for now: its sentence holds a help word in the middle
 * (the games card), so it is not split into locale keys.
 */
export function GamesCardEntry({ onFormat }: { onFormat: () => void }) {
  return (
    <section className="set-up" aria-labelledby="new-games-card">
      <h2 id="new-games-card">Only a new card for games</h2>
      <p className="muted">
        Make a new card the <HelpWord id="make-games-card">games card</HelpWord>, then fill it from a folder on this computer. Your handheld's card isn't needed for this.
      </p>
      <p>
        <button className="outline" onClick={onFormat}>
          Make a games card
        </button>
      </p>
    </section>
  )
}
