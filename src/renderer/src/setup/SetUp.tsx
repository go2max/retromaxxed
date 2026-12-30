import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { PlaceStatus } from '../../../core/types'
import { SET_UP_STEPS, setUpStart } from '../../../core/set-up'
import { roomCheck, roomWords, type RoomCheck } from '../../../core/backup-room'
import { cardRoles } from '../../../core/card-roles'
import { HelpWord } from '../help/HelpWord'
import { NewCardsPage } from '../new-cards/NewCardsPage'

export interface SetUpCard {
  id: string
  name: string
  size: number | null
  hasSystem: boolean | null
  empty: boolean | null
}

/**
 * The start on the Cards page, as a calm first choice. Each entry is one sentence and one button, and none needs a card
 * in the reader, except the older way's card pick (which says so). "Set up my new cards" opens the guided steps; the
 * steps saved half way are offered first. "Put another system on a card" opens the older way: its explanations, its
 * steps and its backup place, all behind that one entry.
 */
export function SetUp({
  cards,
  onPick,
  onFocus,
  presetCardId,
  extra
}: {
  cards: SetUpCard[]
  onPick: (driveId: string) => void
  onFocus?: (on: boolean) => void
  /** A card the person chose on its own page: the guided steps open with it in the first step. */
  presetCardId?: string
  /** Shown between the new-cards entry and the older way (the games card entry). */
  extra?: ReactNode
}) {
  // 'new' is the guided page for real cards; 'practice' the same steps on made-up cards. null: the choices.
  const [mode, setMode] = useState<'new' | 'practice' | null>(presetCardId ? 'new' : null)
  const [olderOpen, setOlderOpen] = useState(false)
  // Null until the steps' state is read. Read only: nothing is changed by looking.
  const [halfway, setHalfway] = useState<boolean | null>(null)
  const [askStart, setAskStart] = useState(false)
  // Keyboard: the question opens on "Keep going"; when it closes, focus goes back to "Start over".
  const startOpener = useRef<HTMLButtonElement>(null)
  const startKeep = useRef<HTMLButtonElement>(null)
  const startWasOpen = useRef(false)
  useEffect(() => {
    if (askStart) startKeep.current?.focus()
    else if (startWasOpen.current) startOpener.current?.focus()
    startWasOpen.current = askStart
  }, [askStart])
  const [note, setNote] = useState<string | null>(null)

  const loadStatus = () => {
    window.studio.newCards
      .status()
      .then((s) => setHalfway(s.halfway))
      .catch(() => setHalfway(null))
  }
  useEffect(() => {
    if (mode === null) loadStatus()
  }, [mode])

  const showingNew = mode !== null
  useEffect(() => {
    onFocus?.(showingNew)
    // Also when this page goes away, such as for a card the person clicked.
    return () => onFocus?.(false)
  }, [showingNew, onFocus])

  const startOver = async () => {
    setNote(null)
    try {
      const view = await window.studio.newCards.event({ type: 'start-over' })
      if (view.notice) setNote(view.notice)
      setAskStart(false)
      loadStatus()
    } catch {
      setNote("Couldn't start over. The steps stay as they were, and nothing was changed.")
    }
  }

  if (mode === 'practice') {
    return <NewCardsPage cards={[]} practice onLeave={() => setMode(null)} />
  }
  if (mode === 'new') {
    return (
      <NewCardsPage
        cards={cards.map((c) => ({ id: c.id, name: c.name, size: c.size }))}
        presetCardId={presetCardId}
        onLeave={() => setMode(null)}
      />
    )
  }

  return (
    <>
      <section className="set-up" aria-labelledby="new-cards-entry">
        <h2 id="new-cards-entry">New cards for my handheld</h2>
        {halfway === true ? (
          <>
            <p>You started making new cards before. Your steps are saved.</p>
            <p>
              <button className="primary" onClick={() => setMode('new')}>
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
          </>
        ) : (
          <>
            <p>Make a system card and a games card from your old card, one step at a time.</p>
            <p>
              <button className="primary" onClick={() => setMode('new')}>
                Set up my new cards
              </button>{' '}
              <button className="link" onClick={() => setMode('practice')}>
                Try it with practice cards first
              </button>
            </p>
          </>
        )}
        {note && <p className="callout problem" role="alert">{note}</p>}
      </section>

      {extra}

      <section className="set-up" aria-labelledby="older-way">
        <h2 id="older-way">Put another system on a card</h2>
        <p className="muted">Use a different system instead of the one on your handheld now. It has its own steps and its own backup place.</p>
        {!olderOpen ? (
          <p>
            <button className="outline" onClick={() => setOlderOpen(true)}>
              Put another system on a card
            </button>
          </p>
        ) : (
          <>
            <OlderWay cards={cards} onPick={onPick} />
            <p>
              <button className="link" onClick={() => setOlderOpen(false)}>
                Hide this way
              </button>
            </p>
          </>
        )}
      </section>
    </>
  )
}

/**
 * The older way, behind its entry: the backup place with its room for each card, the steps in order, and the card pick
 * that opens the existing move flow. Mounted only when it is open, so its checks run only then.
 */
function OlderWay({ cards, onPick }: { cards: SetUpCard[]; onPick: (driveId: string) => void }) {
  const [place, setPlace] = useState<PlaceStatus | null>(null)
  const [placeFailed, setPlaceFailed] = useState(false)
  const [asked, setAsked] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  // What each card's files backup needs, from the plan. Undefined until it is worked out; null when it can't be told.
  const [needed, setNeeded] = useState<Record<string, number | null | undefined>>({})
  const [tick, setTick] = useState(0)
  const cardKey = cards.map((c) => c.id).join('\n')
  useEffect(() => {
    let alive = true
    setNeeded({})
    for (const card of cards) {
      const asked = window.studio.backupRoom(card.id)
      asked
        .then((r) => alive && setNeeded((prev) => ({ ...prev, [card.id]: r ? r.neededBytes : null })))
        .catch(() => alive && setNeeded((prev) => ({ ...prev, [card.id]: null })))
    }
    return () => {
      alive = false
    }
    // A card plugged in or out, or "Check again", starts the checks again.
  }, [cardKey, tick])

  const loadPlace = () => {
    setPlaceFailed(false)
    const status = window.studio.backupPlaceStatus()
    status.then(setPlace).catch(() => setPlaceFailed(true))
  }
  useEffect(loadPlace, [])

  const start = setUpStart(cards.map((c) => c.id))
  const roomFor = (card: SetUpCard): RoomCheck => {
    if (!place || place.kind !== 'ok') return { status: 'unknown' }
    const bytes = needed[card.id]
    if (bytes === undefined) return { status: 'unknown' }
    return roomCheck(bytes, place.freeBytes)
  }
  const placeReady = place?.kind === 'ok'
  const roles = cardRoles(cards.map((c) => ({ id: c.id, name: c.name, size: c.size, hasSystem: c.hasSystem, empty: c.empty })))

  const changePlace = async () => {
    setNote(null)
    try {
      await window.studio.backupPlaceChoose()
      loadPlace()
    } catch {
      setNote("Couldn't change the place. It stays as it was.")
    }
  }

  return (
    <>
      <h3>1. Back up your card first</h3>
      {placeFailed && <p className="callout problem" role="alert">The backup place couldn't be read. Nothing is changed.</p>}
      {!place && !placeFailed && <p className="muted">Looking at the backup place…</p>}
      {place && (
        <div className="set-up-place">
          {place.kind === 'ok' ? (
            <p>
              The backup goes to <strong>{place.name}</strong>. {place.isDefault ? 'This is the usual place.' : 'This is the place you chose.'}{' '}
              {place.freeBytes !== null ? `${roomWords(place.freeBytes)} free.` : 'Free space is not known.'}
            </p>
          ) : (
            <p className="callout problem" role="alert">
              The backup place isn't ready{place.name ? ` (${place.name})` : ''}. Choose another place, or check it again.
            </p>
          )}
          <p className="card-actions">
            <button className="outline" onClick={() => void changePlace()}>
              Choose another place
            </button>
            <button
              className="link"
              onClick={() => {
                loadPlace()
                setTick((t) => t + 1)
              }}
            >
              Check again
            </button>
          </p>
          {note && <p className="callout problem" role="alert">{note}</p>}
        </div>
      )}

      <h3>2. The steps, in order</h3>
      <ol className="set-up-steps">
        {SET_UP_STEPS.map((step) => (
          <li key={step.id}>{step.title}</li>
        ))}
      </ol>

      <h3>3. Your handheld's card</h3>
      {start.kind === 'no-cards' ? (
        <p className="muted">Plug in the handheld's card to start.</p>
      ) : !asked ? (
        <p>
          <button className="outline" onClick={() => setAsked(true)}>
            Choose the handheld's card
          </button>
        </p>
      ) : (
        <>
          <p>Which card is your handheld's card? Pick one. Nothing is changed until you say yes in each step.</p>
          {roles.status === 'ask' && roles.help && <p className="muted">{roles.help}</p>}
          {roles.status === 'roles' && <p className="muted">The other card is the new one. It is only erased in step 4, after you say yes there.</p>}
          <ul className="rows">
            {cards.map((card) => {
              const room = roomFor(card)
              const blocked = !placeReady || room.status !== 'ok'
              return (
                <li key={card.id}>
                  <span className="row-name">{card.name}</span>
                  <span className="value muted">
                    {card.hasSystem === true ? 'Has a system' : card.hasSystem === false ? <>No <HelpWord id="system">system</HelpWord> found</> : 'System not read'}
                    {card.size !== null ? `, ${roomWords(card.size)}` : ''}
                  </span>
                  <span className="value muted">
                    {room.status === 'ok' && 'Room for its backup'}
                    {room.status === 'unknown' && needed[card.id] === undefined && 'Working out the room for its backup…'}
                    {room.status === 'short' && `Needs ${roomWords(room.missingBytes)} more room for its backup`}
                    {room.status === 'unknown' && needed[card.id] !== undefined && "Can't tell if there is room. Check the place again."}
                  </span>
                  <button className="outline" disabled={blocked} onClick={() => onPick(card.id)}>
                    This is the handheld's card
                  </button>
                </li>
              )
            })}
          </ul>
        </>
      )}
    </>
  )
}
