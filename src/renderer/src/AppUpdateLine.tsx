import { useEffect, useId, useRef, useState } from 'react'
import type { UpdateState, UpdateView } from '../../main/app-update'
import { failureWords, limitWaitWords, checkedWords, currentWords } from '../../core/app-update'
import { useUpdateView } from './update-store'
import { useLanguage } from './i18n'
import { t } from '../../core/locales'

/**
 * The app's own update line in the side panel. The running version, one sentence about the result with when it was
 * checked, the buttons that fit the state, and the switch for the check on start. "Check for updates" always works,
 * even with the switch off. A result by hand is announced and focused.
 */
export function AppUpdateLine() {
  const { view, readFailed } = useUpdateView()
  const { t: tr } = useLanguage()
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

  if (!view) return <p className="update-line">{readFailed ? tr('update.readFailed') : tr('update.reading')}</p>

  const now = Date.now()
  const checking = view.kind === 'checking' || pending
  const busyWords = view.kind === 'waiting' || (view.kind === 'ready' && view.busy)

  return (
    <div className="update-line">
      <p className="update-version">{tr('update.running', { version: view.running })}</p>
      <p ref={resultRef} tabIndex={-1} role="status" className="update-result">
        {wordsFor(view, now)}
      </p>
      {view.kind !== 'check-failed' && view.lastFailure && (
        <p className="update-last-failed">
          {tr('update.lastFailed', {
            why: failureWords(view.lastFailure.failure),
            wait: view.lastFailure.failure === 'limited' ? limitWaitWords(view.lastFailure.resetAt === null ? null : view.lastFailure.resetAt / 1000, now) : ''
          })}
        </p>
      )}
      {view.mac.place && (
        <div className="update-mac">
          <p>{tr('update.macMoveText')}</p>
          <div className="update-actions">
            <button className="link" onClick={() => run(() => window.studio.update.macMove(), tr('update.errMove'))}>
              {tr('update.macMove')}
            </button>
            {!view.mac.placeDeclined && (
              <button className="link" onClick={() => run(() => window.studio.update.macNotNow(), tr('update.errSave'))}>
                {tr('update.notNow')}
              </button>
            )}
          </div>
        </div>
      )}
      {view.mac.chip && (
        <div className="update-mac">
          <p>{tr('update.intelNote')}</p>
          {view.mac.inPlace && view.mac.chip === 'ready' && (
            <button className="link" onClick={() => run(() => window.studio.update.macChipRestart(), tr('update.errRestart'))}>
              {tr('update.restartNow')}
            </button>
          )}
          {view.mac.inPlace && view.mac.chip !== 'ready' && (
            <button className="link" disabled={view.mac.chip === 'working'} onClick={() => run(() => window.studio.update.macChip(), tr('update.errGet'))}>
              {view.mac.chip === 'working' ? tr('update.downloading') : tr('update.getChip')}
            </button>
          )}
          {!view.mac.inPlace && view.mac.chipFile && (
            <p>
              {tr('update.getFromPage', { file: view.mac.chipFile })}
            </p>
          )}
          {view.mac.chipMessage && <p role="status">{view.mac.chipMessage}</p>}
        </div>
      )}
      <div className="update-actions">
        {view.kind === 'ready' && (
          <button className="link" onClick={() => run(() => window.studio.update.restart(), tr('update.errRestart'))}>
            {tr('update.restartNow')}
          </button>
        )}
        {view.kind === 'available' && view.inPlace && (
          <button className="link" onClick={() => run(() => window.studio.update.installOnClose(), tr('update.errDownload'))}>
            {tr('update.installOnClose')}
          </button>
        )}
        {(view.kind === 'available' && !view.inPlace) || view.kind === 'check-failed' ? (
          <button className="link" onClick={() => run(() => window.studio.update.openPage(), tr('update.errGithub'))}>
            {tr('update.openGithub')}
          </button>
        ) : null}
        {view.kind === 'available' && (
          <button className="link" onClick={() => run(() => window.studio.update.skip(view.version), tr('update.errSave'))}>
            {tr('update.skip')}
          </button>
        )}
        <button className="link" disabled={busyWords || checking} onClick={() => run(() => window.studio.update.check(), tr('update.errCheck'), true)}>
          {checking ? tr('update.checking') : view.kind === 'check-failed' ? tr('update.tryAgain') : tr('update.checkNow')}
        </button>
      </div>
      <label className="update-switch" htmlFor={switchId}>
        <input
          id={switchId}
          type="checkbox"
          role="switch"
          checked={view.onStart}
          onChange={(e) => run(() => window.studio.update.setEnabled(e.target.checked), tr('update.errSave'))}
        />
        <span>{tr('update.onStart')}</span>
      </label>
      {view.mac.problem && <p role="status">{view.mac.problem}</p>}
      {problem && <p role="alert">{problem}</p>}
    </div>
  )
}

/** The sentence for the state. Checks name when they were made; a failed one says why and what to do. */
export function wordsFor(view: UpdateView, now: number): string {
  const checked = view.checkedAt === null ? '' : checkedWords(view.checkedAt, now)
  const state: UpdateState = view
  switch (state.kind) {
    case 'off':
      return t('update.off', { checked })
    case 'idle':
      return t('update.idle')
    case 'checking':
      return t('update.checkingGithub')
    case 'waiting':
      return t('update.busy')
    case 'current':
      return currentWords(view.running, view.checkedAt ?? now, now)
    case 'none-published':
      return t('update.nonePublished', { checked })
    case 'skipped':
      return t('update.skipped', { version: state.version, checked })
    case 'available':
      return t('update.available', { version: state.version, running: view.running, checked })
    case 'check-failed':
      return t('update.checkFailed', {
        why: failureWords(state.failure),
        next: state.failure === 'limited' ? limitWaitWords(state.resetAt === null ? null : state.resetAt / 1000, now) : t('update.tryOrOpen')
      })
    case 'downloading':
      return t('update.downloadingVersion', { version: state.version })
    case 'ready':
      return state.busy ? t('update.readyBusy', { version: state.version }) : t('update.ready', { version: state.version })
    case 'failed':
      return state.reason
  }
}
