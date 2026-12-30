import { NOT_THIS_CARD } from '../../../../core/card-messages'
import { useRef, useState } from 'react'
import type { ApplyOutcome } from '../../../../core/types'
import { fileCount, formatSize } from '../../format'
import type { ToolScreen, ToolScreenProps } from '../index'
import './tool.css'

type Kind = 'scroll' | 'back' | 'launch' | 'open' | 'other'
type Status = 'ok' | 'missing' | 'not-wav' | 'unresolved'

interface Sound {
  id: number
  theme: string
  label: string
  kind: Kind
  path: string | null
  bytes: number
  status: Status
  reason: string | null
  alsoUsedBy: string[]
}

interface ThemeSounds {
  theme: string
  state: 'ok' | 'unreadable'
  sounds: Sound[]
  notes: string[]
}

interface Listing {
  state: 'ok' | 'no-themes' | 'refused'
  themes: ThemeSounds[]
  message: string | null
}

interface Prepared {
  ok: boolean
  planId?: string
  theme?: string
  label?: string
  name?: string
  bytes?: number
  currentBytes?: number
  reason?: string
}

const KIND_WORDS: Record<Kind, string> = {
  scroll: 'Scroll',
  back: 'Back',
  launch: 'Launch',
  open: 'Open menu or select',
  other: 'Other'
}

const MESSAGES: Record<string, string> = {
  busy: 'Something else is using the card. Wait for it to finish, then try again.',
  'card-gone': 'The card was taken out. Put it back in and try again.',
  cancelled: 'Stopped. Nothing was changed.',
  failed: "That didn't work. Try again, and check the card is still in.",
  'changed-since-preview': 'The sound changed on the card since you chose it, so nothing was changed. Look at the list again.',
  'other-card': NOT_THIS_CARD,
  'card-removed': 'The card was taken out. Put it back in and try again.',
  other: "That didn't work, so nothing was changed. Try again, and check the card is still in."
}

function Screen({ run, progress }: ToolScreenProps) {
  const [listing, setListing] = useState<Listing | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [prepared, setPrepared] = useState<Prepared | null>(null)
  const [playing, setPlaying] = useState<{ id: number; error: string | null } | null>(null)
  const audio = useRef<HTMLAudioElement | null>(null)

  const fail = (reason: string) => setMessage(MESSAGES[reason] ?? MESSAGES.failed!)

  const look = async () => {
    setBusy(true)
    setMessage(null)
    setPrepared(null)
    const result = await run('list')
    setBusy(false)
    if (!result.ok) return fail(result.reason)
    setListing(result.value as Listing)
  }

  const play = async (sound: Sound) => {
    audio.current?.pause()
    setPlaying({ id: sound.id, error: null })
    const result = await run('play', { id: sound.id })
    if (!result.ok) return setPlaying({ id: sound.id, error: MESSAGES[result.reason] ?? MESSAGES.failed! })
    const value = result.value as { ok: boolean; dataUrl?: string; reason?: string }
    if (!value.ok || !value.dataUrl) return setPlaying({ id: sound.id, error: value.reason ?? "This sound won't play." })
    const player = new Audio(value.dataUrl)
    audio.current = player
    player.onerror = () => setPlaying({ id: sound.id, error: "This sound won't play. It may be damaged." })
    player.play().catch(() => setPlaying({ id: sound.id, error: "This sound won't play. It may be damaged." }))
  }

  const choose = async (action: 'chooseFile' | 'silence', sound: Sound) => {
    setBusy(true)
    setMessage(null)
    setPrepared(null)
    const result = await run(action, { id: sound.id })
    setBusy(false)
    if (!result.ok) return fail(result.reason)
    const value = result.value as Prepared
    if (!value.ok) return setMessage(value.reason ?? MESSAGES.failed!)
    setPrepared(value)
  }

  const replace = async () => {
    if (!prepared?.planId) return
    setBusy(true)
    const result = await run('replace', { planId: prepared.planId })
    setBusy(false)
    if (!result.ok) return fail(result.reason)
    const outcome = result.value as ApplyOutcome
    setPrepared(null)
    if (outcome.status === 'done') setMessage('Replaced. The first copy of the original is kept, and Restore theme sounds puts it back.')
    else if (outcome.status === 'interrupted') setMessage('The sound was changed, but the record was not finished. Open History before you do anything else.')
    else setMessage(MESSAGES[outcome.reason] ?? MESSAGES.other!)
    await look()
  }

  const restore = async () => {
    setBusy(true)
    setMessage(null)
    const result = await run('restore')
    setBusy(false)
    if (!result.ok) return fail(result.reason)
    const value = result.value as { undone: number; left: string[]; nothing: boolean }
    if (value.nothing) setMessage('No theme sound has been replaced from here yet.')
    else if (value.left.length > 0) setMessage(`Put back ${fileCount(value.undone)}. These could not be put back, so they were left alone: ${value.left.join(', ')}.`)
    else setMessage(`Put back ${fileCount(value.undone)}. The original sounds are as they were.`)
    await look()
  }

  return (
    <>
      {message && <p role="status">{message}</p>}
      {busy && <p className="muted">Working. Nothing else can change the card until this finishes.</p>}
      {progress && busy && <p className="muted small">{Math.round((progress.done / Math.max(progress.total, 1)) * 100)}% done</p>}

      <section className="theme-sounds-howto">
        <h3>What this changes</h3>
        <p className="muted">
          Each theme names its menu sounds in its theme file. This replaces the sound file itself and keeps the theme file as it is.
          Only plain .wav files are accepted. A theme you did not pick here may still use the sound you change, so check the list.
        </p>
      </section>

      {!listing && (
        <button type="button" className="primary" onClick={look} disabled={busy}>
          Look at the menu sounds
        </button>
      )}

      {listing && (
        <>
          {listing.message && <p className="muted">{listing.message}</p>}
          {listing.themes.length === 0 && listing.state === 'ok' && <p className="muted">No themes were found.</p>}

          {listing.themes.map((theme) => (
            <section key={theme.theme} className="theme-sounds-theme">
              <h3>{theme.theme}</h3>
              {theme.notes.map((note) => (
                <p key={note} className="muted small">
                  {note}
                </p>
              ))}
              {theme.sounds.length > 0 && (
                <ul className="rows theme-sounds-list">
                  {theme.sounds.map((sound) => (
                    <li key={sound.id}>
                      <span className="theme-sounds-what">
                        <span className="row-name">{sound.label}</span>
                        <span className="block small muted">
                          {KIND_WORDS[sound.kind]}
                          {sound.path && ` · ${sound.path}`}
                          {sound.bytes > 0 && ` · ${formatSize(sound.bytes)}`}
                        </span>
                        {sound.reason && <span className="block small theme-sounds-warn">{sound.reason}</span>}
                        {sound.alsoUsedBy.length > 0 && (
                          <span className="block small muted">Also used by: {sound.alsoUsedBy.join(', ')}. Replacing it changes all of them.</span>
                        )}
                      </span>
                      <span className="inline-actions">
                        {sound.status === 'ok' && (
                          <>
                            <button type="button" className="link" onClick={() => play(sound)} disabled={busy}>
                              Play
                            </button>
                            <button type="button" className="link" onClick={() => choose('chooseFile', sound)} disabled={busy}>
                              Replace
                            </button>
                            <button type="button" className="link" onClick={() => choose('silence', sound)} disabled={busy}>
                              Silence
                            </button>
                          </>
                        )}
                      </span>
                      {playing?.id === sound.id && playing.error && <span className="block small theme-sounds-warn">{playing.error}</span>}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ))}

          {prepared && (
            <div className="confirm">
              {prepared.ok ? (
                <>
                  <p>
                    Replace {prepared.label} in {prepared.theme} with {prepared.name}?
                  </p>
                  <p className="muted small">
                    The original ({formatSize(prepared.currentBytes ?? 0)}) is kept on the card. Nothing else in the theme changes.
                  </p>
                  <button type="button" className="primary" onClick={replace} disabled={busy}>
                    Replace the sound
                  </button>
                </>
              ) : (
                <p>{prepared.reason}</p>
              )}
            </div>
          )}

          <h3 className="theme-sounds-restore-head">Put the originals back</h3>
          <p className="muted small">Restores every sound this tool replaced, newest first. Each one is checked before it is put back.</p>
          <button type="button" className="outline" onClick={restore} disabled={busy}>
            Restore theme sounds
          </button>
        </>
      )}
    </>
  )
}

export const tool: ToolScreen = {
  id: 'theme-sounds',
  title: 'Menu sounds',
  summary: 'Hear, replace or silence the sounds the handheld menu makes when you scroll, select and go back.',
  group: 'Pictures and sound',
  Screen
}
