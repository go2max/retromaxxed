import { useEffect, useState } from 'react'
import type { ToolScreen, ToolScreenProps } from '../index'
import './tool.css'
import { suggestPictureSide } from '../../../../core/picture-fill'
import { useHelpLevel } from '../../help-level/useHelpLevel'

/* What the main process sends. Names and paths come from the card: they are shown as text only. */
type State = 'to-shrink' | 'damaged' | 'unreadable' | 'too-large' | 'missing' | 'not-a-file' | 'bigger'

interface Counts {
  toShrink: number
  damaged: number
  unreadable: number
  tooLarge: number
  missing: number
  notAFile: number
  bigger: number
  fine: number
}

interface Row {
  path: string
  console: string
  name: string
  games: number
  state: State
  reason: string
  before: { width: number; height: number } | null
  after: { width: number; height: number } | null
  bytes: string
  aboutAfter: string
}

interface Look {
  planId: string
  size: 320 | 480
  counts: Counts
  batchCount: number
  left: number
  batchLimit: number
  aboutSaved: string
  needed: string
  free: string | null
  enoughSpace: boolean | null
  consoleProblems: string[]
  rows: Row[]
}

interface Done {
  status: 'done' | 'partly' | 'failed' | 'none'
  problem: string | null
  undo: string | null
  files?: number
  saved?: string
  skipped?: { path: string; reason: string }[]
}

const SIZES: (320 | 480)[] = [320, 480]

/* Short labels for the left-alone rows. The sentence under each label comes from the card check. */
const WORDS: Record<State, string> = {
  'to-shrink': 'Will be made smaller',
  damaged: 'Damaged',
  unreadable: "Can't be read",
  'too-large': 'Too large',
  missing: 'Not on the card',
  'not-a-file': 'Not a plain file',
  bigger: 'Copy would take more space'
}

/** "1 picture", "2 pictures". */
function plural(n: number, word: string): string {
  return `${n} ${n === 1 ? word : word + 's'}`
}

function Screen({ run, cancel, progress }: ToolScreenProps) {
  const [size, setSize] = useState<320 | 480>(480)
  const help = useHelpLevel()
  const [sizeTyped, setSizeTyped] = useState(false)
  // The handheld's screen, read from the card's files in use. Null when the card doesn't give it.
  const [screen, setScreen] = useState<{ width: number; height: number } | null | undefined>(undefined)
  useEffect(() => {
    let live = true
    void run('screen').then((result) => {
      if (!live) return
      const value = result.ok ? (result.value as { screen?: { width: number; height: number } | null }) : null
      setScreen(value?.screen ?? null)
    })
    return () => {
      live = false
    }
    // Read once when the tool opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const side = screen ? Math.max(screen.width, screen.height) : null
  const fromScreen = side !== null && (SIZES as number[]).includes(side) ? suggestPictureSide(side) : null
  // The card's screen size decides the suggestion when it is one of the two sizes here. Otherwise 480 is kept, and the reason says why.
  const sizeReason = screen === undefined
    ? ''
    : fromScreen
      ? fromScreen.reason
      : side !== null
        ? `Your handheld's screen, read from this card, is ${screen!.width} × ${screen!.height}. The sizes here are 320 and 480, so 480 is kept.`
        : suggestPictureSide(null).reason
  useEffect(() => {
    if (fromScreen && !sizeTyped) setSize(fromScreen.side as 320 | 480)
    // Only the card's size matters here; the person's pick is never replaced (sizeTyped).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fromScreen?.side])
  const [look, setLook] = useState<Look | null>(null)
  const [busy, setBusy] = useState<'looking' | 'making' | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [done, setDone] = useState<Done | null>(null)

  const find = async () => {
    setBusy('looking')
    setMessage(null)
    setDone(null)
    setLook(null)
    const result = await run('scan', { size })
    setBusy(null)
    if (!result.ok) {
      setMessage(result.reason === 'cancelled' ? 'Stopped. Nothing was changed.' : "That didn't work. Try again, and check the card is still in.")
      return
    }
    const value = result.value as Look & { problem?: string }
    if (value.problem) {
      setMessage(value.problem)
      return
    }
    setLook(value)
  }

  const make = async () => {
    if (!look) return
    setBusy('making')
    setMessage(null)
    const result = await run('apply', { planId: look.planId })
    setBusy(null)
    setLook(null)
    if (!result.ok) {
      setMessage(result.reason === 'cancelled' ? 'Stopped. Nothing was changed.' : "That didn't work. Nothing was changed.")
      return
    }
    setDone(result.value as Done)
  }

  const left = look ? look.rows.filter((r) => r.state !== 'to-shrink') : []
  const canMake = look !== null && look.batchCount > 0 && look.enoughSpace !== false

  return (
    <div className="smp">

      <fieldset className="smp-sizes">
        <legend>Largest side</legend>
        {SIZES.map((s) => (
          <label key={s} className="smp-size">
            <input type="radio" name="smp-size" value={s} checked={size === s} onChange={() => { setSize(s); setSizeTyped(true) }} disabled={busy !== null} />
            {s} pixels
          </label>
        ))}
      </fieldset>
      {help.level === 'auto' && !sizeTyped && <p className="muted small">{sizeReason}</p>}

      {message && <p role="status">{message}</p>}

      {busy === 'looking' ? (
        <p role="status">
          Looking at pictures… {progress ? `${progress.done} of ${progress.total} consoles checked` : ''}{' '}
          <button type="button" className="outline" onClick={cancel}>
            Stop
          </button>
        </p>
      ) : busy === 'making' ? (
        <p role="status">Making pictures smaller…</p>
      ) : (
        <p>
          <button type="button" className="primary" onClick={find}>
            Look at pictures
          </button>
        </p>
      )}

      {look && (
        <section className="smp-look" aria-label="What would change">
          {look.consoleProblems.map((p) => (
            <p key={p} className="smp-warn">
              {p}
            </p>
          ))}
          <p>
            {look.counts.toShrink === 0 ? `No picture is bigger than ${look.size} pixels.` : `${plural(look.counts.toShrink, 'picture')} ${look.counts.toShrink === 1 ? 'is' : 'are'} bigger than ${look.size} pixels.`}{' '}
            {`${plural(look.counts.fine, 'picture')} ${look.counts.fine === 1 ? 'is' : 'are'} already within the size.`}
          </p>
          {look.batchCount > 0 && (
            <>
              <p>
                This run makes {plural(look.batchCount, 'picture')} smaller and saves {look.aboutSaved}.
                {look.left > 0 ? ` ${plural(look.left, 'more picture')} ${look.left === 1 ? 'is' : 'are'} left for another run.` : ''}
              </p>
              <p>
                It needs about {look.needed} free on the card{look.free !== null ? `. The card has ${look.free}.` : '.'}
                {look.enoughSpace === false ? ' Free up some space first.' : ''}
              </p>
            </>
          )}
          {left.length > 0 && (
            <>
              <h3 className="smp-head">Left alone ({left.length} shown)</h3>
              <ul className="smp-list">
                {left.map((r) => (
                  <li key={r.console + '/' + r.path}>
                    <span className="smp-name">{r.name}</span>
                    <span className="smp-path">{r.path}</span>
                    <span className="smp-label">{WORDS[r.state]}</span>
                    <span className="smp-why">{r.reason}</span>
                    {r.games > 1 && <span className="smp-note">Used by {r.games} games.</span>}
                  </li>
                ))}
              </ul>
            </>
          )}
          {look.batchCount > 0 && (
            <p>
              <button type="button" className="primary" onClick={make} disabled={!canMake || busy !== null}>
                Make {plural(look.batchCount, 'picture')} smaller
              </button>
            </p>
          )}
        </section>
      )}

      {done && (
        <section className="smp-done" aria-label="Result">
          {done.status === 'done' && (
            <p role="status">
              {plural(done.files ?? 0, 'picture')} {(done.files ?? 0) === 1 ? 'is' : 'are'} smaller. {done.saved} saved. Undo takes {(done.files ?? 0) === 1 ? 'it' : 'them all'} back in History.
            </p>
          )}
          {done.status !== 'done' && done.problem && <p role="status">{done.problem}</p>}
          {done.skipped && done.skipped.length > 0 && (
            <>
              <h3 className="smp-head">Left alone after all ({done.skipped.length})</h3>
              <ul className="smp-list">
                {done.skipped.map((s) => (
                  <li key={s.path}>
                    <span className="smp-path">{s.path}</span>
                    <span className="smp-why">{s.reason}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      )}
    </div>
  )
}

export const tool: ToolScreen = {
  id: 'shrink-pictures',
  title: 'Make pictures smaller',
  summary: 'Makes pictures already on the card smaller when they are bigger than 320 or 480 pixels. Names and types stay the same. Damaged pictures are listed and left alone. One Undo takes everything back.',
  group: 'Pictures and sound',
  Screen
}
