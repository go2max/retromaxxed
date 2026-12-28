import { useEffect, useState } from 'react'
import type { UpdateState } from '../../main/app-update'

/** Shows the app's own update check in the side panel. One quiet block: no pop-up, no question, nothing installed here. */
export function AppUpdateLine() {
  const [state, setState] = useState<UpdateState | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const isMac = navigator.userAgent.includes('Mac')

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

  const run = (job: () => Promise<UpdateState | boolean>) => {
    setProblem(null)
    job()
      .then((next) => {
        if (typeof next !== 'boolean') setState(next)
        else if (!next) setProblem("Couldn't open the folder. The file is still in Downloads.")
      })
      .catch(() => setProblem("Couldn't do that. Try again."))
  }

  if (!state) return <p className="update-line">{problem ?? 'Updates…'}</p>

  const enabled = state.kind !== 'off'
  const version = 'version' in state ? state.version : null

  return (
    <div className="update-line">
      <p>{wordsFor(state, isMac)}</p>
      {state.kind === 'ready' && isMac && (
        <ol className="update-steps">
          <li>Unzip the file in Downloads.</li>
          <li>Drag the app into Applications, then open it the way the Downloads guide explains.</li>
        </ol>
      )}
      {state.kind === 'ready' && !isMac && <p>Close this app, then run the new file from Downloads.</p>}
      <div className="update-actions">
        {state.kind === 'ready' && (
          <button className="link" onClick={() => run(() => window.studio.update.show())}>
            Show in {isMac ? 'Finder' : 'folder'}
          </button>
        )}
        {(state.kind === 'ready' || state.kind === 'no-file') && version && (
          <button className="link" onClick={() => run(() => window.studio.update.skip(version))}>
            Skip this version
          </button>
        )}
        <button className="link" disabled={!enabled} onClick={() => run(() => window.studio.update.check())}>
          Check now
        </button>
      </div>
      <label className="update-switch">
        <input
          type="checkbox"
          role="switch"
          checked={enabled}
          onChange={(e) => run(() => window.studio.update.setEnabled(e.target.checked))}
        />
        <span>Check for updates when the app starts</span>
      </label>
      {problem && <p role="status">{problem}</p>}
    </div>
  )
}

function wordsFor(state: UpdateState, isMac: boolean): string {
  switch (state.kind) {
    case 'off':
      return 'Updates are off. This app does not contact GitHub.'
    case 'idle':
      return 'This app checks GitHub for a newer version when it starts.'
    case 'checking':
      return 'Checking for an update…'
    case 'waiting':
      return 'The app is busy. It will check again when it is free.'
    case 'current':
      return 'You have the newest version.'
    case 'skipped':
      return `Version ${state.version} is skipped. You will see the next one.`
    case 'ready':
      return `Version ${state.version} is in your Downloads folder as ${state.fileName}. Its checksum matched. Nothing was run or replaced.`
    case 'no-file':
      return `Version ${state.version} is out, but there is no file for this ${isMac ? 'Mac' : 'computer'} yet. See the project page.`
    case 'failed':
      return state.reason
  }
}
