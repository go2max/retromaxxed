import { useCallback, useEffect, useState } from 'react'
import type { FlashPlan } from '../../../core/flash'
import type { FlashOutcome } from '../../../core/move-types'
import { UNREADABLE_NOTE } from '../card-notes'
import { formatSize } from '../format'
import { onlyUsableCardId } from './auto-pick'
import { blockedText, flashOutcomeText, partitionFilesText, partitionLine, secondsLeft, stageText, timeLeftText } from './text'
import { move, useSystemOptions, type MoveCard, type MoveView, type WriteResult } from './useMove'
import { JobProgress, NextStep, type StepProps } from './MoveFlow'
import { MacSettingsButton } from './MacSettingsButton'

const TYPED = 'ERASE'

/**
 * Step 4: write the new card. Two ways, side by side: this app, or Rufus. A system whose project only supports
 * Rufus shows only the Rufus way. Every check that matters is made again in the main process.
 */
export function StepWrite(props: StepProps) {
  const { driveId, view, apply } = props
  const { chosen } = useSystemOptions(driveId, view.systemId)
  const rufusOnly = chosen?.system.writeWith === 'rufus'

  if (!view.image) return <p>Check the downloaded file in step 3 first.</p>

  return (
    <div className="move-step-body">
      <p className="callout">
        Put in the <strong>new</strong> card, the one that will run the new system. If you have one card reader, take your old card out first. The app knows your old card by its size and layout, and won't write to it.
      </p>
      {view.written ? (
        <p role="status">
          <strong>The new card is ready:</strong> {view.written.cardName}. {view.written.by === 'rufus' ? 'It was written with Rufus.' : 'It was written by this app.'}
        </p>
      ) : null}
      {rufusOnly && (
        <p className="muted">
          The project for {chosen?.system.name} only supports writing its cards with Rufus, so this app doesn't write the card itself. The app can't check that write, so it checks only that the card has a start-up part.
        </p>
      )}
      {/* One column: the card list comes first, and the Rufus steps are folded below it (open when Rufus is the only way). */}
      {!rufusOnly && <AppWay props={props} onView={apply} />}
      <details className="move-fold" open={rufusOnly}>
        <summary>Use Rufus instead (Windows)</summary>
        <RufusWay props={props} onView={apply} />
      </details>
      <p className="callout">{UNREADABLE_NOTE}</p>
      <NextStep props={props} step={4} />
    </div>
  )
}

/** The handheld's chip, read from its own card. Plain words; the evidence is shown under it. */
function HandheldChipNote({ handheld }: { handheld: MoveView['handheld'] }) {
  if (handheld.readOn) {
    return (
      <div>
        <p className="muted small">Read from your old card on {handheld.readOn}. Your old card isn't in this computer now.</p>
        <HandheldChipText handheld={handheld} />
      </div>
    )
  }
  return <HandheldChipText handheld={handheld} />
}

function HandheldChipText({ handheld }: { handheld: MoveView['handheld'] }) {
  if (handheld.chip === 'other') {
    return (
      <div className="callout problem" role="alert">
        <p>
          <strong>The handheld's card is for {handheld.found ?? 'a different chip'}, not RK3326 or PX30.</strong>
        </p>
        <p>A new system won't run on this handheld, so this app won't write a card for it.</p>
        <Evidence lines={handheld.evidence} />
      </div>
    )
  }
  if (handheld.chip === 'unknown') {
    return (
      <div className="callout problem" role="alert">
        <p>
          <strong>We couldn't tell which chip your handheld has.</strong>
        </p>
        <p>A new system may not start on it. Check the model of your handheld before you write.</p>
        <Evidence lines={handheld.evidence} />
      </div>
    )
  }
  return (
    <div>
      <p>
        <strong>The handheld's card is for RK3326 or PX30.</strong>
      </p>
      <Evidence lines={handheld.evidence} />
    </div>
  )
}

function Evidence({ lines }: { lines: string[] }) {
  if (lines.length === 0) return null
  return (
    <ul className="muted small">
      {lines.map((line, i) => (
        <li key={i}>{line}</li>
      ))}
    </ul>
  )
}

function AppWay({ props, onView }: { props: StepProps; onView: StepProps['apply'] }) {
  const { driveId, view } = props
  const [writing, setWriting] = useState(props.progressFor('write') !== null)
  const [cards, setCards] = useState<MoveCard[] | null>(null)
  const [picked, setPicked] = useState<string | null>(null)
  // True when the app chose the card itself (it was the only one that can take the image). Shown with the reason.
  const [autoPicked, setAutoPicked] = useState(false)
  const [plan, setPlan] = useState<FlashPlan | { status: 'failed'; why: string } | null>(null)
  const [typed, setTyped] = useState('')
  const [outcome, setOutcome] = useState<FlashOutcome | null>(null)
  const [blocked, setBlocked] = useState<string | null>(null)
  const [onBattery, setOnBattery] = useState(false)
  const [busy, setBusy] = useState(false)
  const [acceptUnknown, setAcceptUnknown] = useState(false)
  const [skipCheck, setSkipCheck] = useState(false)
  const progress = props.progressFor('write')
  const handheld = view.handheld
  const otherChip = handheld.chip === 'other'
  const unknownChip = handheld.chip === 'unknown'
  // Writing needs the box ticked when the chip is not known. A different chip blocks writing altogether.
  const chipAllows = !otherChip && (!unknownChip || acceptUnknown)

  const loadCards = useCallback(() => {
    void move.cards(driveId).then((r) => setCards(r?.cards ?? []))
  }, [driveId])

  // The card list follows the reader: a card plugged in now shows up without a button press.
  useEffect(() => {
    loadCards()
    if (writing) return
    const timer = setInterval(loadCards, 3000)
    return () => clearInterval(timer)
  }, [loadCards, writing])

  useEffect(() => {
    setWriting(progress !== null)
  }, [progress])

  // One usable card and nothing chosen yet: choose it, and say why. Nothing is written by choosing it.
  useEffect(() => {
    if (picked !== null || writing || cards === null) return
    const only = onlyUsableCardId(cards)
    if (only !== null) {
      setPicked(only)
      setAutoPicked(true)
    }
  }, [cards, picked, writing])

  const card = cards?.find((c) => c.id === picked) ?? null
  const practiced = view.practiceOk !== null && card !== null && view.practiceOk.cardId === card.id && view.practiceOk.imageSha256 === view.image?.sha256
  const cardSizeOk = card !== null && view.practiceOk?.cardSize === card.size
  // Once this image is written, the erase form goes: a second press would erase the card again for nothing.
  const writtenThisImage = view.written !== null && view.image !== null && view.written.imageSha256 === view.image.sha256

  // The box shows the choice at once; the main process keeps the setting, and the view is read back after it.
  const [allowed, setAllowed] = useState(view.allowCardWriting)
  useEffect(() => setAllowed(view.allowCardWriting), [view.allowCardWriting])
  const toggleSetting = async (on: boolean) => {
    setAllowed(on)
    await move.allowWriting(on)
    onView(await move.view(driveId))
  }

  const runPractice = async () => {
    if (!card) return
    setBusy(true)
    setPlan(null)
    setOutcome(null)
    setBlocked(null)
    try {
      setPlan(await move.practiceRun(driveId, card.id))
      onView(await move.view(driveId))
    } finally {
      setBusy(false)
    }
  }

  // "Write anyway" is only offered for the battery question. The typed word stays until the write really starts.
  const write = async (anyway = false) => {
    if (!card) return
    setBusy(true)
    setBlocked(null)
    setOutcome(null)
    let waiting = false
    try {
      const result: WriteResult = await move.write(driveId, card.id, typed, anyway, acceptUnknown, skipCheck)
      if (result.status === 'blocked' && result.why === 'battery') {
        waiting = true
        setOnBattery(true)
      } else if (result.status === 'blocked') {
        setBlocked(blockedText(result.why))
      } else {
        setOnBattery(false)
        setOutcome(result.outcome)
        onView(await move.view(driveId))
      }
    } catch {
      setBlocked('The write could not start. Nothing was changed.')
    } finally {
      setBusy(false)
      if (!waiting) setTyped('')
      props.clearProgress('write')
    }
  }

  const seconds = progress ? secondsLeft(progress.samples, Date.now()) : null
  const outcomeLine = outcome ? flashOutcomeText(outcome) : null

  return (
    <section className="section move-way" aria-labelledby="way-app">
      <h3 id="way-app">Write it with this app</h3>
      <HandheldChipNote handheld={handheld} />
      <label className="check">
        <input type="checkbox" checked={allowed} disabled={writing} onChange={(e) => void toggleSetting(e.target.checked)} />
        <span>Card writing is new and hasn't been tried on many computers. I'm using a card I can afford to lose.</span>
      </label>
      <p className="muted small">Card writing stays off until you tick this. It is kept on this computer.</p>

      <p>Choose the new card.</p>
      {cards === null && <p>Looking for cards…</p>}
      {cards?.length === 0 && <p className="muted">No cards in the reader. Put in the new card.</p>}
      <ul className="move-cards" role="radiogroup" aria-label="Cards">
        {cards?.map((c) => {
          const usable = c.verdict?.ok === true && !c.isOld
          return (
            <li key={c.id} className={usable ? 'move-card' : 'move-card refused'}>
              <label className="check">
                <input
                  type="radio"
                  name="new-card"
                  value={c.id}
                  checked={picked === c.id}
                  disabled={!usable || writing}
                  onChange={() => {
                    setPicked(c.id)
                    setAutoPicked(false)
                    setPlan(null)
                    setOutcome(null)
                  }}
                />
                <span>
                  <span className="row-name">{c.name}</span> <span className="muted">{formatSize(c.size)}</span>
                  <span className="block muted small">{partitionLine(c.partitions)}</span>
                  {c.partitions.map((p, i) => (
                    <span key={i} className="block muted small">
                      {partitionFilesText(p.label, p.files)}
                    </span>
                  ))}
                  {c.verdict?.ok === false || c.isOld ? (
                    <span className="block warn-text">{c.verdict && !c.verdict.ok ? c.verdict.reason : 'This is your old card.'}</span>
                  ) : c.verdict?.ok ? (
                    <span className="block accent small">Can take the image</span>
                  ) : null}
                </span>
              </label>
            </li>
          )
        })}
      </ul>
      {autoPicked && picked !== null && <p className="muted small" role="status">Chosen for you: it is empty, and the only card here that can take the image. Pick another card to change it.</p>}

      {card && !writing && !writtenThisImage && (
        <section className="section">
          <h3>Practice run</h3>
          <p className="muted">The practice run checks every step against this card. It changes nothing.</p>
          <p>
            <button className="outline" disabled={busy} onClick={() => void runPractice()}>
              Try a practice run
            </button>
          </p>
          {plan?.status === 'ready' && (
            <>
              {plan.problems.map((p, i) => (
                <p key={i} className="callout">
                  {p}
                </p>
              ))}
              <p>A real write would take these steps on this card.</p>
              <details className="move-fold">
                <summary>Details</summary>
                <ol className="problems">
                  {plan.steps.map((s, i) => (
                    <li key={i}>{s}</li>
                  ))}
                </ol>
              </details>
              <p className="muted">Nothing was changed.</p>
            </>
          )}
          {plan && plan.status === 'refused' && <p className="callout">{refusalLine(plan.reason)}</p>}
          {plan && plan.status === 'failed' && <p className="callout">The practice run didn't pass. Nothing was changed. Look at the card list and try again.</p>}
          {practiced && !plan && <p className="muted">A practice run passed for this card and image.</p>}
        </section>
      )}

      {card && practiced && cardSizeOk && !writing && !writtenThisImage && (
        <section className="section danger-zone" aria-labelledby="erase-title">
          <h3 id="erase-title" className="danger">
            Erase {card.name}?
          </h3>
          <p className="danger">
            This erases everything on {card.name} ({formatSize(card.size)}) and puts {view.image?.name} on it. Nothing on it can be kept.
          </p>
          <label className="block">
            <span>Type {TYPED} to confirm</span>
            <input className="search" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} />
          </label>
          {unknownChip && (
            <label className="check">
              <input type="checkbox" checked={acceptUnknown} disabled={busy} onChange={(e) => setAcceptUnknown(e.target.checked)} />
              <span>I know the chip of my handheld isn't known. I still want to write this card.</span>
            </label>
          )}
          <label className="check">
            <input type="checkbox" checked={skipCheck} disabled={busy} onChange={(e) => setSkipCheck(e.target.checked)} />
            <span>Skip the check after writing</span>
          </label>
          {skipCheck && (
            <p className="callout problem" role="alert">
              Without the check, this app doesn't read the card back. A bad or fake card can look written and still fail to start. The history will say "Not checked".
            </p>
          )}
          {otherChip && <p className="callout problem" role="alert">This app won't write this card, because the handheld's own card is for a different chip.</p>}
          <p>
            <button className="outline danger" disabled={busy || typed !== TYPED || !allowed || !chipAllows} onClick={() => void write()}>
              Write {card.name}
            </button>
          </p>
          {!allowed && <p className="muted small">Tick the box above to turn card writing on first.</p>}
        </section>
      )}

      {writing && progress && (
        <section className="section" aria-live="polite">
          <JobProgress progress={progress} label={stageText(progress.stage ?? '')} />
          <p className="muted small">{timeLeftText(seconds)}. Keep this window open until writing finishes.</p>
          <p>
            <button className="outline danger" onClick={() => void move.cancelWrite()}>
              Cancel writing
            </button>
          </p>
          <p className="muted small">Cancelling leaves the card needing to be written again. It can't start the system until it is.</p>
        </section>
      )}

      {blocked && <p className="callout" role="status">{blocked}</p>}
      {onBattery && (
        <div className="callout" role="alert">
          <p>This computer is on battery. Plug it in before a card is written. If the battery runs out part way, the card is left half written.</p>
          <p className="card-actions">
            <button className="outline" disabled={busy} onClick={() => void write(true)}>
              Write anyway
            </button>
            <button className="link" onClick={() => setOnBattery(false)}>
              Plug in first
            </button>
          </p>
        </div>
      )}
      {outcomeLine && (
        <section className="section" role="status">
          <p className={outcomeLine.tone === 'bad' ? 'callout' : ''}>
            <strong>{outcomeLine.title}</strong> {outcomeLine.body} {outcomeLine.next}
          </p>
          {outcome?.status === 'failed' && outcome.reason === 'not-permitted' && <MacSettingsButton />}
        </section>
      )}
    </section>
  )
}

function refusalLine(reason: string): string {
  switch (reason) {
    case 'is-source-card':
      return 'That is your old card. It stays exactly as it is.'
    case 'too-small':
      return 'That card is too small for this system.'
    case 'image-on-card':
      return 'The system image file is on that card. Choose a different card.'
    default:
      return "This app won't write to that card."
  }
}

function RufusWay({ props, onView }: { props: StepProps; onView: StepProps['apply'] }) {
  const { driveId, view } = props
  const [cards, setCards] = useState<MoveCard[] | null>(null)
  const [note, setNote] = useState<string | null>(null)

  useEffect(() => {
    const load = () => void move.cards(driveId).then((r) => setCards(r?.cards ?? []))
    load()
    const timer = setInterval(load, 3000)
    return () => clearInterval(timer)
  }, [driveId])

  const pick = async (cardId: string) => {
    const result = await move.rufusCard(driveId, cardId)
    if ('why' in result) {
      setNote(result.why === 'no-start-part' ? "This card has no start-up part yet. Finish writing it with Rufus, then try again." : 'That card is not on the list. Choose a card from the list.')
      return
    }
    setNote(null)
    onView(result)
  }

  return (
    <section className="section move-way" aria-labelledby="way-rufus">
      <h3 id="way-rufus">I'll use Rufus</h3>
      <p className="muted">Rufus is a free program for Windows. It writes the file to the card and can check it.</p>
      <ol className="problems">
        <li>
          Get Rufus from <button className="link" onClick={() => void move.openRufus()}>rufus.ie</button>.
        </li>
        <li>Open Rufus. Choose your new card, and choose the file you downloaded.</li>
        <li>Leave the other settings as Rufus sets them. Rufus erases the card, which is expected here.</li>
        <li>Start it, and wait until Rufus says it has finished.</li>
        <li>Come back here and choose the card below.</li>
      </ol>
      <p>Choose the card you wrote:</p>
      <ul className="move-cards">
        {cards?.filter((c) => !c.isOld).map((c) => (
          <li key={c.id} className="move-card">
            <span className="row-name">{c.name}</span> <span className="muted">{formatSize(c.size)}</span>
            <span className="block muted small">{partitionLine(c.partitions)}</span>
            <p>
              <button className="outline" disabled={!view.image} onClick={() => void pick(c.id)}>
                I've written it with Rufus
              </button>
            </p>
          </li>
        ))}
      </ul>
      {note && <p className="callout" role="status">{note}</p>}
    </section>
  )
}
