import { useEffect, useState } from 'react'
import type { PlaceStatus } from '../../../core/types'
import { SET_UP_STEPS, setUpStart } from '../../../core/set-up'
import { roomCheck, roomWords, type RoomCheck } from '../../../core/backup-room'
import { cardRoles } from '../../../core/card-roles'
import { HelpWord } from '../help/HelpWord'
import { NewCardsPage } from '../new-cards/NewCardsPage'
import { NEW_CARDS_WRITES_ENABLED } from '../../../core/new-cards'

export interface SetUpCard {
  id: string
  name: string
  size: number | null
  hasSystem: boolean | null
  empty: boolean | null
}

/**
 * The start on the Cards page. It shows the backup place first (the one chosen before, else the usual one) with its
 * room for each card, then the steps in order, then the cards. The person picks the handheld's card; nothing is picked
 * for them. A card without room can't be picked. The picked card opens the existing move flow.
 */
export function SetUp({ cards, onPick, onFocus }: { cards: SetUpCard[]; onPick: (driveId: string) => void; onFocus?: (on: boolean) => void }) {
  const [place, setPlace] = useState<PlaceStatus | null>(null)
  const [placeFailed, setPlaceFailed] = useState(false)
  const [asked, setAsked] = useState(false)
  // 'new' is the guided page for new cards (the first thing "Set up my handheld" leads to). 'move' is the older choice of a card for another system.
  // While NEW_CARDS_WRITES_ENABLED is off, the new flow is shown only as a practice run, and the old flow stays as it was.
  const [mode, setMode] = useState<'new' | 'move' | 'practice'>(NEW_CARDS_WRITES_ENABLED ? 'new' : 'move')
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

  const showingNew = mode === 'practice' || (asked && mode === 'new')
  useEffect(() => {
    onFocus?.(showingNew)
    // Also when this page goes away, such as for a card the person clicked.
    return () => onFocus?.(false)
  }, [showingNew, onFocus])

  if (mode === 'practice') {
    return <NewCardsPage cards={[]} practice onLeave={() => setMode('move')} />
  }

  if (asked && mode === 'new') {
    return <NewCardsPage cards={cards.map((c) => ({ id: c.id, name: c.name, size: c.size }))} onLeave={() => setMode('move')} />
  }

  return (
    <section className="set-up" aria-labelledby="set-up-title">
      <h2 id="set-up-title"><HelpWord id="setup-my-handheld">Set up my handheld</HelpWord></h2>
      {!NEW_CARDS_WRITES_ENABLED && (
        <p>
          <button className="outline" onClick={() => setMode('practice')}>
            Try it with practice cards
          </button>
        </p>
      )}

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
          <button className="primary" onClick={() => setAsked(true)}>
            Set up my handheld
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
    </section>
  )
}
