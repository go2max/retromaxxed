import { NOT_THIS_CARD } from '../../../../core/card-messages'
import { useState } from 'react'
import type { ToolResult } from '../../../../core/tool-types'
import type { ApplyOutcome } from '../../../../core/types'
import { fileCount, formatSize } from '../../format'
import type { ToolScreen, ToolScreenProps } from '../index'
import './tool.css'

interface ThemeItem {
  id: number
  name: string
  status: 'ok' | 'empty' | 'link' | 'has-links' | 'unreadable' | 'too-many-files'
  files: number
  bytes: number
  picture: boolean
  notes: string[]
}

interface ConsoleItem {
  id: number
  name: string
  videos: number
  bytes: number
  status: 'ok' | 'none' | 'unreadable' | 'no-gamelist' | 'bad-gamelist' | 'too-many'
  notes: string[]
}

type HelperState = 'not-installed' | 'waiting' | 'ready' | 'outdated'

interface Scan {
  /** The handheld app on the card. Only "ready" means a choice takes effect at the next start. */
  helper: HelperState
  themes: ThemeItem[]
  /** The theme the handheld is set to use at its next start, or null for the menu's own. */
  chosen: string | null
  /** False when the card's settings could not be read, so the chosen theme is unknown. */
  chosenKnown: boolean
  inUse: string | null
  inUseKnown: boolean
  inUseNote: string
  themeNotes: string[]
  consoles: ConsoleItem[]
}

interface Looked {
  planId: string
  name: string
  files: number
  bytes: number
  macSkipped: number
  warnings: string[]
  notes: string[]
}

interface InstallPreview {
  planId: string
  blocked: string | null
  name: string
  files: number
  bytes: number
  neededBytes: number
  freeBytes: number | null
  sameName: boolean
  signature: string
}

interface Preview {
  kind: 'theme' | 'videos'
  id: number
  planId: string | null
  askFirst: boolean
  files: number
  bytes: number
  skipped: string[]
}

const MESSAGES: Record<string, string> = {
  busy: 'Something else is using the card. Wait for it to finish, then try again.',
  'card-gone': 'The card was taken out. Put it back in and try again.',
  cancelled: 'Stopped. Nothing was moved.',
  failed: "That didn't work. Try again, and check the card is still in.",
  'changed-since-preview': 'Something changed on the card since the preview, so nothing was moved. Look again.',
  'other-card': NOT_THIS_CARD,
  'read-only': 'The card is read-only, so nothing was moved.',
  other: "That didn't work, so nothing was moved. Try again, and check the card is still in."
}

const THEME_STATUS: Record<ThemeItem['status'], string> = {
  ok: '',
  empty: 'No files',
  link: 'Link, not followed',
  'has-links': 'Holds links, cannot be set aside',
  unreadable: 'Part could not be read',
  'too-many-files': 'Too big to count in full'
}

const CONSOLE_STATUS: Record<ConsoleItem['status'], string> = {
  ok: '',
  none: 'No videos',
  unreadable: 'Folder could not be read, left alone',
  'no-gamelist': 'Game list missing, left alone',
  'bad-gamelist': 'Game list does not read cleanly, left alone',
  'too-many': 'Too many to check, left alone'
}

/** What follows a theme choice, by the handheld app's state. Only "ready" says the choice applies at the next start. */
const HELPER_SENTENCE: Record<HelperState, string> = {
  ready: 'It will be used the next time the handheld starts.',
  waiting: 'Open the handheld app once on the handheld first, so the choice takes effect.',
  outdated: 'Update the handheld app on the handheld first, so the choice takes effect.',
  'not-installed': 'Add the handheld app first, so the choice takes effect.'
}

/** Words for a theme change. Only a change that was made says so. */
function themeChangeMessage(result: ToolResult, done: string): string {
  if (!result.ok) return MESSAGES[result.reason] ?? MESSAGES.failed!
  const value = result.value as { status?: string; reason?: string }
  if (value.status === 'done') return done
  if (value.status === 'refused' && value.reason) return value.reason
  if (value.status === 'changed') return MESSAGES['changed-since-preview']!
  return MESSAGES[value.reason ?? 'other'] ?? MESSAGES.other!
}

function videoCount(count: number): string {
  return count === 1 ? '1 video' : `${count.toLocaleString()} videos`
}

function Screen({ run, cancel, progress }: ToolScreenProps) {
  const [stage, setStage] = useState<'start' | 'looking' | 'listed' | 'working' | 'done'>('start')
  const [scan, setScan] = useState<Scan | null>(null)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [appAsk, setAppAsk] = useState<'ask' | 'hidden'>('ask')
  const [looked, setLooked] = useState<Looked | null>(null)
  const [nameText, setNameText] = useState('')
  const [installPreview, setInstallPreview] = useState<InstallPreview | null>(null)
  const [installing, setInstalling] = useState(false)

  const look = async () => {
    setStage('looking')
    setMessage(null)
    setPreview(null)
    const result = await run('scan')
    if (!result.ok) {
      setStage('start')
      setMessage(MESSAGES[result.reason] ?? MESSAGES.failed!)
      return
    }
    setScan(result.value as Scan)
    setStage('listed')
  }

  const askPreview = async (kind: Preview['kind'], id: number, confirmed = false) => {
    setMessage(null)
    const action = kind === 'theme' ? 'previewTheme' : 'previewVideos'
    const result = await run(action, kind === 'theme' ? { id, confirmed } : { id })
    if (!result.ok) {
      setMessage(MESSAGES[result.reason] ?? MESSAGES.failed!)
      return
    }
    const value = result.value as Omit<Preview, 'kind' | 'id'>
    setPreview({ kind, id, ...value })
  }

  const move = async () => {
    if (!preview?.planId) return
    setStage('working')
    const action = preview.kind === 'theme' ? 'moveTheme' : 'moveVideos'
    const result = await run(action, { planId: preview.planId })
    setPreview(null)
    setScan(null)
    setStage('done')
    if (!result.ok) {
      setMessage(MESSAGES[result.reason] ?? MESSAGES.failed!)
      return
    }
    const outcome = result.value as ApplyOutcome
    if (outcome.status === 'done') setMessage('Set aside. History can put everything back.')
    else if (outcome.status === 'interrupted')
      setMessage('Some files were set aside, but not all could be put back yet. Open History to finish putting them back.')
    else setMessage(MESSAGES[outcome.reason] ?? MESSAGES.other!)
  }

  const busy = stage === 'looking' || stage === 'working' || installing

  const useTheme = async (theme: ThemeItem) => {
    setMessage(null)
    const result = await run('useTheme', { id: theme.id })
    await look()
    setMessage(themeChangeMessage(result, `${theme.name} is saved.`))
  }

  const useMenuTheme = async () => {
    setMessage(null)
    const result = await run('useMenuTheme')
    await look()
    setMessage(themeChangeMessage(result, "The handheld will use the menu's own theme."))
  }

  const chooseTheme = async (action: 'chooseThemeZip' | 'chooseThemeFolder') => {
    setMessage(null)
    setLooked(null)
    setInstallPreview(null)
    const result = await run(action)
    if (!result.ok) {
      setMessage(MESSAGES[result.reason] ?? MESSAGES.failed!)
      return
    }
    const value = result.value as { status: string; reason?: string } & Partial<Looked>
    if (value.status === 'cancelled') return
    if (value.status === 'refused') {
      setMessage(value.reason ?? MESSAGES.other!)
      return
    }
    setLooked(value as Looked)
    setNameText(value.name ?? '')
  }

  const checkName = async () => {
    if (!looked) return
    setMessage(null)
    setInstallPreview(null)
    const result = await run('previewThemeInstall', { planId: looked.planId, name: nameText })
    if (!result.ok) {
      setMessage(MESSAGES[result.reason] ?? MESSAGES.failed!)
      return
    }
    const value = result.value as { status: string; reason?: string } & Partial<InstallPreview>
    if (value.status === 'refused') {
      setMessage(value.reason ?? MESSAGES.other!)
      return
    }
    setInstallPreview(value as InstallPreview)
  }

  const addTheme = async () => {
    if (!looked || !installPreview || installPreview.blocked) return
    setMessage(null)
    setInstalling(true)
    const result = await run('installThemeFiles', { planId: looked.planId, signature: installPreview.signature })
    setInstalling(false)
    setLooked(null)
    setInstallPreview(null)
    if (!result.ok) {
      setMessage(MESSAGES[result.reason] ?? MESSAGES.failed!)
      return
    }
    const value = result.value as { status: string; message?: string }
    const helper = scan?.helper
    await look()
    // The list shows "Use on handheld" only once the handheld app is on the card, so say what comes next.
    const next =
      helper === 'not-installed' ? ' Add the handheld app above first, then use it on the handheld.' : ' Use it on the handheld from the list above.'
    setMessage((value.message ?? MESSAGES.other!) + (value.status === 'done' ? next : ''))
  }

  const cancelInstall = () => {
    setLooked(null)
    setInstallPreview(null)
    setMessage(null)
  }

  const addApp = async () => {
    setMessage(null)
    const result = await run('addHandheld')
    await look()
    setMessage(themeChangeMessage(result, 'The handheld app is on the card. Open it once on the handheld to start.'))
  }

  return (
    <>
      {message && <p role="status">{message}</p>}

      {stage === 'start' && (
        <button type="button" className="primary" onClick={look}>
          Look at themes and video previews
        </button>
      )}
      {stage === 'looking' && (
        <p className="muted">Looking through the card. Nothing is changed.</p>
      )}
      {stage === 'working' && (
        <div className="backup-progress">
          {progress ? (
            <progress max={progress.total || 1} value={progress.done} aria-label="Setting files aside" />
          ) : (
            <progress aria-label="Setting files aside" />
          )}
          <p className="muted small">Setting files aside…</p>
        </div>
      )}

      {scan && (stage === 'listed' || stage === 'done') && (
        <>
          <section className="theme-section">
            <h2>Themes</h2>
            <p className="muted small">{scan.inUseNote}</p>
            {scan.helper === 'not-installed' && appAsk === 'ask' && (
              <section className="clock-match" aria-label="Add the handheld app">
                <p>
                  Choosing a theme needs our small handheld app on the card. It is free and open source, and you can remove it at any time.
                  Do you want to add it?
                </p>
                <p className="clock-match-buttons">
                  <button type="button" className="primary" disabled={busy} onClick={addApp}>
                    Yes, add it
                  </button>{' '}
                  <button type="button" className="outline" onClick={() => void window.studio.openHandheldSource()}>
                    See it on GitHub
                  </button>{' '}
                  <button type="button" className="outline" onClick={() => setAppAsk('hidden')}>
                    Not now
                  </button>
                </p>
              </section>
            )}
            {scan.helper !== 'ready' && scan.helper !== 'not-installed' && (
              <p className="muted small">{HELPER_SENTENCE[scan.helper]}</p>
            )}
            {!scan.chosenKnown ? (
              <p className="muted small">The card's settings can't be read, so the theme the handheld uses can't be shown.</p>
            ) : scan.chosen ? (
              <p>
                {scan.helper === 'ready' ? 'The handheld is set to use' : 'Saved to use'} <strong>{scan.chosen}</strong>
                {scan.helper === 'ready' ? ' the next time it starts.' : '.'}{' '}
                <button type="button" className="link" disabled={busy} onClick={useMenuTheme}>
                  Use the menu's own theme
                </button>
              </p>
            ) : (
              <p className="muted small">The handheld uses the menu's own theme. Pick one below to change it.</p>
            )}
            <p className="muted small">A theme is used only when it is on the card with a readable theme.xml. Otherwise the menu keeps its own.</p>
            {!scan.inUseKnown && <p className="theme-warning">Check the menu before you set a theme aside.</p>}
            {scan.themes.length === 0 ? (
              <p>No themes were found.</p>
            ) : (
              <ul className="rows theme-list">
                {scan.themes.map((theme) => (
                  <li key={theme.id}>
                    <div>
                      <span className="row-name">{theme.name}</span>
                      <span className="muted small block">
                        {theme.status === 'link' || theme.status === 'empty' || theme.status === 'has-links'
                          ? THEME_STATUS[theme.status]
                          : `${fileCount(theme.files)}${theme.status === 'ok' ? '' : ' or more'}${theme.picture ? '' : ' · no picture'}`}
                        {theme.status !== 'ok' && theme.status !== 'empty' && theme.status !== 'link' && theme.status !== 'has-links'
                          ? ` · ${THEME_STATUS[theme.status]}`
                          : ''}
                      </span>
                      {theme.notes.map((note) => (
                        <span key={note} className="muted small block">
                          {note}
                        </span>
                      ))}
                    </div>
                    <span className="muted figure">
                      {theme.status === 'ok' || theme.status === 'unreadable' || theme.status === 'too-many-files'
                        ? formatSize(theme.bytes)
                        : ''}
                    </span>
                    {theme.status === 'ok' && scan.helper !== 'not-installed' && theme.name !== scan.chosen && (
                      <button type="button" className="link" disabled={busy} onClick={() => useTheme(theme)}>
                        Use on handheld
                      </button>
                    )}
                    {theme.status === 'ok' && scan.themes.length > 1 && (
                    <button
                      type="button"
                      className="link"
                      disabled={busy}
                      onClick={() => askPreview('theme', theme.id)}
                    >
                      Set aside
                    </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {scan.themeNotes.map((note) => (
              <p key={note} className="muted small">
                {note}
              </p>
            ))}
          </section>

          <section className="theme-section">
            <h2>Add a theme from this computer</h2>
            <p className="muted small">
              Use a theme zip or folder you already have. Nothing is downloaded. The theme goes in the themes folder on the card,
              under its own name, and never replaces one that is there. History can undo exactly what was added.
            </p>
            <p className="muted small">
              A theme made for another screen or menu can look wrong on the handheld. Test it at 640 x 480 and at 1080p.
            </p>
            {!looked && !installing && (
              <div className="theme-add-buttons">
                <button type="button" className="link" disabled={busy} onClick={() => chooseTheme('chooseThemeZip')}>
                  Choose a theme zip
                </button>
                <button type="button" className="link" disabled={busy} onClick={() => chooseTheme('chooseThemeFolder')}>
                  Choose a theme folder
                </button>
              </div>
            )}
            {looked && !installing && (
              <div className="theme-add-check">
                <p>
                  {looked.name}: {fileCount(looked.files)}, {formatSize(looked.bytes)}.
                </p>
                {looked.notes.map((note) => (
                  <p key={note} className="muted small">
                    {note}
                  </p>
                ))}
                {looked.warnings.map((warning) => (
                  <p key={warning} className="theme-warning">
                    {warning}
                  </p>
                ))}
                <label className="theme-name">
                  <span className="muted small">Name on the card</span>
                  <input
                    type="text"
                    value={nameText}
                    maxLength={80}
                    onChange={(event) => {
                      setNameText(event.target.value)
                      setInstallPreview(null)
                    }}
                  />
                </label>
                <div className="theme-add-buttons">
                  <button type="button" className="link" disabled={busy} onClick={checkName}>
                    Check name
                  </button>
                  <button type="button" className="link" onClick={cancelInstall}>
                    Cancel
                  </button>
                </div>
                {installPreview && (
                  <div className="theme-add-preview">
                    {installPreview.blocked ? (
                      <p className="theme-warning">{installPreview.blocked}</p>
                    ) : (
                      <>
                        <p>
                          It will be added to themes/{installPreview.name} on the card: {fileCount(installPreview.files)},{' '}
                          {formatSize(installPreview.bytes)}.
                        </p>
                        <p className="muted small">The card has room for it. Undo in History removes exactly these files.</p>
                        <button type="button" className="primary" disabled={busy} onClick={addTheme}>
                          Add theme
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>
            )}
            {installing && (
              <div className="backup-progress">
                {progress ? (
                  <progress max={progress.total || 1} value={progress.done} aria-label="Adding the theme" />
                ) : (
                  <progress aria-label="Adding the theme" />
                )}
                <p className="muted small">Adding the theme. Nothing else is changed.</p>
              </div>
            )}
          </section>

          <section className="theme-section">
            <h2>Video previews by console</h2>
            <p className="muted small">
              Videos are the short clips the menu plays on a game's page. Setting them aside also removes their entries from
              the game list. Nothing is deleted.
            </p>
            {scan.consoles.length === 0 ? (
              <p>No consoles with video previews were found.</p>
            ) : (
              <ul className="rows theme-list">
                {scan.consoles.map((c) => (
                  <li key={c.id}>
                    <div>
                      <span className="row-name">{c.name}</span>
                      <span className="muted small block">
                        {c.videos === 0 ? 'No videos' : videoCount(c.videos)}
                        {c.status !== 'ok' && c.status !== 'none' ? ` · ${CONSOLE_STATUS[c.status]}` : ''}
                      </span>
                      {c.notes.map((note) => (
                        <span key={note} className="muted small block">
                          {note}
                        </span>
                      ))}
                    </div>
                    <span className="muted figure">{c.videos > 0 ? formatSize(c.bytes) : ''}</span>
                    {c.status === 'ok' && (
                    <button
                      type="button"
                      className="link"
                      disabled={busy}
                      onClick={() => askPreview('videos', c.id)}
                    >
                      Set aside
                    </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>

          {preview && (
            <div className="confirm">
              {preview.askFirst ? (
                <>
                  <p>Is this theme not the one the menu uses?</p>
                  <div className="inline-actions">
                    <button type="button" className="primary" onClick={() => askPreview('theme', preview.id, true)}>
                      Yes, set it aside
                    </button>
                    <button type="button" className="outline" onClick={() => setPreview(null)}>
                      Cancel
                    </button>
                  </div>
                </>
              ) : preview.planId ? (
                <>
                  <p>
                    Set aside {fileCount(preview.files)}, {formatSize(preview.bytes)}?
                  </p>
                  <p className="muted small">They are moved into the card's holding folder. History can put them back.</p>
                  <div className="inline-actions">
                    <button type="button" className="primary" onClick={move}>
                      Set aside these
                    </button>
                    <button type="button" className="outline" onClick={() => setPreview(null)}>
                      Cancel
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <p>Nothing can be set aside from this choice.</p>
                  <button type="button" className="outline" onClick={() => setPreview(null)}>
                    Back
                  </button>
                </>
              )}
              {preview.skipped.map((text) => (
                <p key={text} className="muted small">
                  {text}
                </p>
              ))}
            </div>
          )}
        </>
      )}

      {stage === 'looking' && (
        <p>
          <button type="button" className="link" onClick={cancel}>
            Stop
          </button>
        </p>
      )}
      {stage === 'done' && (
        <p>
          <button type="button" className="outline" onClick={look}>
            Look again
          </button>
        </p>
      )}
    </>
  )
}

export const tool: ToolScreen = {
  id: 'theme-video',
  title: 'Themes and video previews',
  summary: 'Shows the themes and video previews on the card, with their sizes, and sets the ones you choose aside. History can put them back.',
  group: 'Pictures and sound',
  Screen
}
