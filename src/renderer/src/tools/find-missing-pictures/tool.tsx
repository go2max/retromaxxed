import { useEffect, useMemo, useRef, useState } from 'react'

/** The start of the plain sentence the look shows when the picture server can't be reached (see core PROBLEM_TEXT). */
const OFFLINE_START = "Couldn't reach Libretro's picture server"
import type { ToolScreen, ToolScreenProps } from '../index'
import './tool.css'

/* What the main process sends. Names come from the card and the server: they are shown as text only. */
type Kind = 'boxart' | 'title' | 'snap'

interface Match {
  kind: 'exact' | 'title' | 'ambiguous'
  picture?: string
  ticked?: boolean
}

interface Row {
  gameId: string
  title: string
  console: string
  match: Match | null
  problem: string | null
}

interface ConsoleNote {
  name: string
  games: number
  problem: string | null
}

interface Look {
  planId: string
  kind: Kind
  kindLabel: string
  stopped: boolean
  consoles: ConsoleNote[]
  rows: Row[]
}

interface Written {
  title: string
  console: string
}

interface Skipped {
  title: string
  problem: string
}

interface Applied {
  status: 'done' | 'partly' | 'failed' | 'none'
  problem: string | null
  undo: string | null
  written: Written[]
  skipped: Skipped[]
  stopped: boolean
}

const MAX_AT_ONCE = 200

const KINDS: { id: Kind; label: string }[] = [
  { id: 'boxart', label: 'Box art' },
  { id: 'title', label: 'Title screen' },
  { id: 'snap', label: 'In-game shot' }
]

/** Shows one picture once it scrolls into view. The main process fetches it, two at a time. */
function Thumb({ run, planId, gameId }: { run: ToolScreenProps['run']; planId: string; gameId: string }) {
  const ref = useRef<HTMLSpanElement | null>(null)
  const [src, setSrc] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  // The latest run function, without making the effect below start again on every render.
  const runRef = useRef(run)
  runRef.current = run

  useEffect(() => {
    const node = ref.current
    if (!node || typeof IntersectionObserver === 'undefined') return
    let asked = false
    const observer = new IntersectionObserver((entries) => {
      if (asked || !entries.some((e) => e.isIntersecting)) return
      asked = true
      observer.disconnect()
      runRef.current('thumb', { planId, gameId }).then((result) => {
        const value = result.ok ? (result.value as { src?: string; problem?: string }) : null
        if (value?.src) setSrc(value.src)
        else setFailed(true)
      })
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [planId, gameId])

  return (
    <span className="fmp-thumb" ref={ref} aria-hidden="true">
      {src ? <img src={src} alt="" /> : failed ? <span className="muted small">No picture</span> : null}
    </span>
  )
}

function Screen({ run, cancel, progress }: ToolScreenProps) {
  const [kind, setKind] = useState<Kind>('boxart')
  // The picture server could not be reached: the next press reads "Try again".
  const [offline, setOffline] = useState(false)
  const [look, setLook] = useState<Look | null>(null)
  const [ticked, setTicked] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState<'looking' | 'adding' | null>(null)
  const [applied, setApplied] = useState<Applied | null>(null)
  const [message, setMessage] = useState<string | null>(null)

  const matched = useMemo(() => (look ? look.rows.filter((r) => r.match && r.match.kind !== 'ambiguous') : []), [look])
  const exact = matched.filter((r) => r.match?.kind === 'exact')
  const other = matched.filter((r) => r.match?.kind === 'title')
  const ambiguous = look ? look.rows.filter((r) => r.match?.kind === 'ambiguous') : []
  const none = look ? look.rows.filter((r) => !r.match) : []
  const noneByReason = useMemo(() => {
    const map = new Map<string, number>()
    for (const r of none) map.set(r.problem ?? 'Not found', (map.get(r.problem ?? 'Not found') ?? 0) + 1)
    return [...map.entries()].sort((a, b) => b[1] - a[1])
  }, [none])

  const find = async () => {
    setBusy('looking')
    setMessage(null)
    setApplied(null)
    const result = await run('scan', { kind })
    setBusy(null)
    if (!result.ok) {
      setMessage(result.reason === 'cancelled' ? 'Stopped. Nothing was changed.' : "That didn't work. Try again, and check the card is still in.")
      return
    }
    const value = result.value as Look & { problem?: string }
    if (value.problem) {
      setLook(null)
      setOffline(value.problem.startsWith(OFFLINE_START))
      setMessage(value.problem)
      return
    }
    setOffline(value.consoles.some((c) => c.problem?.startsWith(OFFLINE_START)))
    setLook(value)
    setTicked(new Set(value.rows.filter((r) => r.match?.kind === 'exact' && r.match.ticked).map((r) => r.gameId)))
  }

  const toggle = (gameId: string, on: boolean) => {
    setTicked((current) => {
      const next = new Set(current)
      if (on) next.add(gameId)
      else next.delete(gameId)
      return next
    })
  }

  const add = async () => {
    if (!look) return
    setBusy('adding')
    setMessage(null)
    const ids = [...ticked]
    const result = await run('apply', { planId: look.planId, gameIds: ids })
    setBusy(null)
    if (!result.ok) {
      setMessage(result.reason === 'busy' ? 'Something else is using the card. Wait for it to finish, then try again.' : "That didn't work. Nothing was changed.")
      return
    }
    const value = result.value as Applied
    setApplied(value)
    setLook(null)
    setTicked(new Set())
  }

  const tooMany = ticked.size > MAX_AT_ONCE

  return (
    <>
      <p className="muted small fmp-intro">
        Only the names of the consoles and the matching pictures are requested from Libretro's public thumbnail server. Nothing else is
        sent: no account, no card names, no paths. Nothing is looked up until you press the button, and nothing changes until you add
        the pictures.
      </p>

      <fieldset className="fmp-kinds" disabled={busy !== null}>
        <legend>Kind of picture</legend>
        {KINDS.map((k) => (
          <label key={k.id} className="fmp-kind">
            <input type="radio" name="fmp-kind" value={k.id} checked={kind === k.id} onChange={() => setKind(k.id)} />
            {k.label}
          </label>
        ))}
      </fieldset>

      {message && <p role="status">{message}</p>}

      {busy === 'looking' ? (
        <p role="status">
          Looking up pictures… {progress ? `${progress.done} of ${progress.total} games checked` : ''}{' '}
          <button type="button" className="outline" onClick={cancel}>
            Stop
          </button>
        </p>
      ) : (
        <p>
          <button type="button" className="primary" onClick={find} disabled={busy !== null}>
            {offline ? 'Try again' : 'Look for missing pictures'}
          </button>
        </p>
      )}

      {applied && (
        <section className="fmp-result" aria-live="polite">
          <p>
            {applied.status === 'done' && `Added ${applied.written.length} ${applied.written.length === 1 ? 'picture' : 'pictures'}. Undo takes them all back in History.`}
            {applied.status === 'partly' && (applied.problem ?? 'Some pictures were added, but not all. Open History to finish.')}
            {applied.status === 'failed' && (applied.problem ?? 'Nothing was changed.')}
            {applied.status === 'none' && 'No pictures were added.'}
            {applied.stopped && ' Stopped early: the games not finished are listed below.'}
          </p>
          {applied.written.length > 0 && (
            <ul className="fmp-list">
              {applied.written.map((w, i) => (
                <li key={`w${i}`}>
                  {w.title} <span className="muted small">({w.console})</span>
                </li>
              ))}
            </ul>
          )}
          {applied.skipped.length > 0 && (
            <>
              <p className="muted small">Not added:</p>
              <ul className="fmp-list">
                {applied.skipped.map((s, i) => (
                  <li key={`s${i}`}>
                    {s.title}: <span className="muted small">{s.problem}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      )}

      {look && (
        <section className="fmp-look">
          {look.stopped && <p className="muted small">Stopped early or the server asked us to slow down. The consoles below say which ones were not looked up.</p>}

          <h3 className="fmp-head">Consoles</h3>
          <ul className="fmp-list">
            {look.consoles.map((c) => (
              <li key={c.name}>
                {c.name} <span className="muted small">{c.games} {c.games === 1 ? 'game' : 'games'}</span>
                {c.problem && <span className="muted small"> · {c.problem}</span>}
              </li>
            ))}
          </ul>

          <h3 className="fmp-head">Ready to add ({exact.length})</h3>
          <p className="muted small">Same file name as the picture on the server. Ticked to start with: untick any you don't want.</p>
          <PictureRows rows={exact} look={look} ticked={ticked} toggle={toggle} run={run} />

          {other.length > 0 && (
            <>
              <h3 className="fmp-head">Same game, another region or version ({other.length})</h3>
              <p className="muted small">Not chosen for you. Tick one to use it.</p>
              <PictureRows rows={other} look={look} ticked={ticked} toggle={toggle} run={run} />
            </>
          )}

          {ambiguous.length > 0 && (
            <>
              <h3 className="fmp-head">Two pictures match equally well ({ambiguous.length})</h3>
              <p className="muted small">Nothing is picked for these. Add them by hand if you want one.</p>
              <ul className="fmp-list">
                {ambiguous.map((r) => (
                  <li key={r.gameId}>
                    {r.title} <span className="muted small">({r.console})</span>
                  </li>
                ))}
              </ul>
            </>
          )}

          {none.length > 0 && (
            <>
              <h3 className="fmp-head">Not found ({none.length})</h3>
              <ul className="fmp-list">
                {noneByReason.map(([reason, count]) => (
                  <li key={reason}>
                    {reason} <span className="muted small">{count} {count === 1 ? 'game' : 'games'}</span>
                  </li>
                ))}
              </ul>
            </>
          )}

          {matched.length === 0 && none.length === 0 && ambiguous.length === 0 && (
            <p>Every game here already has a picture, so there is nothing to add.</p>
          )}

          <div className="fmp-actions">
            <p className="muted small">
              {ticked.size} ticked. {tooMany ? `At most ${MAX_AT_ONCE} at a time: untick some first.` : `Up to ${MAX_AT_ONCE} at a time.`}
            </p>
            <button type="button" className="primary" onClick={add} disabled={busy !== null || ticked.size === 0 || tooMany}>
              {busy === 'adding' ? 'Adding…' : `Add ${ticked.size} ${ticked.size === 1 ? 'picture' : 'pictures'}`}
            </button>
          </div>
        </section>
      )}
    </>
  )
}

function PictureRows({
  rows,
  look,
  ticked,
  toggle,
  run
}: {
  rows: Row[]
  look: Look
  ticked: Set<string>
  toggle: (gameId: string, on: boolean) => void
  run: ToolScreenProps['run']
}) {
  if (rows.length === 0) return <p className="muted small">None.</p>
  return (
    <ul className="fmp-rows">
      {rows.map((r) => (
        <li key={r.gameId} className="fmp-row">
          <label>
            <input type="checkbox" checked={ticked.has(r.gameId)} onChange={(e) => toggle(r.gameId, e.currentTarget.checked)} />
            <span className="fmp-name">
              {r.title} <span className="muted small">({r.console})</span>
            </span>
          </label>
          <Thumb run={run} planId={look.planId} gameId={r.gameId} />
        </li>
      ))}
    </ul>
  )
}

export const tool: ToolScreen = {
  id: 'find-missing-pictures',
  title: 'Find missing pictures',
  summary: 'Looks for box art, title screens or in-game shots for games that have none, from Libretro\u2019s public picture collection. Nothing changes until you add them, and one Undo takes back each batch.',
  group: 'Pictures and sound',
  Screen
}
