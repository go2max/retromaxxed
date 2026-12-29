import { useEffect, useState } from 'react'
import type { ToolResult } from '../../../../core/tool-types'
import { useHelpLevel } from '../../help-level/useHelpLevel'
import { MoreChoices } from '../../help-level/MoreChoices'
import './safe-check.css'

/** The window's view of the saved check. Words and numbers only; no paths. */
interface Row {
  index: number
  name: string
  consoleName: string
  kind: 'program' | 'archive' | 'game'
  words: string
  warned: boolean
  lookUp: boolean
  /** The file's SHA-256, shown in "Let me decide" only. Never a path. */
  sha: string | null
}
interface View {
  counts: { total: number; checked: number; warned: number; unreadable: number; left: number }
  items: Row[]
}
interface Status {
  canProtect: boolean
  hasKey: boolean
  consent: boolean
  run: View | null
  startedAt: string | null
}

const SHOWN = 300
const KIND_WORD: Record<Row['kind'], string> = { program: 'Programs', archive: 'Archives', game: 'Games' }
const KINDS: Row['kind'][] = ['program', 'archive', 'game']

/** "Check this card" (#362). Programs first, then archives, then games. Only checksums leave the computer, after a yes. */
export function SafeCheck({ driveId }: { driveId: string }) {
  const { level } = useHelpLevel()
  const technical = level === 'technical'
  // "Let me decide" can leave kinds out. "Do it for me" always checks all three, in order.
  const [kinds, setKinds] = useState<Record<Row['kind'], boolean>>({ program: true, archive: true, game: true })
  const [status, setStatus] = useState<Status | null>(null)
  const [view, setView] = useState<View | null>(null)
  const [busy, setBusy] = useState<'start' | 'continue' | null>(null)
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [paused, setPaused] = useState<number | null>(null)
  const [note, setNote] = useState<string | null>(null)

  const call = (action: string, args?: unknown): Promise<ToolResult> => window.studio.runTool(driveId, 'safe-check', action, args)

  const refresh = async () => {
    const r = await call('status')
    if (r.ok) {
      const s = r.value as Status
      setStatus(s)
      setView(s.run)
    }
  }

  useEffect(() => {
    void refresh()
    return window.studio.onToolProgress((tool, p, forDrive) => {
      if (tool === 'safe-check' && forDrive === driveId) setProgress(p)
    })
    // refresh reads the saved check; it changes only with the card.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [driveId])

  // At the free limit the check waits and goes on by itself while this page is open.
  useEffect(() => {
    if (paused === null) return
    const wait = Math.max(1000, paused - Date.now() + 1000)
    const timer = setTimeout(() => void carryOn(), wait)
    return () => clearTimeout(timer)
    // carryOn is recreated each render; the timer is for this pause only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paused])

  const finish = (value: { status: string; reason?: string; resumeAt?: number | null; run?: View | null; asked?: number }) => {
    if (value.run !== undefined) setView(value.run)
    setPaused(value.status === 'paused' ? (value.resumeAt ?? Date.now() + 60_000) : null)
    if (value.status === 'paused') setNote(`Paused at the free limit. It goes on at ${clock(value.resumeAt)} by itself while this page is open.`)
    else if (value.status === 'stopped-reason')
      setNote(value.reason === 'no-internet' ? "No internet, so the check stopped. Press Continue when you're online." : "The check stopped: the answer wasn't usable. Press Continue to try again.")
    else if (value.status === 'stopped') setNote('Stopped. Press Continue to go on from here.')
    else if (value.status === 'done') setNote(`Done. ${value.asked ?? 0} asked just now.`)
    else if (value.status === 'refused') setNote((value as { reason?: string }).reason ?? null)
  }

  const chosenKinds = (): Row['kind'][] => (technical ? KINDS.filter((k) => kinds[k]) : KINDS)

  const carryOn = async () => {
    const chosen = chosenKinds()
    if (chosen.length === 0) return setNote('Tick at least one kind of file to check.')
    setBusy('continue')
    setProgress(null)
    setNote(null)
    const r = await call('continue', { kinds: chosen })
    setBusy(null)
    if (r.ok) finish(r.value as Parameters<typeof finish>[0])
    else setNote("That didn't work. Try again, and check the card is still in.")
  }

  const startCheck = async () => {
    setBusy('start')
    setProgress(null)
    setNote(null)
    const r = await call('start')
    setBusy(null)
    if (!r.ok) return setNote("That didn't work. Try again, and check the card is still in.")
    const v = r.value as { status: string; reason?: string; unreadable?: number; run?: View | null }
    if (v.status !== 'ready') return setNote(v.reason ?? 'Stopped. Nothing was saved.')
    setView(v.run ?? null)
    if (v.unreadable) setNote(`Couldn't read ${v.unreadable} ${v.unreadable === 1 ? 'file' : 'files'} on this card. They are marked, not passed.`)
    await refresh()
    // Asks only when a yes and a key are there; otherwise the page says why in the message line.
    await carryOn()
  }

  const lookUp = async (index: number) => {
    const r = await call('lookUp', { index })
    if (!r.ok || (r.value as { status: string }).status !== 'opened') setNote('Could not open the page. Check the card is still in and try again.')
  }

  const say = async () => {
    const outcome = await window.studio.safeFiles.consent(true)
    setStatus((s) => (s ? { ...s, consent: outcome.consent } : s))
    await refresh()
  }

  if (!status) return null

  const counts = view?.counts
  return (
    <section className="safe-check block" aria-label="Check this card">
      <h3>Check this card</h3>
      <p className="muted small">
        Looks at each game, port, program and archive with a free public service (VirusTotal). Only a checksum of each file is sent, never the
        file, its name or the card.
      </p>
      {technical ? (
        <fieldset className="check-kinds">
          <legend className="muted small">Which files to check</legend>
          {KINDS.map((k) => (
            <label key={k} className="check">
              <input type="checkbox" checked={kinds[k]} onChange={(e) => setKinds({ ...kinds, [k]: e.target.checked })} />
              <span>{KIND_WORD[k]}</span>
            </label>
          ))}
        </fieldset>
      ) : (
        <p className="muted small">It checks programs, then archives, then games. You can stop at any time.</p>
      )}

      {!status.consent && (
        <div className="block">
          <p>Say yes first. Nothing is sent until you do.</p>
          <button className="primary" onClick={() => void say()}>
            Yes, check files this way
          </button>
        </div>
      )}

      {!status.hasKey && status.consent && (
        <p className="muted small">
          No free key is saved, so nothing is asked online. Each file gets a button to look it up in your browser. A free key can be added on the
          Safe files page.
        </p>
      )}

      {busy ? (
        <div aria-live="polite">
          <p>
            {busy === 'start' ? 'Reading the files on this card…' : 'Checking with VirusTotal…'}
            {progress ? ` ${progress.done} of ${progress.total}` : ''}
          </p>
          {progress && <progress value={progress.done} max={progress.total} aria-label="Check progress" />}
          <p>
            <button className="outline" onClick={() => void window.studio.cancelTool(driveId, 'safe-check')}>
              Stop
            </button>
          </p>
        </div>
      ) : (
        <div className="block">
          <button className="primary" disabled={!status.consent} onClick={() => void startCheck()}>
            Check this card
          </button>{' '}
          {view && status.consent && counts && counts.left > 0 && (
            <button className="outline" onClick={() => void carryOn()}>
              Continue
            </button>
          )}
        </div>
      )}

      {note && <p role="status">{note}</p>}

      {view && counts && (
        <>
          <p>
            Checked {counts.checked} of {counts.total}. {counts.warned} warn: don't use {counts.warned === 1 ? 'it' : 'them'}.{' '}
            {counts.unreadable > 0 && `${counts.unreadable} couldn't be read. `}
            {counts.left > 0 && `${counts.left} left.`}
          </p>
          <MoreChoices title={`Every file (${view.items.length})`}>
            <ul className="rows safe-check-rows">
              {view.items.slice(0, SHOWN).map((row) => (
                <li key={row.index}>
                  <div className="safe-check-line">
                    <span className="row-name">{row.name}</span>
                    <span className="muted small">
                      {row.kind === 'program' ? 'Program' : row.kind === 'archive' ? 'Archive' : 'Game'}
                      {row.consoleName ? `, ${row.consoleName}` : ''}
                    </span>
                  </div>
                  <div className={row.warned ? 'check-verdict check-verdict-look' : 'muted small'}>{row.words}</div>
                  {technical && row.sha && <div className="muted small mono">SHA-256 {row.sha}</div>}
                  {row.lookUp && (
                    <button className="link small" onClick={() => void lookUp(row.index)}>
                      Look it up yourself
                    </button>
                  )}
                </li>
              ))}
            </ul>
            {view.items.length > SHOWN && <p className="muted small">The first {SHOWN} of {view.items.length} files are shown. The counts above cover all of them.</p>}
          </MoreChoices>
        </>
      )}
    </section>
  )
}

function clock(ms: number | null | undefined): string {
  if (!ms) return 'a later time'
  return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}
