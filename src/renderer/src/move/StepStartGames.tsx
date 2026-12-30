import { SavePlaceLine } from '../SavePlaceLine'
import { useEffect, useState } from 'react'
import { formatSize, fileCount } from '../format'
import {
  chargerText,
  copyOutcomeText,
  GAMES_CHOICE_SAME,
  GAMES_CHOICE_SAME_HELP,
  GAMES_CHOICE_SEPARATE,
  GAMES_CHOICE_SEPARATE_HELP,
  GAMES_PICK_LINE,
  GAMES_PICK_NONE,
  GAMES_QUESTION,
  GAMES_QUESTION_HELP,
  MENU_NAMES_NOTE,
  readyText,
  secondsLeft,
  timeLeftText,
  TWO_CARDS_NEXT
} from './text'
import { move, useSystemOptions, type BringPlanView, type GamesCardRow } from './useMove'
import { cardPlanFor } from '../../../core/games-card-plan'
import { JobProgress, NextStep, type StepProps } from './MoveFlow'
import type { ReadyState } from '../../../core/bring-over'
import type { MoveView } from '../../../main/move-state'

/** Step 6: the first start in the handheld. The practice card's start is simulated when the box is ticked. */
export function StepStart(props: StepProps) {
  const { driveId, view, apply, goTo } = props
  const { chosen } = useSystemOptions(driveId, view.systemId)
  const [ejected, setEjected] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const eject = async () => {
    setBusy(true)
    try {
      const outcome = await move.ejectNew(driveId)
      setEjected(outcome.status === 'done' ? 'It\u2019s safe to take the card out.' : 'The card couldn\u2019t be ejected. Use your computer\u2019s own eject option.')
    } finally {
      setBusy(false)
    }
  }

  // The box shows the tick at once; the main process keeps it, and the view is read back.
  const [ticked, setTicked] = useState(view.started)
  useEffect(() => setTicked(view.started), [view.started])
  const started = async (value: boolean) => {
    setTicked(value)
    setBusy(true)
    try {
      apply(await move.started(driveId, value))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="move-step-body">
      <ol className="problems">
        <li>
          Eject the new card.{' '}
          <button className="outline" disabled={busy} onClick={() => void eject()}>
            Eject the new card
          </button>
          {ejected && <span className="block muted small" role="status">{ejected}</span>}
        </li>
        <li>Take out the second card, if you have one with games on it.</li>
        <li>
          {chargerText(chosen?.system.warnings ?? [])}
        </li>
        <li>Put the new card in your handheld, and switch it on. Wait up to 10 minutes.</li>
        <li>Shut it down from its own menu.</li>
        <li>Take the new card out, and bring it back here.</li>
      </ol>
      <label className="check">
        <input type="checkbox" checked={ticked} disabled={busy} onChange={(e) => void started(e.target.checked)} />
        <span>It started and reached its menu.</span>
      </label>
      {view.practice && <p className="muted small">In practice, ticking this pretends the first start has happened.</p>}
      <section className="section">
        <h3>If the screen stays black</h3>
        <p className="muted">
          Switch the handheld off. Then either choose another handheld, or put your old card back in and start the handheld with it. Your old card is unchanged.
        </p>
        <p className="card-actions">
          <button className="outline" onClick={() => goTo(5)}>
            Choose another handheld
          </button>
        </p>
      </section>
      <p className="muted small">Want more detail? Open your card, then Tools, then First start checklist. It has steps for each system, and help if something goes wrong.</p>
      <NextStep props={props} step={6} />
    </div>
  )
}

/** Step 7: where the games go, then the copy to that card. */
export function StepGames(props: StepProps) {
  const { driveId, view, apply, progressFor, clearProgress } = props
  const choice = view.gamesCard
  const separate = choice?.choice === 'separate'
  const cardName = separate && choice.card ? choice.card.name : null
  const [ready, setReady] = useState<ReadyState | null | 'checking'>('checking')
  const [plan, setPlan] = useState<BringPlanView | null>(null)
  const [cards, setCards] = useState<GamesCardRow[] | null>(null)
  const [refusal, setRefusal] = useState<string | null>(null)
  const [note, setNote] = useState<{ tone: 'good' | 'bad'; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const copying = progressFor('bring')
  // Re-checked when the choice changes: a new choice, or a card picked, starts the checks again.
  const choiceKey = JSON.stringify(choice)
  const picking = choice?.choice === 'separate' && choice.card === null
  // The games card's name comes from the chosen system's own warnings (two cards: ROMS2 suggested). Never chosen for the person.
  const { chosen } = useSystemOptions(driveId, view.systemId)
  const gamesPlan = cardPlanFor(chosen?.system.warnings ?? [])

  const check = async () => {
    if (!choice || (choice.choice === 'separate' && !choice.card)) return
    if (choice.choice === 'same') {
      setReady('checking')
      const state = await move.ready(driveId)
      setReady(state)
      if (state === 'ready') setPlan(await move.bringPlan(driveId))
    } else {
      // The games card is checked by the main process when the plan is made. The system card isn't needed.
      setReady('ready')
      setPlan(await move.bringPlan(driveId))
    }
  }

  useEffect(() => {
    void check()
    // Checked once when the choice is made; "Check again" repeats it.
  }, [driveId, choiceKey])

  const loadCards = async () => {
    setCards(null)
    const result = await move.gamesCards(driveId)
    setCards(result?.cards ?? [])
  }

  useEffect(() => {
    if (picking) void loadCards()
  }, [picking, driveId])

  const choose = async (next: 'same' | 'separate') => {
    setBusy(true)
    setRefusal(null)
    try {
      const result = await move.gamesChoice(driveId, next)
      if (result && 'status' in result) setNote({ tone: 'bad', text: 'The choice could not be saved. Look again.' })
      else apply(result)
    } finally {
      setBusy(false)
    }
  }

  const useCard = async (cardId: string) => {
    setBusy(true)
    setRefusal(null)
    try {
      const result = await move.gamesChoice(driveId, 'separate', cardId)
      if (result && 'status' in result && result.status === 'refused') setRefusal(result.text)
      else if (result && 'status' in result) setRefusal('The card could not be chosen. Look again.')
      else apply(result)
    } finally {
      setBusy(false)
    }
  }

  const change = async () => {
    setBusy(true)
    setNote(null)
    try {
      const result = await move.gamesChoice(driveId, 'ask')
      if (result && 'status' in result) setNote({ tone: 'bad', text: 'Wait until the copy has stopped, then change it.' })
      else apply(result)
    } finally {
      setBusy(false)
    }
  }

  const start = async () => {
    setBusy(true)
    setNote(null)
    try {
      const result = await move.bringStart(driveId)
      if ('why' in result) {
        setNote({ tone: 'bad', text: 'The copy could not start. Nothing was changed on the new card.' })
      } else if ('status' in result && result.status === 'not-ready') {
        setReady(result.ready)
      } else if ('status' in result && result.status === 'blocked') {
        setNote({ tone: 'bad', text: result.text })
      } else {
        apply(result)
        const bring = result.bring
        if (bring) {
          const text = copyOutcomeText({ status: 'done', copied: bring.copied, skipped: bring.skipped, bytes: bring.bytes, problems: bring.problems })
          setNote({ tone: 'good', text: text.body })
        } else {
          setNote({ tone: 'bad', text: 'Paused. Carry on when you are ready. Files already copied are kept, and nothing is copied twice.' })
        }
      }
    } finally {
      setBusy(false)
      clearProgress('bring')
    }
  }

  const seconds = copying ? secondsLeft(copying.samples, Date.now()) : null

  if (view.bring) return <StepGamesDone view={view} separate={separate} cardName={cardName} driveId={driveId} />

  if (!choice) {
    return (
      <div className="move-step-body">
        <section className="section">
          <h3>{GAMES_QUESTION}</h3>
          <p className="muted">{GAMES_QUESTION_HELP}</p>
          {gamesPlan.cards === 'two' && (
            <p className="muted">
              {gamesPlan.reason} The suggested name for the games card is <strong>{gamesPlan.suggestedName}</strong>.
            </p>
          )}
        </section>
        <div className="move-options">
          <div className="move-option">
            <p>
              <button className="primary" disabled={busy} onClick={() => void choose('same')}>
                {GAMES_CHOICE_SAME}
              </button>
            </p>
            <p className="muted small">{GAMES_CHOICE_SAME_HELP}</p>
          </div>
          <div className="move-option">
            <p>
              <button className="outline" disabled={busy} onClick={() => void choose('separate')}>
                {GAMES_CHOICE_SEPARATE}
              </button>
            </p>
            <p className="muted small">{GAMES_CHOICE_SEPARATE_HELP}</p>
          </div>
        </div>
      </div>
    )
  }

  if (picking) {
    return (
      <div className="move-step-body">
        <section className="section">
          <h3>Choose the games card</h3>
          <p className="muted">{GAMES_PICK_LINE}</p>
        </section>
        {refusal && (
          <p className="callout" role="status">
            {refusal}
          </p>
        )}
        {cards === null && <p className="muted">Looking at the cards…</p>}
        {cards !== null && cards.length === 0 && <p className="muted">{GAMES_PICK_NONE}</p>}
        {cards !== null && cards.length > 0 && (
          <ul className="move-cards">
            {cards.map((card) => (
              <li key={card.id} className={card.verdict.ok ? 'move-card' : 'move-card refused'}>
                <div className="move-option-head">
                  <strong>{card.name}</strong>
                  <span className="muted small">{formatSize(card.size)}</span>
                </div>
                {gamesPlan.cards === 'two' && card.name.toUpperCase() === gamesPlan.suggestedName && (
                  <p className="muted small">Named {gamesPlan.suggestedName}, as the guide suggests.</p>
                )}
                <p className="muted small">{card.partitions.map((p) => `${p.label ?? 'No name'}${p.filesystem ? `, ${p.filesystem}` : ''}`).join('; ') || 'No partition found'}</p>
                {card.verdict.ok ? (
                  <>
                    {card.verdict.notes.map((n, i) => (
                      <p key={i} className="callout small">
                        {n}
                      </p>
                    ))}
                    <p>
                      <button className="outline" disabled={busy} onClick={() => void useCard(card.id)}>
                        Use this card
                      </button>
                    </p>
                  </>
                ) : (
                  <p className="small">{card.verdict.text}</p>
                )}
              </li>
            ))}
          </ul>
        )}
        <p className="card-actions">
          <button className="outline" disabled={busy} onClick={() => void loadCards()}>
            Look again
          </button>
          <button className="link" disabled={busy} onClick={() => void change()}>
            Choose again
          </button>
        </p>
      </div>
    )
  }

  if (ready === 'checking') return <p>{separate ? 'Checking the games card…' : 'Checking the new card…'}</p>

  if (!separate && ready !== 'ready') {
    return (
      <div className="move-step-body">
        <p className={ready === 'is-old-card' || ready === 'not-a-new-system' ? 'callout' : ''}>{readyText(ready ?? 'unknown')}</p>
        <p>
          <button className="outline" onClick={() => void check()}>
            Check again
          </button>
        </p>
      </div>
    )
  }

  const canChange = !copying && view.bring === null
  const copyBlocked = plan?.status !== 'ok' || plan.refusal !== null
  return (
    <div className="move-step-body">
      {separate ? (
        <p>The games card is checked and ready to take games.</p>
      ) : (
        <p>The new card is ready for games.</p>
      )}
      {plan?.status === 'ok' && (
        <>
          <ul className="rows">
            <li>
              <span className="row-name">Copying from</span>
              <span className="figure">{plan.from === 'folder' ? 'the folder on this computer' : 'the old card'}</span>
            </li>
            <li>
              <span className="row-name">Copying to</span>
              <span className="figure">{separate ? cardName ?? 'the games card' : 'the new system card'}</span>
            </li>
            <li>
              <span className="row-name">Files to add</span>
              <span className="figure">{fileCount(plan.files ?? 0)}</span>
            </li>
            <li>
              <span className="row-name">Size</span>
              <span className="figure">{formatSize(plan.bytes ?? 0)}</span>
            </li>
            <li>
              <span className="row-name">Already on the card</span>
              <span className="figure">{fileCount(plan.existing ?? 0)}, left alone</span>
            </li>
          </ul>
          {canChange && (
            <p className="muted small">
              Want the games on another card? <button className="link" disabled={busy} onClick={() => void change()}>Change</button>
            </p>
          )}
          {plan.refusal && <p className="callout">{plan.refusal}</p>}
          {plan.problems && plan.problems.length > 0 && (
            <ul className="problems">
              {plan.problems.map((p, i) => (
                <li key={i} className="muted">
                  {p}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {plan?.status === 'no-source' && <p className="callout">Plug in the old card, or copy its games to this computer in step 1, then check again.</p>}
      {plan?.status === 'no-card' && plan.target === 'games' && (
        <p className="callout">Plug in {cardName ? `the games card, ${cardName}` : 'the games card'}, then check again.</p>
      )}
      {plan?.status === 'ambiguous' && (
        <p className="callout">More than one card looks like the games card. Take one out, then check again.</p>
      )}
      {plan?.status === 'refused' && <p className="callout">{plan.text}</p>}
      {plan?.status === 'not-chosen' && <p className="callout">Choose where the games go.</p>}
      <p className="card-actions">
        {copying ? (
          <button className="outline" onClick={() => void move.pause()}>
            Pause
          </button>
        ) : (
          <>
            <button className="primary" disabled={busy || copyBlocked} onClick={() => void start()}>
              {view.bring === null ? (separate ? 'Copy games and saves to the games card' : 'Copy games and saves to the new card') : 'Carry on'}
            </button>
            <button className="outline" disabled={busy} onClick={() => void check()}>
              Check again
            </button>
          </>
        )}
      </p>
      <JobProgress progress={copying} label={separate ? 'Copying to the games card' : 'Copying to the new card'} />
      {copying && <p className="muted small">{timeLeftText(seconds)}</p>}
      {note && (
        <p className={note.tone === 'bad' ? 'callout' : 'muted'} role="status">
          {note.text}
        </p>
      )}
    </div>
  )
}

/** Step 7 once the copy is done. A second card gets the handheld steps, which are the only ones this app can't check. */
function StepGamesDone({ view, separate, cardName, driveId }: { view: MoveView; separate: boolean; cardName: string | null; driveId: string }) {
  const bring = view.bring!
  return (
    <div className="move-step-body">
      <p role="status">
        <strong>{separate ? `Games and saves are on the games card${cardName ? `, ${cardName}` : ''}.` : 'Games and saves are on the new card.'}</strong>{' '}
        {fileCount(bring.copied)} copied, {bring.skipped ? `${bring.skipped} already there` : 'none already there'}.
      </p>
      <SavePlaceLine driveId={driveId} />
      {bring.problems.length > 0 && (
        <details>
          <summary>
            {bring.problems.length} problem{bring.problems.length === 1 ? '' : 's'}
          </summary>
          <ul className="problems">
            {bring.problems.map((p, i) => (
              <li key={i}>{p}</li>
            ))}
          </ul>
        </details>
      )}
      {separate && (
        <section className="section">
          <h3>Next, on the handheld</h3>
          <ol className="problems">
            {TWO_CARDS_NEXT.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ol>
          <p className="muted small">{MENU_NAMES_NOTE}</p>
        </section>
      )}
      <p className="callout">Keep your old card somewhere safe until you're happy.</p>
    </div>
  )
}
