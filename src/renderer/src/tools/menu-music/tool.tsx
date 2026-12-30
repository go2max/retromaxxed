import { NOT_THIS_CARD } from '../../../../core/card-messages'
import { useRef, useState, type DragEvent } from 'react'
import type { ApplyOutcome } from '../../../../core/types'
import { fileCount, formatSize } from '../../format'
import type { ToolScreen, ToolScreenProps } from '../index'
import './tool.css'

interface Track {
  id: number
  name: string
  bytes: number
  status: 'ok' | 'wont-load' | 'not-music-type'
  reason: string | null
}

interface Listing {
  state: 'ok' | 'no-folder' | 'unreadable' | 'refused'
  tracks: Track[]
  totalBytes: number
  notUsed: number
  cut: boolean
  message: string | null
}

interface Prepared {
  planId: string | null
  files: { name: string; bytes: number }[]
  bytes: number
  skipped: { name: string; reason: string }[]
}

interface RemovePreview {
  planId: string | null
  files: number
  bytes: number
  skipped: string[]
}

type ConsoleState = 'own' | 'theme' | 'shared' | 'none' | 'unknown'

interface ConsoleRow {
  id: number
  name: string
  folder: string
  theme: string | null
  state: ConsoleState
  message: string
  themeMusic: number | null
  sharedPlaying: number
  ownTracks: Track[]
}

interface Consoles {
  state: 'ok' | 'refused' | 'unreadable'
  message: string | null
  rows: ConsoleRow[]
}

const STATE_LABEL: Record<ConsoleState, string> = {
  own: 'Plays its own music',
  theme: 'Plays music from its theme',
  shared: 'Plays from the shared list',
  none: 'No music',
  unknown: 'Not known'
}

const MESSAGES: Record<string, string> = {
  busy: 'Something else is using the card. Wait for it to finish, then try again.',
  'card-gone': 'The card was taken out. Put it back in and try again.',
  cancelled: 'Stopped. Nothing was changed.',
  failed: "That didn't work. Try again, and check the card is still in.",
  'changed-since-preview': 'Something changed on the card since the preview, so nothing was changed. Look again.',
  'other-card': NOT_THIS_CARD,
  'read-only': 'The card is read-only, so nothing was changed.',
  'card-removed': 'The card was taken out. Put it back in and try again.',
  other: "That didn't work, so nothing was changed. Try again, and check the card is still in."
}

const MUSIC_TYPES = ['.mp3', '.ogg']

function Screen({ run, cancel, progress }: ToolScreenProps) {
  const [listing, setListing] = useState<Listing | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [chosen, setChosen] = useState<Set<number>>(new Set())
  const [prepared, setPrepared] = useState<Prepared | null>(null)
  const [removal, setRemoval] = useState<RemovePreview | null>(null)
  const [playing, setPlaying] = useState<{ id: number; error: string | null } | null>(null)
  const [consoles, setConsoles] = useState<Consoles | null>(null)
  const [consoleChosen, setConsoleChosen] = useState<Set<string>>(new Set())
  /** Where a new add goes: "shared" or the number of a console row. */
  const [target, setTarget] = useState('shared')
  /** The card's setting: "true", "false", null (the card doesn't ask), or undefined before it is read. */
  const [systemValue, setSystemValue] = useState<string | null | undefined>(undefined)
  const [systemHelper, setSystemHelper] = useState<string>('')
  /** What the setting was before the last change, so it can be given back. */
  const [systemBefore, setSystemBefore] = useState<{ value: string | null } | null>(null)
  const [dragging, setDragging] = useState(false)
  const audio = useRef<HTMLAudioElement | null>(null)

  const fail = (reason: string) => setMessage(MESSAGES[reason] ?? MESSAGES.failed!)

  const look = async () => {
    setBusy(true)
    setMessage(null)
    setPrepared(null)
    setRemoval(null)
    setChosen(new Set())
    setConsoleChosen(new Set())
    const result = await run('list')
    const consoleResult = await run('consoles')
    setBusy(false)
    if (!result.ok) return fail(result.reason)
    setListing(result.value as Listing)
    if (consoleResult.ok) setConsoles(consoleResult.value as Consoles)
    else fail(consoleResult.reason)
    const systemResult = await run('systemMusic')
    if (systemResult.ok) {
      const value = systemResult.value as { helper: string; value: string | null }
      setSystemValue(value.value)
      setSystemHelper(value.helper)
    }
  }

  /** Sets the handheld setting on the card, or gives back the old value (null removes the card's line). */
  const setSystem = async (value: string | null) => {
    setBusy(true)
    setMessage(null)
    const previous = systemValue ?? null
    const result = await run('setSystemMusic', { value })
    setBusy(false)
    if (!result.ok) return fail(result.reason)
    const outcome = result.value as { status: string; reason?: string }
    if (outcome.status === 'done' || outcome.status === 'changed') {
      setSystemBefore({ value: previous })
      setSystemValue(value)
      setMessage(
        value === null
          ? 'The card no longer asks for this. The handheld goes back to the value it had before. It applies this at its next start.'
          : 'Saved on the card. The handheld applies it at its next start.'
      )
    } else if (outcome.reason === 'not-supported') {
      setMessage('Install the handheld helper first, on the Handheld tab. Nothing was changed.')
    } else {
      fail(outcome.reason ?? 'other')
    }
  }

  /** The add's destination, sent as a console number only. The shared list sends nothing extra. */
  const targetArgs = () => (target === 'shared' ? {} : { consoleId: Number(target) })

  const previewConsoleRemove = async (row: ConsoleRow) => {
    const ids = row.ownTracks.filter((t) => consoleChosen.has(`${row.id}:${t.id}`)).map((t) => t.id)
    setBusy(true)
    setMessage(null)
    const result = await run('previewConsoleRemove', { consoleId: row.id, ids })
    setBusy(false)
    if (!result.ok) return fail(result.reason)
    setRemoval(result.value as RemovePreview)
  }

  const play = async (track: Track) => {
    audio.current?.pause()
    setPlaying({ id: track.id, error: null })
    const result = await run('play', { id: track.id })
    if (!result.ok) return setPlaying({ id: track.id, error: MESSAGES[result.reason] ?? MESSAGES.failed! })
    const value = result.value as { ok: boolean; dataUrl?: string; reason?: string }
    if (!value.ok || !value.dataUrl) return setPlaying({ id: track.id, error: value.reason ?? "This track won't play." })
    const player = new Audio(value.dataUrl)
    audio.current = player
    player.onerror = () => setPlaying({ id: track.id, error: "This track won't play. It may be damaged." })
    player.play().catch(() => setPlaying({ id: track.id, error: "This track won't play. It may be damaged." }))
  }

  const prepare = async (action: 'chooseFiles' | 'dropped', args?: unknown) => {
    setBusy(true)
    setMessage(null)
    setRemoval(null)
    const result = await run(action, { ...(args as object | undefined), ...targetArgs() })
    setBusy(false)
    if (!result.ok) return fail(result.reason)
    setPrepared(result.value as Prepared)
  }

  const onDrop = async (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    setDragging(false)
    const dropped = Array.from(event.dataTransfer.files)
    const files = []
    for (const file of dropped) {
      const lower = file.name.toLowerCase()
      if (!MUSIC_TYPES.some((ext) => lower.endsWith(ext))) {
        files.push({ name: file.name, data: new Uint8Array(0) })
        continue
      }
      files.push({ name: file.name, data: new Uint8Array(await file.arrayBuffer()) })
    }
    if (files.length === 0) return
    await prepare('dropped', { files })
  }

  const add = async () => {
    if (!prepared?.planId) return
    setBusy(true)
    const result = await run('add', { planId: prepared.planId })
    setBusy(false)
    if (!result.ok) return fail(result.reason)
    const outcome = result.value as ApplyOutcome
    setPrepared(null)
    if (outcome.status === 'done') setMessage(`Added ${fileCount(outcome.files)}. History can take them back.`)
    else if (outcome.status === 'interrupted') setMessage('Some tracks were added, but not all could be taken back yet. Open History to finish.')
    else setMessage(MESSAGES[outcome.reason] ?? MESSAGES.other!)
    await look()
  }

  const previewRemove = async () => {
    setBusy(true)
    setMessage(null)
    const result = await run('previewRemove', { ids: [...chosen] })
    setBusy(false)
    if (!result.ok) return fail(result.reason)
    setRemoval(result.value as RemovePreview)
  }

  const remove = async () => {
    if (!removal?.planId) return
    setBusy(true)
    const result = await run('remove', { planId: removal.planId })
    setBusy(false)
    if (!result.ok) return fail(result.reason)
    const outcome = result.value as ApplyOutcome
    setRemoval(null)
    if (outcome.status === 'done') setMessage(`Set aside ${fileCount(outcome.files)}. History can put them back.`)
    else if (outcome.status === 'interrupted') setMessage('Some tracks were set aside, but not all could be put back yet. Open History to finish.')
    else setMessage(MESSAGES[outcome.reason] ?? MESSAGES.other!)
    await look()
  }

  const toggle = (id: number, on: boolean) => {
    setChosen((current) => {
      const next = new Set(current)
      if (on) next.add(id)
      else next.delete(id)
      return next
    })
    setRemoval(null)
  }

  const chosenBytes = listing ? listing.tracks.filter((t) => chosen.has(t.id)).reduce((sum, t) => sum + t.bytes, 0) : 0

  return (
    <>
      {message && <p role="status">{message}</p>}
      {busy && <p className="muted">Working. Nothing else can change the card until this finishes.</p>}
      {progress && busy && <p className="muted small">{Math.round((progress.done / Math.max(progress.total, 1)) * 100)}% done</p>}

      <section className="menu-music-howto">
        <h3>How to hear it on the handheld</h3>
        <ol className="muted">
          <li>Press START, then open Sound Settings.</li>
          <li>Turn on Frontend Music.</li>
          <li>If your theme has its own music, the theme's music may play instead.</li>
        </ol>
      </section>

      {!listing && (
        <button type="button" className="primary" onClick={look} disabled={busy}>
          Look at the menu music
        </button>
      )}

      {listing && (
        <>
          {listing.message && <p className="muted">{listing.message}</p>}
          {listing.state === 'ok' && (
            <p>
              {fileCount(listing.tracks.length)} in the bgmusic folder, using {formatSize(listing.totalBytes)}.
              {listing.notUsed > 0 && ` ${listing.notUsed.toLocaleString()} folder${listing.notUsed === 1 ? '' : 's'} or link${listing.notUsed === 1 ? '' : 's'} not used.`}
            </p>
          )}
          {listing.cut && <p className="muted small">The list is cut short.</p>}

          {listing.tracks.length > 0 && (
            <ul className="rows menu-music-list">
              {listing.tracks.map((track) => (
                <li key={track.id}>
                  <label className="menu-music-pick">
                    <input
                      type="checkbox"
                      checked={chosen.has(track.id)}
                      disabled={busy}
                      onChange={(event) => toggle(track.id, event.target.checked)}
                      aria-label={`Choose ${track.name} to set aside`}
                    />
                    <span>
                      <span className="row-name">{track.name}</span>
                      {track.reason && <span className="block small menu-music-warn">{track.reason}</span>}
                    </span>
                  </label>
                  <span className="muted figure">{formatSize(track.bytes)}</span>
                  {track.status === 'ok' && (
                    <button type="button" className="link" onClick={() => play(track)} disabled={busy}>
                      Play
                    </button>
                  )}
                  {playing?.id === track.id && playing.error && <span className="block small menu-music-warn">{playing.error}</span>}
                </li>
              ))}
            </ul>
          )}

          {listing.tracks.length > 0 && (
            <p className="inline-actions">
              <button type="button" className="link" onClick={() => setChosen(new Set(listing.tracks.map((t) => t.id)))} disabled={busy}>
                Choose all
              </button>
              <button type="button" className="link" onClick={() => setChosen(new Set())} disabled={busy}>
                Choose none
              </button>
              <button type="button" onClick={previewRemove} disabled={busy || chosen.size === 0}>
                Preview removing {fileCount(chosen.size)}
              </button>
              <span className="muted small">{formatSize(chosenBytes)} chosen</span>
            </p>
          )}

          {removal && (
            <div className="confirm">
              {removal.planId ? (
                <>
                  <p>
                    Set aside {fileCount(removal.files)}, {formatSize(removal.bytes)}?
                  </p>
                  <p className="muted small">They move to the card's holding folder. Nothing is deleted, and History can put them back.</p>
                  <button type="button" className="primary" onClick={remove} disabled={busy}>
                    Set aside
                  </button>
                </>
              ) : (
                <p>Nothing can be set aside from this choice.</p>
              )}
              {removal.skipped.map((text) => (
                <p key={text} className="muted small">
                  {text}
                </p>
              ))}
            </div>
          )}

          {consoles && (
            <section className="menu-music-consoles">
              <h3>Each console</h3>
              {consoles.message && <p className="muted small">{consoles.message}</p>}
              <div className="menu-music-setting">
                <h4>Only play system-specific music folder</h4>
                <p className="muted small">
                  With this on, the menu plays the files directly in bgmusic and the folder for the console you are on. With it off, every track in bgmusic and
                  its subfolders is one random pool. The name is from ArkOS's EmulationStation source (AudioManager.cpp); dArkOS may differ. It is in the
                  handheld's Sound Settings.
                </p>
                <p className="small">
                  {systemValue === undefined
                    ? 'Reading the card…'
                    : systemValue === null
                      ? 'The card does not ask for this, so the handheld keeps its own value. Missing means off by default.'
                      : systemValue === 'true'
                        ? 'The card asks for this to be on.'
                        : 'The card asks for this to be off.'}
                </p>
                {systemHelper === 'not-installed' && <p className="muted small">The handheld helper is not on the card yet, so this has no effect until it is.</p>}
                <p className="inline-actions">
                  <button type="button" onClick={() => setSystem('true')} disabled={busy || systemValue === 'true'}>
                    Turn on
                  </button>
                  <button type="button" onClick={() => setSystem('false')} disabled={busy || systemValue === 'false'}>
                    Turn off
                  </button>
                  <button type="button" className="link" onClick={() => setSystem(null)} disabled={busy || systemValue === null}>
                    Give back the old value
                  </button>
                  {systemBefore && (
                    <button type="button" className="link" onClick={() => setSystem(systemBefore.value)} disabled={busy}>
                      Undo the last change
                    </button>
                  )}
                </p>
              </div>
              <p className="muted small">
                The computer can't see the handheld's system or its own setting values. The rows below assume the setting is on. Not checked on a real handheld
                yet (#305).
              </p>
              {consoles.state === 'ok' && consoles.rows.length === 0 && <p className="muted">No console folders were found on the card.</p>}
              <ul className="rows">
                {consoles.rows.map((row) => (
                  <li key={row.id} className="menu-music-console">
                    <span className="row-name">{row.name}</span>
                    <span className="block small muted">{folderLine(row)}</span>
                    <span className={`block small${row.state === 'none' ? ' menu-music-warn' : ''}`}>
                      <strong>{STATE_LABEL[row.state]}.</strong> {row.message}
                    </span>
                    {row.ownTracks.length > 0 && (
                      <ul className="menu-music-own">
                        {row.ownTracks.map((track) => (
                          <li key={track.id}>
                            <label className="menu-music-pick">
                              <input
                                type="checkbox"
                                checked={consoleChosen.has(`${row.id}:${track.id}`)}
                                disabled={busy}
                                onChange={(event) =>
                                  setConsoleChosen((current) => {
                                    const next = new Set(current)
                                    if (event.target.checked) next.add(`${row.id}:${track.id}`)
                                    else next.delete(`${row.id}:${track.id}`)
                                    return next
                                  })
                                }
                                aria-label={`Choose ${track.name} in ${row.name} to set aside`}
                              />
                              <span>
                                <span className="row-name">{track.name}</span>
                                {track.reason && <span className="block small menu-music-warn">{track.reason}</span>}
                              </span>
                            </label>
                            <span className="muted figure">{formatSize(track.bytes)}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                    {row.ownTracks.length > 0 && (
                      <p className="inline-actions">
                        <button
                          type="button"
                          onClick={() => previewConsoleRemove(row)}
                          disabled={busy || row.ownTracks.every((t) => !consoleChosen.has(`${row.id}:${t.id}`))}
                        >
                          Preview removing the chosen tracks
                        </button>
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}

          <h3 className="menu-music-add-head">Add tracks</h3>
          {consoles && (
            <label className="block small">
              Add to{' '}
              <select value={target} onChange={(event) => setTarget(event.target.value)} disabled={busy}>
                <option value="shared">Shared list (plays for every console)</option>
                {consoles.rows
                  .filter((row) => row.theme !== null)
                  .map((row) => (
                    <option key={row.id} value={String(row.id)}>
                      {row.name}, folder bgmusic/{row.theme}
                    </option>
                  ))}
              </select>
            </label>
          )}
          <p className="muted small">Only .mp3 and .ogg files play as menu music. Other types are left out.</p>
          <div
            className={`menu-music-drop${dragging ? ' is-over' : ''}`}
            onDragOver={(event) => {
              event.preventDefault()
              setDragging(true)
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
          >
            <p>Drop .mp3 or .ogg files here</p>
            <button className="outline" type="button" onClick={() => prepare('chooseFiles')} disabled={busy}>
              Choose files
            </button>
          </div>

          {prepared && (
            <div className="confirm">
              {prepared.planId ? (
                <>
                  <p>
                    Add {fileCount(prepared.files.length)}, {formatSize(prepared.bytes)}?
                  </p>
                  <ul className="muted small">
                    {prepared.files.map((f) => (
                      <li key={f.name}>
                        {f.name} ({formatSize(f.bytes)})
                      </li>
                    ))}
                  </ul>
                  <button type="button" className="primary" onClick={add} disabled={busy}>
                    Add to the card
                  </button>
                </>
              ) : (
                <p>Nothing can be added from this choice.</p>
              )}
              {prepared.skipped.map((s) => (
                <p key={`${s.name}-${s.reason}`} className="muted small">
                  {s.name ? `${s.name}: ` : ''}
                  {s.reason}
                </p>
              ))}
            </div>
          )}
        </>
      )}
    </>
  )
}

/** The console's folder, shown plainly. Both names are shown when the game folder and the theme folder differ. */
function folderLine(row: ConsoleRow): string {
  if (row.theme === null) return `Game folder: ${row.folder}. Theme folder: not known.`
  if (row.theme === row.folder) return `Its folder: bgmusic/${row.theme}.`
  return `Game folder: ${row.folder}. Its folder: bgmusic/${row.theme}.`
}

export const tool: ToolScreen = {
  id: 'menu-music',
  title: 'Menu music',
  summary: 'Add, play, and remove the background music that plays in the handheld menu.',
  group: 'Pictures and sound',
  Screen
}
