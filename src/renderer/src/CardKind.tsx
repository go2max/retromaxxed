import { useState } from 'react'
import type { CardReport } from '../../core/types'
import { KIND_CHOICES, KIND_WORDS, type Pairing } from '../../core/card-kind'

/**
 * What the card holds and how it goes with another card. Plain words, one line for each fact.
 * Nothing here is a claim the scan can't back: a single system card is always "may be on a second card".
 */
export function KindSection({
  report,
  pairing,
  onOpenCard,
  onChanged
}: {
  report: CardReport
  pairing: Pairing | undefined
  onOpenCard: (id: string) => void
  onChanged: () => void
}) {
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const holdsSystem = report.layout === 'system-and-games' || report.layout === 'system-only'
  const goesWith = pairing?.status === 'goes-with' ? pairing : null

  // The sample card can't be corrected. With no second card to name either, there is nothing to show.
  if (report.isSample && !pairing?.status.match(/goes-with|choose/) && report.layout !== 'system-only') return null

  async function choose(kind: string) {
    setSaving(true)
    setFailed(false)
    try {
      const ok = await window.studio.setCardKind(report.driveId, kind as CardReport['layout'])
      if (!ok) setFailed(true)
      else onChanged()
    } catch {
      setFailed(true)
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="section">
      <h3>This card</h3>
      {goesWith && holdsSystem && (
        <p>
          {/* A card that starts the handheld can hold games as well, so don't say they are only on the other one. */}
          {report.consoles.length > 0 ? 'This card has games too. Your games card is' : 'Games, Saves and Artwork are on'}{' '}
          <button className="link" onClick={() => onOpenCard(goesWith.partnerId)}>
            {goesWith.partnerName}
          </button>
          .
        </p>
      )}
      {!goesWith && report.layout === 'system-only' && (
        <>
          <p>The games may be on a second card.</p>
          <details>
            <summary>Why?</summary>
            <p className="muted">
              A computer can't tell from one card whether there is a second one. On ArkOS, the games card is chosen in
              Options, then Advanced. Plug the second card in to see whether it goes with this one.
            </p>
          </details>
        </>
      )}
      {pairing?.status === 'choose' && (
        <p className="muted">More than two cards are plugged in, so the app doesn't guess which ones go together.</p>
      )}
      {!report.isSample && (
        <label className="kind-choice">
          <span>Kind of card</span>
          <select value={report.layout} disabled={saving} onChange={(e) => void choose(e.target.value)}>
            {KIND_CHOICES.map((kind) => (
              <option key={kind} value={kind}>
                {KIND_WORDS[kind]}
              </option>
            ))}
          </select>
        </label>
      )}
      {report.detectedLayout && (
        <p className="muted">You chose this kind. The scan found: {KIND_WORDS[report.detectedLayout]}.</p>
      )}
      {failed && <p className="warn-text">Couldn't save your choice. Nothing on the card was changed. Try again.</p>}
    </section>
  )
}
