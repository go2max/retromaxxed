import { CardFileListNotice, useFileListStatus } from '../CardFileListNotice'
import { FORMAT_DAMAGED_TEXT } from '../../../core/write-gate'
import { useEffect, useRef, useState } from 'react'
import { FilledIn } from '../help-level/FilledIn'
import { gamesCardNameFor, nameAfterSuggestion, USUAL_SECOND_CARD_REASON, type GamesCardName } from '../../../core/games-card-plan'

/** One card in the reader, as the formatter's view gives it. No paths. */
interface CardRow {
  id: string
  name: string
  size: number | null
  isSystem: boolean
  verdict: { ok: boolean; text: string } | null
  filesOnCard: number | null
  /** The file count in plain words, with no full stop at the end. Shown only for a card that can be used. */
  filesText: string
  /** The server's decision: the name must be typed (the card may hold files, or can't be read). */
  needsName: boolean
  partitions: { label: string | null; filesystem: string | null; size: number | null; mounted: boolean }[]
}

interface ViewResult {
  enabled: boolean
  systemFound: boolean
  cards: CardRow[]
}

type Outcome =
  | { status: 'refused'; reason: string; text: string }
  | { status: 'declined' }
  | { status: 'failed'; cardTouched: boolean; text: string }
  | { status: 'not-ready'; text: string }
  | { status: 'ready'; label: string; folders: string[]; left: string[] }
  | { status: 'failed'; why: string }

const DEFAULT_LABEL = 'ROMS2'

function gigabytes(bytes: number | null): string {
  if (bytes === null) return 'size unknown'
  return `${Math.round(bytes / 1e9)} GB`
}

/** For opening the page without the handheld's card. Never the id of a drive, so no card is taken for the system card. */
export const NO_SYSTEM_CARD = 'no-system-card'

/** Makes a card the games card. Warns first, then checks, then runs. Shows ready only when the check passed. */
export function FormatCardScreen({
  systemDriveId,
  cardsKey,
  onExit,
  onFill
}: {
  /** The handheld's card when it is known, else NO_SYSTEM_CARD. Most people have one reader, so it is often not there. */
  systemDriveId: string
  /** Changes when a card is plugged in or taken out: the list is then read again, so cards can be swapped here. */
  cardsKey: string
  onExit: () => void
  /** Opens the card that was just made, on the page that fills it. */
  onFill: (driveId: string) => void
}) {
  const [view, setView] = useState<ViewResult | null>(null)
  const [loadProblem, setLoadProblem] = useState<string | null>(null)
  const [chosen, setChosen] = useState<string | null>(null)
  const [label, setLabel] = useState(DEFAULT_LABEL)
  // The name the chosen system suggests (ROMS2 when it says so, or when no system is chosen). Null until it is worked out.
  const [suggestion, setSuggestion] = useState<GamesCardName | null>(null)
  // Once the person has typed in the name, a suggestion never replaces it.
  const typedRef = useRef(false)
  useEffect(() => {
    let alive = true
    const chosenSystem = async (): Promise<string | null> => {
      const view = await window.studio.move.view(systemDriveId).catch(() => null)
      return view?.systemId ?? null
    }
    chosenSystem()
      .then(async (systemId) => {
        // The chosen system's own warnings give its name and reason. No chosen system: the usual name.
        const systems = systemId === null ? null : ((await window.studio.move.systems(systemDriveId).catch(() => null)) as { systems: { system: { id: string; warnings: string[] } }[] } | null)
        const chosen = systems?.systems.find((o) => o.system.id === systemId)
        const next = gamesCardNameFor(chosen ? chosen.system.warnings : null)
        if (!alive) return
        setSuggestion(next)
        setLabel((current) => nameAfterSuggestion(current, next.name, typedRef.current))
      })
      .catch(() => {
        if (alive) setSuggestion(gamesCardNameFor(null))
      })
    return () => {
      alive = false
    }
  }, [systemDriveId])
  const [typed, setTyped] = useState('')
  const [sure, setSure] = useState(false)
  const [backedUp, setBackedUp] = useState(false)
  const [phase, setPhase] = useState<'pick' | 'running' | 'done'>('pick')
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  const [backupWords, setBackupWords] = useState<string | null>(null)

  useEffect(() => {
    // Not while a card is being formatted, and not on the result page: the card goes away and comes back by itself then.
    if (phase !== 'pick') return
    let alive = true
    window.studio.format
      .view(systemDriveId)
      .then((result) => {
        if (!alive) return
        if (!result) {
          setLoadProblem("The cards couldn't be listed. Nothing was changed.")
          return
        }
        const next = result as ViewResult
        setLoadProblem(null)
        setView(next)
        // The chosen card was taken out: nothing stays chosen or confirmed for the next card.
        setChosen((current) => {
          if (current === null || next.cards.some((c) => c.id === current)) return current
          setSure(false)
          setTyped('')
          setBackedUp(false)
          return null
        })
      })
      .catch(() => alive && setLoadProblem("The cards couldn't be listed. Nothing was changed."))
    return () => {
      alive = false
    }
  }, [systemDriveId, cardsKey, phase])

  const card = view?.cards.find((c) => c.id === chosen) ?? null
  const needsTyped = card !== null && card.needsName
  const typedOk = !needsTyped || (card !== null && typed === card.name)
  const labelOk = /^[A-Za-z0-9_-]{1,11}$/.test(label.trim()) && label.trim().toUpperCase() !== 'EASYROMS'
  // A card whose file list is damaged can be made new, once the person says a full backup was made first.
  const fileList = useFileListStatus(card ? card.id : null)
  const damaged = fileList?.blocked === true
  const canRun = card !== null && card.verdict?.ok === true && sure && typedOk && labelOk && phase === 'pick' && (!damaged || backedUp)

  async function backUp(): Promise<void> {
    if (!card) return
    setBackupWords('Copying the card…')
    const result = (await window.studio.createBackup(card.id).catch(() => null)) as { status?: string } | null
    if (!result) setBackupWords('The backup did not run. The card is unchanged.')
    else if (result.status === 'complete') setBackupWords('Copied. The backup is in the Backups list.')
    else if (result.status === 'incomplete') setBackupWords('Some files could not be copied. The backup says so. Check it before you format.')
    else if (result.status === 'nothing') setBackupWords('There was nothing on the card to copy.')
    else setBackupWords('The backup did not finish. Do not format until you have a copy.')
  }

  async function run(): Promise<void> {
    if (!card || !canRun) return
    setPhase('running')
    const result = (await window.studio.format.run(systemDriveId, card.id, { label: label.trim(), typedName: needsTyped ? typed : null, backupMade: damaged && backedUp }).catch(() => null)) as Outcome | null
    setOutcome(result ?? { status: 'failed', why: 'no-result' })
    setPhase('done')
  }

  return (
    <section className="section" aria-labelledby="format-title">
      {damaged && fileList && (
        <>
          <CardFileListNotice status={fileList} driveId={card?.id ?? ""} />
          <p className="card-notice-sentence">{FORMAT_DAMAGED_TEXT}</p>
          <p>
            <label>
              <input type="checkbox" checked={backedUp} onChange={(e) => setBackedUp(e.target.checked)} /> I have a full backup of this card.
            </label>
          </p>
        </>
      )}
      <p>
        <button className="link" onClick={onExit}>
          Back
        </button>
      </p>
      <h2 id="format-title">Make a games card</h2>
      <p className="danger">
        Formatting erases everything on the card you choose. This cannot be undone from History. Copy the card’s files to this computer first if you want to keep them.
      </p>

      {loadProblem && <p className="callout problem" role="alert">{loadProblem}</p>}
      {view && !view.enabled && <p className="callout problem" role="alert">Formatting is switched off in this version of the app. Nothing was changed.</p>}

      {view && phase === 'pick' && (
        <>
          {!view.systemFound && (
            <p>
              Your handheld’s card is not in the reader. That is fine. A card that looks like a system card, or that is remembered as one, is still refused.
            </p>
          )}
          <h3>Choose the card</h3>
          <ul className="list" style={{ listStyle: 'none', padding: 0 }}>
            {view.cards.map((c) => (
              <li key={c.id} style={{ borderTop: '1px solid var(--line, #ccc)', padding: '12px 0' }}>
                <label style={{ display: 'block' }}>
                  <input
                    type="radio"
                    name="format-card"
                    value={c.id}
                    checked={chosen === c.id}
                    disabled={c.verdict?.ok !== true}
                    aria-describedby={c.verdict && !c.verdict.ok ? `why-${c.id}` : undefined}
                    onChange={() => {
                      setChosen(c.id)
                      setBackupWords(null)
                    }}
                  />{' '}
                  <strong>{c.name}</strong> · {gigabytes(c.size)}
                </label>
                {c.verdict && !c.verdict.ok ? (
                  <p id={`why-${c.id}`} style={{ margin: '4px 0 0 24px' }}>
                    Not used: {c.verdict.text}
                  </p>
                ) : (
                  <p style={{ margin: '4px 0 0 24px' }}>
                    {c.partitions.length} {c.partitions.length === 1 ? 'partition' : 'partitions'}. {c.filesText}.
                  </p>
                )}
              </li>
            ))}
            {view.cards.length === 0 && (
              <li>
                No card is in the reader. Put in the card you want to make the games card. It shows here by itself. Your handheld’s card is not needed, and it is not used.
              </li>
            )}
          </ul>

          {card && (
            <div style={{ marginTop: 24 }}>
              <p>
                <button className="outline" onClick={() => void backUp()}>
                  Copy this card’s files to this computer first
                </button>
              </p>
              {backupWords && <p aria-live="polite">{backupWords}</p>}

              {/* The name is filled in with its reason. It is the one the dArkOS guide gives a second card, and the person can change it. */}
              <div style={{ marginTop: 16 }}>
                <FilledIn
                  label="Name of the card"
                  value={label}
                  reason={suggestion?.reason ?? USUAL_SECOND_CARD_REASON}
                  onChange={(value) => {
                    typedRef.current = true
                    setLabel(value)
                  }}
                />
              </div>
              <p>Up to 11 letters, digits, “_” or “-”. Not EASYROMS, which is your system card’s name.</p>

              {needsTyped && (
                <label style={{ display: 'block', marginTop: 16 }}>
                  This card has files. Type its name, “{card.name}”, to confirm
                  <br />
                  <input value={typed} onChange={(e) => setTyped(e.target.value)} style={{ width: 200 }} autoComplete="off" />
                </label>
              )}

              <label className="check" style={{ display: 'block', marginTop: 16 }}>
                <input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} /> I understand that everything on this card will be erased.
              </label>

              <p style={{ marginTop: 16 }}>
                <button className="outline danger" disabled={!canRun} onClick={() => void run()}>
                  Format this card
                </button>
              </p>
            </div>
          )}
        </>
      )}

      {phase === 'running' && (
        <p aria-live="polite" role="status">
          Formatting. Do not take the card out. This can take a few minutes.
        </p>
      )}

      {phase === 'done' && outcome && (
        <Result
          outcome={outcome}
          onAgain={() => { setPhase('pick'); setOutcome(null); setTyped(''); setSure(false) }}
          onFill={() => {
            if (chosen !== null) onFill(chosen)
          }}
        />
      )}
    </section>
  )
}

function Result({ outcome, onAgain, onFill }: { outcome: Outcome; onAgain: () => void; onFill: () => void }) {
  if (outcome.status === 'ready') {
    return (
      <div aria-live="polite">
        <h3>The card is ready</h3>
        <p>
          It has one exFAT partition named {outcome.label}, and these folders: {outcome.folders.join(', ')}.
        </p>
        {outcome.left.length > 0 && <p>Left out (names the card cannot hold): {outcome.left.join(', ')}.</p>}
        <h3>On the handheld</h3>
        <p>Put this card in the second slot (TF2) and start the handheld. Then:</p>
        <ol>
          <li>Press Start.</li>
          <li>Open Options, then Advanced.</li>
          <li>Choose “Switch to SD2 for Roms”.</li>
        </ol>
        <p>Menu names may differ between firmwares. Check them on your handheld. Not tried on a real handheld yet.</p>
        <h3>Next</h3>
        <p>To fill this card with games and saves from a folder on this computer:</p>
        <p><button className="primary" onClick={onFill}>Fill this card from a folder</button></p>
      </div>
    )
  }
  if (outcome.status === 'not-ready') {
    return (
      <div role="alert">
        <h3>Not ready</h3>
        <p>{outcome.text}</p>
        <p>The card is not ready to be the games card. Check it again after you fix the problem.</p>
        <p><button className="outline" onClick={onAgain}>Start again</button></p>
      </div>
    )
  }
  if (outcome.status === 'failed' && 'cardTouched' in outcome) {
    return (
      <div role="alert">
        <h3>The format did not finish</h3>
        <p>{outcome.text}</p>
        <p><button className="outline" onClick={onAgain}>Start again</button></p>
      </div>
    )
  }
  if (outcome.status === 'declined') {
    return (
      <div aria-live="polite">
        <h3>Nothing was changed</h3>
        <p>You said no to the administrator prompt, so the card was not touched.</p>
        <p><button className="outline" onClick={onAgain}>Start again</button></p>
      </div>
    )
  }
  // A result with no text could not be read back, so the card's state is not known. It is never shown as fine.
  const text = 'text' in outcome ? outcome.text : 'The format could not report back, so the state of the card is not known. Check the card before you use it, and format it again if in doubt.'
  return (
    <div role="alert">
      <h3>Not formatted</h3>
      <p>{text}</p>
      <p><button className="outline" onClick={onAgain}>Start again</button></p>
    </div>
  )
}
