import { useCallback, useEffect, useRef, useState } from 'react'
import type { CardQuestion as Question } from '../../core/save-vault'
import './card-question.css'

/*
 * "Is this the card called ...?" A card with old copies of the same size (from an earlier version, or another card) is
 * asked once. The answer is kept on this computer. The window never sends or gets a path: it sends the card's id and
 * one word.
 */

export type Answer = 'yes' | 'other' | 'not-sure'

const ANSWER_WORDS: Record<string, string> = {
  linked: 'Linked. The old copies are now this card\'s copies.',
  saved: 'Saved. This card keeps its own copies from now on.',
  'no-question': 'There is nothing to answer right now.',
  unreadable: 'Couldn\'t tell which card this is, so nothing was saved. Your card wasn\'t changed.',
  failed: 'Couldn\'t save your answer. Your card wasn\'t changed. Try again.'
}

/** Reads the open question for a card. Null when none is open or it can't be read. */
export function useCardQuestion(driveId: string) {
  const [question, setQuestion] = useState<Question | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const latest = useRef(0)

  const reload = useCallback(async () => {
    const ticket = ++latest.current
    try {
      const next = await window.studio.cardQuestion(driveId)
      if (ticket === latest.current) setQuestion(next)
    } catch {
      if (ticket === latest.current) setQuestion(null)
    }
  }, [driveId])

  useEffect(() => {
    setMessage(null)
    void reload()
    return () => {
      latest.current++
    }
  }, [reload])

  const answer = useCallback(
    async (word: Answer, onDone?: () => void) => {
      setBusy(true)
      try {
        const reply = await window.studio.cardAnswer(driveId, word)
        setMessage(reply === null ? 'Couldn\'t save your answer. Your card wasn\'t changed. Try again.' : (ANSWER_WORDS[reply.status] ?? ANSWER_WORDS.failed!))
      } catch {
        setMessage(ANSWER_WORDS.failed!)
      } finally {
        setBusy(false)
      }
      await reload()
      onDone?.()
    },
    [driveId, reload]
  )

  return { question, message, busy, answer }
}

/** One calm line on the card's page, under its name, while a question is open. */
export function CardQuestionLine({ question }: { question: Question | null }) {
  if (!question) return null
  return (
    <p className="muted card-question-line">
      Is this the card called {question.name}? Answer on the Saves tab.
    </p>
  )
}

export function CardQuestionBlock({ driveId, onAnswered }: { driveId: string; onAnswered: () => void }) {
  const { question, message, busy, answer } = useCardQuestion(driveId)
  if (!question && !message) return null
  if (!question) {
    return (
      <section className="section card-question" aria-live="polite">
        <p className="muted">{message}</p>
      </section>
    )
  }
  const count = question.keptSaves
  const folded = question.state === 'folded'
  return (
    <section className="section card-question" aria-labelledby="card-question-title">
      <h2 id="card-question-title">Is this the same card?</h2>
      {folded ? (
        <p>
          Not sure yet whether this is the card called <strong>{question.name}</strong>. We'll ask again on another day.
        </p>
      ) : (
        <p>
          Is this the card called <strong>{question.name}</strong>? This computer has {count} kept {count === 1 ? 'save' : 'saves'} from a card of
          the same size.
        </p>
      )}
      {question.newestDay && <p className="muted">The newest of them is from {question.newestDay}.</p>}
      <div className="card-question-buttons" role="group" aria-label="Your answer">
        <button className="outline" disabled={busy} onClick={() => void answer('yes', onAnswered)}>
          Yes
        </button>
        <button className="outline" disabled={busy} onClick={() => void answer('other', onAnswered)}>
          No, it's another card
        </button>
        {!folded && (
          <button className="outline" disabled={busy} onClick={() => void answer('not-sure', onAnswered)}>
            Not sure
          </button>
        )}
      </div>
      {message && (
        <p className="muted" role="status">
          {message}
        </p>
      )}
      <div className="card-question-copies">
        <h3>Copies from a card of the same size</h3>
        <p className="muted">Read only. Nothing here is changed by looking.</p>
        <ul>
          {question.copies.map((copy, i) => (
            <li key={`${i}-${copy.name}`}>
              <span>{copy.name}</span>
              {copy.seen && <span className="muted"> · {copy.seen.slice(0, 10)}</span>}
            </li>
          ))}
        </ul>
      </div>
    </section>
  )
}
