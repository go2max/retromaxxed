import { useEffect, useRef, useState } from 'react'
import { SETTINGS_PARTS, settingsSignalWords, type SettingsPartId } from '../../core/settings-parts'
import { HelpLevelControl } from './help-level/HelpLevelControl'
import { ThemeChoiceControl } from './ThemeChoice'
import { SafeFilesSettings } from './safe-files/SafeFilesSettings'
import { AppUpdateLine } from './AppUpdateLine'
import { useUpdateView } from './update-store'
import { SettingsPlaceNote } from './SettingsPlaceNote'
import { INDIE_OPEN, IndieTesterSettings } from './IndieGames'

/**
 * The one Settings page, in the main area. Each part has its heading. The parts are the ones the sidebar's "Settings"
 * line and the Help links name (settings-parts.ts). Opening it does not stop a tool or a job: the card pages stay mounted.
 */
export function SettingsPage({ focus, onExit }: { focus: SettingsFocus; onExit: () => void }) {
  return (
    <section className="settings-page" aria-labelledby="settings-title">
      <h1 id="settings-title" tabIndex={-1}>
        Settings
      </h1>
      <p className="muted">These settings are kept on this computer.</p>
      <SettingsPartsList focus={focus} />
      <p>
        <button className="outline" onClick={onExit}>
          Back to the start
        </button>
      </p>
    </section>
  )
}

/** A part to bring into view: `at` is new each time, so asking for the same part again works too. */
export type SettingsFocus = { part: SettingsPartId | null; at: number }

function SettingsPartsList({ focus }: { focus: SettingsFocus }) {
  const root = useRef<HTMLDivElement>(null)
  // A Help link or a button asks for one part: it is brought into view and its heading takes the focus.
  useEffect(() => {
    if (focus.part === null) return
    const heading = root.current?.querySelector<HTMLElement>(`[data-part="${focus.part}"] h2`)
    heading?.scrollIntoView?.({ block: 'start' })
    heading?.focus()
    // Only when the request changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus.at])

  return (
    <div ref={root} className="settings-parts">
      <section className="settings-part" id="settings-how-much" data-part="how-much" aria-labelledby="settings-how-much-title">
        <h2 id="settings-how-much-title" tabIndex={-1}>
          {partHeading('how-much')}
        </h2>
        <HelpLevelControl />
      </section>

      <section className="settings-part" id="settings-colours" data-part="colours" aria-labelledby="settings-colours-title">
        <h2 id="settings-colours-title" tabIndex={-1}>
          {partHeading('colours')}
        </h2>
        <ThemeChoiceControl />
      </section>

      <section className="settings-part settings-part-safe" id="settings-safe-files" data-part="safe-files" aria-labelledby="safe-files-title">
        <SafeFilesSettings part />
      </section>

      {INDIE_OPEN && (
        <section className="settings-part" id="settings-indie" data-part="indie-tester" aria-labelledby="settings-indie-title">
          <IndieTesterSettings />
        </section>
      )}

      <section className="settings-part" id="settings-updates" data-part="updates" aria-labelledby="settings-updates-title">
        <h2 id="settings-updates-title" tabIndex={-1}>
          {partHeading('updates')}
        </h2>
        <AppUpdateLine />
      </section>

      <section className="settings-part" id="settings-about" data-part="about" aria-labelledby="settings-about-title">
        <h2 id="settings-about-title" tabIndex={-1}>
          {partHeading('about')}
        </h2>
        <AboutPart />
      </section>
    </div>
  )
}

function partHeading(id: SettingsPartId): string {
  return SETTINGS_PARTS.find((part) => part.id === id)?.heading ?? ''
}

/** Version, what the app does with cards, where settings are kept, and the project page. */
function AboutPart() {
  const [version, setVersion] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const [openFailed, setOpenFailed] = useState(false)
  const [supportFailed, setSupportFailed] = useState(false)

  useEffect(() => {
    let stopped = false
    window.studio
      .deviceContext()
      .then((c) => !stopped && setVersion(c.appVersion))
      .catch(() => !stopped && setFailed(true))
    return () => {
      stopped = true
    }
  }, [])

  return (
    <div className="about-part">
      <p>{failed ? "Couldn't read the version." : version ? `Version ${version}` : 'Reading the version…'}</p>
      <p>Always asks before changing a card.</p>
      <SettingsPlaceNote />
      <p>
        <button
          className="link"
          onClick={() => {
            setOpenFailed(false)
            window.studio.openProject().catch(() => setOpenFailed(true))
          }}
        >
          Project page
        </button>
      </p>
      {openFailed && <p role="status">Couldn't open the project page. Try again.</p>}
      <p>
        The app is free.{' '}
        <button
          className="link"
          onClick={() => {
            setSupportFailed(false)
            window.studio.openSupport().catch(() => setSupportFailed(true))
          }}
        >
          Support this project on Ko-fi
        </button>
      </p>
      {supportFailed && <p role="status">Couldn't open the Ko-fi page. Try again.</p>}
    </div>
  )
}

/**
 * The small line beside "Settings" in the sidebar: an update that is ready, or a problem Safe files has to report.
 * The update part comes at once from the main process. Safe files is read every 15 seconds. If a read fails, it says so.
 */
export function SettingsSignal() {
  const { view, readFailed } = useUpdateView()
  const [safeFilesLook, setSafeFilesLook] = useState(false)
  const [safeFilesFailed, setSafeFilesFailed] = useState(false)

  useEffect(() => {
    let stopped = false
    const read = () => {
      window.studio.safeFiles
        .status()
        .then((safe) => {
          if (stopped) return
          setSafeFilesFailed(false)
          setSafeFilesLook(safe.unreadable || safe.note !== null)
        })
        .catch(() => !stopped && setSafeFilesFailed(true))
    }
    read()
    const timer = window.setInterval(read, 15000)
    return () => {
      stopped = true
      window.clearInterval(timer)
    }
  }, [])

  const updateReady = view?.kind === 'ready'
  const updateOut = view?.kind === 'available' ? view.version : null
  // A failed automatic check is shown in Settings, not here: only a read that failed counts as a failed read.
  const failed = safeFilesFailed || readFailed
  // One at a time, in the order they can be done: first the place, then the faster version.
  const mac = view?.mac
  const macHint = mac?.place && !mac.placeDeclined ? 'Not in Applications yet' : mac?.chip === 'offer' ? 'Faster version for your Mac' : null
  const words = settingsSignalWords({ updateReady, updateOut, macHint, safeFilesLook, failed })
  if (words.length === 0) return null
  return (
    <p className="settings-signal" role="status">
      {words.join('. ')}
    </p>
  )
}
