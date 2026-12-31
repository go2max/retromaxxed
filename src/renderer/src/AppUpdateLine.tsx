import { useEffect, useId, useState } from 'react'
import type { UpdateState, UpdateView } from '../../main/app-update'

/**
 * The app's own update line in the side panel. One quiet block: a line of text, the buttons that fit the state, and the
 * switch for the check on start. "Check for updates" always works, even with the switch off.
 */
export function AppUpdateLine() {
  const [state, setState] = useState<UpdateView | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const switchId = useId()

  useEffect(() => {
    let stopped = false
    window.studio.update
      .get()
      .then((next) => {
        if (!stopped) setState(next)
      })
      .catch(() => {
        if (!stopped) setProblem("Couldn't read the update setting.")
      })
    return () => {
      stopped = true
    }
  }, [])

  const run = (job: () => Promise<UpdateView | void>, failed: string) => {
    setProblem(null)
    job()
      .then((next) => {
        if (next) setState(next)
      })
      .catch(() => setProblem(failed))
  }

  if (!state) return <p className="update-line">{problem ?? 'Updates…'}</p>

  const busyWords = state.kind === 'waiting' || (state.kind === 'ready' && state.busy)

  return (
    <div className="update-line">
      <p>{wordsFor(state)}</p>
      {state.mac.place && (
        <div className="update-mac">
          <p>RetroMaxxed isn&rsquo;t in your Applications folder yet. Updates only work from there.</p>
          <div className="update-actions">
            <button className="link" onClick={() => run(() => window.studio.update.macMove(), "Couldn't move it. Try again.")}>
              Move to Applications
            </button>
            {!state.mac.placeDeclined && (
              <button className="link" onClick={() => run(() => window.studio.update.macNotNow(), "Couldn't save that. Try again.")}>
                Not now
              </button>
            )}
          </div>
        </div>
      )}
      {state.mac.chip && (
        <div className="update-mac">
          <p>This is the version for Intel Macs. Yours has an Apple chip; the other version is faster.</p>
          {state.mac.inPlace && state.mac.chip === 'ready' && (
            <button className="link" onClick={() => run(() => window.studio.update.macChipRestart(), "Couldn't restart. Try again.")}>
              Restart now
            </button>
          )}
          {state.mac.inPlace && state.mac.chip !== 'ready' && (
            <button className="link" disabled={state.mac.chip === 'working'} onClick={() => run(() => window.studio.update.macChip(), "Couldn't get it. Try again.")}>
              Get the Apple chip version
            </button>
          )}
          {!state.mac.inPlace && state.mac.chipFile && (
            <p>
              Get {state.mac.chipFile} from the releases page, then put it in your Applications folder.
            </p>
          )}
          {state.mac.chipMessage && <p role="status">{state.mac.chipMessage}</p>}
        </div>
      )}
      <div className="update-actions">
        {state.kind === 'ready' && (
          <button className="link" onClick={() => run(() => window.studio.update.restart(), "Couldn't restart. Try again.")}>
            Restart now
          </button>
        )}
        {state.kind === 'available' && state.inPlace && (
          <button className="link" onClick={() => run(() => window.studio.update.installOnClose(), "Couldn't start the download. Try again.")}>
            Install when I close the app
          </button>
        )}
        {state.kind === 'available' && !state.inPlace && (
          <button className="link" onClick={() => run(() => window.studio.update.openPage(), "Couldn't open GitHub. Try again.")}>
            Open on GitHub
          </button>
        )}
        {state.kind === 'available' && (
          <button className="link" onClick={() => run(() => window.studio.update.skip(state.version), "Couldn't save that. Try again.")}>
            Skip this version
          </button>
        )}
        <button className="link" disabled={busyWords} onClick={() => run(() => window.studio.update.check(), "Couldn't check. Try again.")}>
          Check for updates
        </button>
      </div>
      <label className="update-switch" htmlFor={switchId}>
        <input
          id={switchId}
          type="checkbox"
          role="switch"
          checked={state.onStart}
          onChange={(e) => run(() => window.studio.update.setEnabled(e.target.checked), "Couldn't save that. Try again.")}
        />
        <span>Check for updates when the app starts</span>
      </label>
      {state.mac.problem && <p role="status">{state.mac.problem}</p>}
      {problem && <p role="status">{problem}</p>}
    </div>
  )
}

function wordsFor(state: UpdateState): string {
  switch (state.kind) {
    case 'off':
      return 'Updates are off. The app does not check on its own.'
    case 'idle':
      return 'This app checks GitHub for a newer version when it starts.'
    case 'checking':
      return 'Checking GitHub…'
    case 'waiting':
      return 'The app is busy. Try again when it is free.'
    case 'current':
      return 'You have the newest version.'
    case 'none-published':
      return 'No version has been published yet.'
    case 'skipped':
      return `Version ${state.version} is skipped. You will see the next one.`
    case 'available':
      return `Version ${state.version} is out.`
    case 'downloading':
      return `Downloading version ${state.version}…`
    case 'ready':
      return state.busy
        ? `Version ${state.version} is ready. It installs when the app is free.`
        : `Version ${state.version} is ready. It installs when you restart or close the app.`
    case 'failed':
      return state.reason
  }
}
