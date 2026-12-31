import { useEffect, useId, useRef, useState } from 'react'
import type { UpdateState, UpdateView } from '../../main/app-update'
import { currentWords, FAILURE_WORDS, limitWaitWords, checkedWords } from '../../core/app-update'
import { useUpdateView } from './update-store'

/**
 * The app's own update line in the side panel. The running version, one sentence about the result with when it was
 * checked, the buttons that fit the state, and the switch for the check on start. "Check for updates" always works,
 * even with the switch off. A result by hand is announced and focused.
 */
export function AppUpdateLine() {
  const { view, readFailed } = useUpdateView()
  const [problem, setProblem] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const [, setTick] = useState(0)
  const resultRef = useRef<HTMLParagraphElement>(null)
  const switchId = useId()

  // The "Checked 5 minutes ago" words age while the panel stays open.
  useEffect(() => {
    const timer = window.setInterval(() => setTick((n) => n + 1), 60_000)
    return () => window.clearInterval(timer)
  }, [])

  const run = (job: () => Promise<UpdateView | void>, failed: string, byHand = false) => {
    setProblem(null)
    if (byHand) setPending(true)
    job()
      .then(() => {
        if (byHand) resultRef.current?.focus()
      })
      .catch(() => setProblem(failed))
      .finally(() => setPending(false))
  }

  if (!view) return <p className="update-line">{readFailed ? "Couldn't read the update setting. Reopen Settings to try again." : 'Updates…'}</p>

  const now = Date.now()
  const checking = view.kind === 'checking' || pending
  const busyWords = view.kind === 'waiting' || (view.kind === 'ready' && view.busy)

  return (
    <div className="update-line">
      <p className="update-version">Version {view.running} is running.</p>
      <p ref={resultRef} tabIndex={-1} role="status" className="update-result">
        {wordsFor(view, now)}
      </p>
      {view.kind !== 'check-failed' && view.lastFailure && (
        <p className="update-last-failed">
          The last automatic check failed. {FAILURE_WORDS[view.lastFailure.failure]}{' '}
          {view.lastFailure.failure === 'limited' ? limitWaitWords(view.lastFailure.resetAt === null ? null : view.lastFailure.resetAt / 1000, now) : ''}
        </p>
      )}
      {view.mac.place && (
        <div className="update-mac">
          <p>RetroMaxxed isn&rsquo;t in your Applications folder yet. Updates only work from there.</p>
          <div className="update-actions">
            <button className="link" onClick={() => run(() => window.studio.update.macMove(), "Couldn't move it. Try again.")}>
              Move to Applications
            </button>
            {!view.mac.placeDeclined && (
              <button className="link" onClick={() => run(() => window.studio.update.macNotNow(), "Couldn't save that. Try again.")}>
                Not now
              </button>
            )}
          </div>
        </div>
      )}
      {view.mac.chip && (
        <div className="update-mac">
          <p>This is the version for Intel Macs. Yours has an Apple chip; the other version is faster.</p>
          {view.mac.inPlace && view.mac.chip === 'ready' && (
            <button className="link" onClick={() => run(() => window.studio.update.macChipRestart(), "Couldn't restart. Try again.")}>
              Restart now
            </button>
          )}
          {view.mac.inPlace && view.mac.chip !== 'ready' && (
            <button className="link" disabled={view.mac.chip === 'working'} onClick={() => run(() => window.studio.update.macChip(), "Couldn't get it. Try again.")}>
              {view.mac.chip === 'working' ? 'Downloading…' : 'Get the Apple chip version'}
            </button>
          )}
          {!view.mac.inPlace && view.mac.chipFile && (
            <p>
              Get {view.mac.chipFile} from the releases page, then put it in your Applications folder.
            </p>
          )}
          {view.mac.chipMessage && <p role="status">{view.mac.chipMessage}</p>}
        </div>
      )}
      <div className="update-actions">
        {view.kind === 'ready' && (
          <button className="link" onClick={() => run(() => window.studio.update.restart(), "Couldn't restart. Try again.")}>
            Restart now
          </button>
        )}
        {view.kind === 'available' && view.inPlace && (
          <button className="link" onClick={() => run(() => window.studio.update.installOnClose(), "Couldn't start the download. Try again.")}>
            Install when I close the app
          </button>
        )}
        {(view.kind === 'available' && !view.inPlace) || view.kind === 'check-failed' ? (
          <button className="link" onClick={() => run(() => window.studio.update.openPage(), "Couldn't open GitHub. Try again.")}>
            Open on GitHub
          </button>
        ) : null}
        {view.kind === 'available' && (
          <button className="link" onClick={() => run(() => window.studio.update.skip(view.version), "Couldn't save that. Try again.")}>
            Skip this version
          </button>
        )}
        <button className="link" disabled={busyWords || checking} onClick={() => run(() => window.studio.update.check(), "Couldn't check. Try again.", true)}>
          {checking ? 'Checking…' : view.kind === 'check-failed' ? 'Try again' : 'Check for updates'}
        </button>
      </div>
      <label className="update-switch" htmlFor={switchId}>
        <input
          id={switchId}
          type="checkbox"
          role="switch"
          checked={view.onStart}
          onChange={(e) => run(() => window.studio.update.setEnabled(e.target.checked), "Couldn't save that. Try again.")}
        />
        <span>Check for updates when the app starts</span>
      </label>
      {view.mac.problem && <p role="status">{view.mac.problem}</p>}
      {problem && <p role="alert">{problem}</p>}
    </div>
  )
}

/** The sentence for the state. Checks name when they were made; a failed one says why and what to do. */
export function wordsFor(view: UpdateView, now: number): string {
  const checked = view.checkedAt === null ? '' : ` ${checkedWords(view.checkedAt, now)}`
  const state: UpdateState = view
  switch (state.kind) {
    case 'off':
      return `Updates are off. The app does not check on its own.${checked}`
    case 'idle':
      return 'This app checks GitHub for a newer version when it starts, and once a day while it is open.'
    case 'checking':
      return 'Checking GitHub…'
    case 'waiting':
      return 'The app is busy. Try again when it is free.'
    case 'current':
      return currentWords(view.running, view.checkedAt ?? now, now)
    case 'none-published':
      return `No version has been published yet.${checked}`
    case 'skipped':
      return `Version ${state.version} is skipped. You will see the next one.${checked}`
    case 'available':
      return `Version ${state.version} is out. You have ${view.running}.${checked}`
    case 'check-failed':
      return [FAILURE_WORDS[state.failure], state.failure === 'limited' ? limitWaitWords(state.resetAt === null ? null : state.resetAt / 1000, now) : 'Try again, or open the page on GitHub.'].join(' ')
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
