import { useRef, useState } from 'react'
import type { ToolScreen, ToolScreenProps } from '../index'
import './tool.css'

interface SetView {
  id: string
  state: 'ready' | 'already' | 'missing' | 'other-exists' | 'check'
  consoleName: string
  title: string
  playlist: string
  discs: string[]
  note: string
  saves: string[]
  hideNote: string
}

interface ScanView {
  sets: SetView[]
  notes: string[]
}

interface ApplyView {
  made: string[]
  skipped: string[]
  hidden: string[]
  hideNotes: string[]
  result: 'done' | 'partly' | 'none'
  notes: string[]
}

interface GameView {
  id: string
  kind: 'set' | 'single'
  title: string
  consoleName: string
  discs: string[]
  chdNames: string[]
  bytes: number
  estimateBytes: number | null
  aboutPercent: number | null
  ok: boolean
  reason: string
  notes: string[]
  canShrink: boolean
  shrinkNote: string
  canJoin: boolean
  joinNote: string
  playlist: string | null
}

interface ShrinkScanView {
  games: GameView[]
  notes: string[]
}

interface ShrinkResultView {
  results: { id: string; title: string; result: 'done' | 'refused' | 'cancelled'; reason: string }[]
  freeBytes: number | null
}

type Choice = 'none' | 'join' | 'shrink' | 'both'
/** "auto" is "Do it for me"; "technical" is "Let me decide". Only changes what is shown, never what is checked. */
type Level = 'auto' | 'technical'

const FAILED = "That didn't work. Try again, and check the card is still in."
const SHRINK_NOTE = 'Saves space and shows one entry in the menu. It does not make games run faster. Not tried on a real handheld yet.'

/** A size in plain words: MB or GB, rounded. */
export function sizeText(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`
  if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)} MB`
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}

/** The choice a game starts with: both for a set that can be joined, shrink for the rest that can be shrunk. */
function startChoice(game: GameView): Choice {
  if (game.canJoin && game.kind === 'set') return 'both'
  if (game.canShrink) return 'shrink'
  return 'none'
}

/** What the sample says about the saving, in plain words. Never more than was measured. */
export function savingText(game: GameView): string {
  if (game.aboutPercent === null || game.estimateBytes === null) return ''
  if (game.aboutPercent < 5) return 'Measured on a sample: no real saving for these discs.'
  return `Measured on a sample: about ${game.aboutPercent}% smaller.`
}

function minutesLeft(startedAt: number, done: number, total: number): string | null {
  if (done <= 0 || total <= done) return null
  const elapsed = (Date.now() - startedAt) / 1000
  const left = Math.round((elapsed * (total - done)) / done / 60)
  if (left < 1) return 'less than a minute left'
  return `about ${left} ${left === 1 ? 'minute' : 'minutes'} left`
}

function Screen({ run, cancel, progress }: ToolScreenProps) {
  const [scan, setScan] = useState<ScanView | null>(null)
  const [shrinkScan, setShrinkScan] = useState<ShrinkScanView | null>(null)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [choices, setChoices] = useState<Record<string, Choice>>({})
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [applied, setApplied] = useState<ApplyView | null>(null)
  const [shrunk, setShrunk] = useState<ShrinkResultView | null>(null)
  const [hide, setHide] = useState(true)
  const [level, setLevel] = useState<Level>('auto')
  const startedAt = useRef(0)

  const readScan = async () => {
    const [joinResult, shrinkResult] = await Promise.all([run('scan'), run('scanShrink')])
    if (!joinResult.ok || !shrinkResult.ok) {
      setMessage(FAILED)
      return
    }
    const value = joinResult.value as ScanView
    const shrinkValue = shrinkResult.value as ShrinkScanView
    setScan(value)
    setShrinkScan(shrinkValue)
    setPicked(new Set(value.sets.filter((s) => s.state === 'ready').map((s) => s.id)))
    const next: Record<string, Choice> = {}
    for (const game of shrinkValue.games) next[game.id] = startChoice(game)
    setChoices(next)
    setMessage(null)
  }

  const look = async () => {
    setBusy(true)
    setApplied(null)
    setShrunk(null)
    await readScan()
    setBusy(false)
  }

  /** Runs the chosen games: plain joins through the join action, shrinks through the shrink action. */
  const makeChanges = async (chosen: { id: string; choice: Choice }[]) => {
    const joinIds = chosen
      .filter((c) => c.choice === 'join')
      .map((c) => shrinkJoinId(c.id))
      .filter((id): id is string => id !== null)
    const shrinkPick = chosen.filter((c) => c.choice === 'shrink' || c.choice === 'both')
    setBusy(true)
    startedAt.current = Date.now()
    setMessage(null)
    setApplied(null)
    setShrunk(null)
    let failed = false
    let joinView: ApplyView | null = null
    let shrinkView: ShrinkResultView | null = null
    if (joinIds.length > 0) {
      const result = await run('apply', { ids: joinIds, hide })
      if (result.ok) joinView = result.value as ApplyView
      else failed = true
    }
    if (shrinkPick.length > 0) {
      const result = await run('shrink', { choices: shrinkPick.map((c) => ({ id: c.id, choice: c.choice })) })
      if (result.ok) shrinkView = result.value as ShrinkResultView
      else failed = true
    }
    setApplied(joinView)
    setShrunk(shrinkView)
    if (failed) setMessage(FAILED)
    setBusy(false)
    setPicked(new Set())
    await readScan()
  }

  /** The join list's id for a game, found by name, so a join can be made from the shrink list. */
  const shrinkJoinId = (gameId: string): string | null => {
    const game = shrinkScan?.games.find((g) => g.id === gameId)
    const set = scan?.sets.find((s) => s.state === 'ready' && s.title === game?.title && s.consoleName === game?.consoleName)
    return set ? set.id : null
  }

  /** Makes the games that are checked (in "Do it for me") or chosen (in "Let me decide"). */
  const makeOffered = async () => {
    const chosen = offered
      .map((g) => ({ id: g.id, choice: choices[g.id] ?? 'none' }))
      .filter((c): c is { id: string; choice: Choice } => c.choice !== 'none')
    if (chosen.length === 0) return
    await makeChanges(chosen)
  }

  /** The plain join of the sets in "Ready to join" (no shrinking). */
  const makeJoinOnly = async () => {
    setBusy(true)
    setShrunk(null)
    const result = await run('apply', { ids: [...picked], hide })
    setBusy(false)
    if (!result.ok) setMessage(FAILED)
    else setApplied(result.value as ApplyView)
    setPicked(new Set())
    await readScan()
  }

  const toggle = (id: string) =>
    setPicked((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const setChoice = (id: string, choice: Choice) => setChoices((current) => ({ ...current, [id]: choice }))

  const ready = scan?.sets.filter((s) => s.state === 'ready') ?? []
  const already = scan?.sets.filter((s) => s.state === 'already') ?? []
  const others = scan?.sets.filter((s) => s.state !== 'ready' && s.state !== 'already') ?? []
  const shrinkTitles = new Set((shrinkScan?.games ?? []).map((g) => `${g.consoleName}|${g.title}`))
  const joinOnly = ready.filter((s) => !shrinkTitles.has(`${s.consoleName}|${s.title}`))
  const games = shrinkScan?.games ?? []
  const offered = games.filter((g) => g.canShrink || g.canJoin)
  const notOffered = games.filter((g) => !g.canShrink && !g.canJoin)
  const total = progress?.total ?? 0
  const done = progress?.done ?? 0
  const percent = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0

  return (
    <div className="disc-playlists">
      <p>
        <button type="button" onClick={look} disabled={busy}>
          {scan || shrinkScan ? 'Look again' : 'Look for games on several discs or one disc'}
        </button>
      </p>
      {message && <p className="muted">{message}</p>}

      <section className="level" aria-label="How much the app does">
        <p className="small">
          <button type="button" className={level === 'auto' ? 'pressed' : 'link'} aria-pressed={level === 'auto'} onClick={() => setLevel('auto')}>
            Do it for me
          </button>{' '}
          <button type="button" className={level === 'technical' ? 'pressed' : 'link'} aria-pressed={level === 'technical'} onClick={() => setLevel('technical')}>
            Let me decide
          </button>
        </p>
        <p className="muted small">
          {level === 'auto'
            ? 'The app picks the sensible choice for each game and tells you what it chose. You still say yes first.'
            : 'You see every choice, file name and size, and make each choice yourself.'}
        </p>
      </section>

      {busy && (
        <section aria-live="polite" className="progress">
          <p>
            Working. Nothing on the card changes until each copy has been checked.
            {total > 0 && (
              <>
                {' '}
                {percent}% done{minutesLeft(startedAt.current, done, total) ? `, ${minutesLeft(startedAt.current, done, total)}` : ''}.
              </>
            )}
          </p>
          <p>
            <button type="button" className="link" onClick={cancel}>
              Stop
            </button>{' '}
            <span className="muted small">Stopping puts the card back as it was.</span>
          </p>
        </section>
      )}

      {shrunk && (
        <section aria-live="polite">
          <h3>Smaller games</h3>
          {shrunk.results.map((r) => (
            <p key={r.id}>
              <strong>{r.title}:</strong> {r.reason}
            </p>
          ))}
          {shrunk.freeBytes !== null && <p className="small">About {sizeText(shrunk.freeBytes)} is free on the card now.</p>}
          <p className="muted small">{SHRINK_NOTE} Free up the space is still your own step, when you choose.</p>
        </section>
      )}

      {applied && (
        <section aria-live="polite">
          <h3>{applied.made.length > 0 ? 'Made' : 'Nothing was made'}</h3>
          {applied.made.map((name) => (
            <p key={name}>{name}</p>
          ))}
          {applied.hidden.length > 0 && <p>Hidden in the menu: {applied.hidden.join(', ')}.</p>}
          {applied.skipped.map((text) => (
            <p key={text} className="muted">
              {text}
            </p>
          ))}
          {applied.hideNotes.map((text) => (
            <p key={text} className="muted">
              {text}
            </p>
          ))}
          <p className="muted small">The disc files were not moved, renamed or changed. To undo the playlists and the menu change together, use History.</p>
        </section>
      )}

      {shrinkScan && (
        <>
          {shrinkScan.notes.map((note) => (
            <p key={note} className="muted">
              {note}
            </p>
          ))}

          <section>
            <h3>Make smaller</h3>
            {offered.length === 0 && <p className="muted">No disc is ready to make smaller here.</p>}
            {offered.length > 0 && level === 'auto' && (
              <>
                <ul className="disc-list">
                  {offered.map((game) => (
                    <li key={game.id}>
                      <label>
                        <input type="checkbox" checked={(choices[game.id] ?? 'none') !== 'none'} onChange={() => setChoice(game.id, (choices[game.id] ?? 'none') === 'none' ? startChoice(game) : 'none')} />
                        <span className="row-name">{game.title}</span>
                        <span className="muted small block">
                          {game.consoleName}. Now {sizeText(game.bytes)}. {savingText(game)}
                          {game.kind === 'set' ? ' Joined into one entry in the menu.' : ''}
                        </span>
                      </label>
                    </li>
                  ))}
                </ul>
                <p>
                  <button type="button" onClick={makeOffered} disabled={busy || Object.values(choices).every((c) => c === 'none')}>
                    Make them smaller
                  </button>
                </p>
              </>
            )}
            {offered.length > 0 && level === 'technical' && (
              <ul className="disc-list">
                {offered.map((game) => (
                  <li key={game.id}>
                    <span className="row-name">{game.title}</span>
                    <span className="muted small block">
                      {game.consoleName}. Now {sizeText(game.bytes)}.{' '}
                      {game.estimateBytes !== null ? `As .chd: about ${sizeText(game.estimateBytes)}. ` : ''}
                      {savingText(game)}
                    </span>
                    <ol className="small">
                      {game.discs.map((disc, i) => (
                        <li key={disc}>
                          {disc} → {game.chdNames[i]}
                        </li>
                      ))}
                    </ol>
                    <fieldset className="choice">
                      <legend className="small">What to do</legend>
                      {game.canJoin && (
                        <label className="small">
                          <input type="radio" name={`c-${game.id}`} checked={choices[game.id] === 'join'} onChange={() => setChoice(game.id, 'join')} /> Join the discs into one entry, without shrinking
                        </label>
                      )}
                      {game.canShrink && (
                        <label className="small">
                          <input type="radio" name={`c-${game.id}`} checked={choices[game.id] === 'shrink'} onChange={() => setChoice(game.id, 'shrink')} /> Shrink each disc
                        </label>
                      )}
                      {game.canJoin && game.canShrink && (
                        <label className="small">
                          <input type="radio" name={`c-${game.id}`} checked={choices[game.id] === 'both'} onChange={() => setChoice(game.id, 'both')} /> Join and shrink
                        </label>
                      )}
                      <label className="small">
                        <input type="radio" name={`c-${game.id}`} checked={(choices[game.id] ?? 'none') === 'none'} onChange={() => setChoice(game.id, 'none')} /> Leave it
                      </label>
                    </fieldset>
                    <p className="small muted">{game.canJoin ? game.joinNote : ''}</p>
                    {game.notes.map((note) => (
                      <p key={note} className="small muted">
                        {note}
                      </p>
                    ))}
                  </li>
                ))}
              </ul>
            )}
            {offered.length > 0 && level === 'technical' && (
              <p>
                <label>
                  <input type="checkbox" checked={hide} onChange={() => setHide((on) => !on)} /> When joined, hide the single-disc entries in the menu, so only the joined game shows
                </label>
              </p>
            )}
            {offered.length > 0 && level === 'technical' && (
              <p>
                <button type="button" onClick={makeOffered} disabled={busy || Object.values(choices).every((c) => c === 'none')}>
                  Make the chosen changes
                </button>
              </p>
            )}
            <p className="muted small">{SHRINK_NOTE}</p>
          </section>

          {notOffered.length > 0 && (
            <section>
              <h3>Not offered</h3>
              <ul className="disc-list">
                {notOffered.map((game) => (
                  <li key={game.id}>
                    <span className="row-name">{game.title}</span>
                    <span className="muted small block">
                      {game.consoleName}. {game.reason || game.shrinkNote}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}

      {scan && (
        <>
          {scan.notes.map((note) => (
            <p key={note} className="muted">
              {note}
            </p>
          ))}

          {joinOnly.length > 0 && (
            <section>
              <h3>Ready to join</h3>
              <ul className="disc-list">
                {joinOnly.map((set) => (
                  <li key={set.id}>
                    <label>
                      <input type="checkbox" checked={picked.has(set.id)} onChange={() => toggle(set.id)} />
                      <span className="row-name">{set.title}</span>
                      <span className="muted small block">
                        {set.consoleName}. Playlist: {set.playlist}
                      </span>
                    </label>
                    <ol className="small">
                      {set.discs.map((disc) => (
                        <li key={disc}>{disc}</li>
                      ))}
                    </ol>
                    {set.hideNote && <p className="small muted">{set.hideNote}</p>}
                    {set.saves.length > 0 && (
                      <p className="small">
                        A save already exists for one disc: {set.saves.join(', ')}. The playlist may use a different save name, so check the save still loads after the change.
                      </p>
                    )}
                  </li>
                ))}
              </ul>
              <p>
                <button type="button" onClick={makeJoinOnly} disabled={busy || picked.size === 0}>
                  Make {picked.size} {picked.size === 1 ? 'playlist' : 'playlists'}
                </button>
              </p>
            </section>
          )}

          {already.length > 0 && (
            <section>
              <h3>Already done</h3>
              <ul className="disc-list">
                {already.map((set) => (
                  <li key={set.id}>
                    <span className="row-name">{set.title}</span>
                    <span className="muted small block">
                      {set.consoleName}. {set.note}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {others.length > 0 && (
            <section>
              <h3>Check these</h3>
              <ul className="disc-list">
                {others.map((set) => (
                  <li key={set.id}>
                    <span className="row-name">{set.title}</span>
                    <span className="muted small block">
                      {set.consoleName}. {set.note}
                    </span>
                    {set.discs.length > 0 && <span className="small block">{set.discs.join(', ')}</span>}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </div>
  )
}

export const tool: ToolScreen = {
  id: 'disc-playlists',
  title: 'Join and shrink multi-disc games',
  summary: 'Joins the discs of a game into one menu entry, and can shrink each disc to a smaller .chd file. Old discs are set aside, never deleted.',
  group: 'Games',
  Screen
}
