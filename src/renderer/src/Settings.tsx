import { useEffect, useId, useRef, useState } from 'react'
import { settingsSignalWords, type SettingsPartId } from '../../core/settings-parts'
import { LANGUAGES, UNCHECKED_LANGUAGES, type LanguageId } from '../../core/i18n'
import { progressWords } from '../../core/page-progress'
import { useLanguage, suggestedLanguage } from './i18n'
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
  const { t } = useLanguage()
  return (
    <section className="settings-page" aria-labelledby="settings-title">
      <h1 id="settings-title" tabIndex={-1}>
        {t('settings.title')}
      </h1>
      <p className="muted">{t('settings.intro')}</p>
      <SettingsPartsList focus={focus} />
      <p>
        <button className="outline" onClick={onExit}>
          {t('settings.backToStart')}
        </button>
      </p>
    </section>
  )
}

/** A part to bring into view: `at` is new each time, so asking for the same part again works too. */
export type SettingsFocus = { part: SettingsPartId | null; at: number }

function SettingsPartsList({ focus }: { focus: SettingsFocus }) {
  const root = useRef<HTMLDivElement>(null)
  const { t } = useLanguage()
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
      <section className="settings-part" id="settings-language" data-part="language" aria-labelledby="settings-language-title">
        <h2 id="settings-language-title" tabIndex={-1}>
          {t('settings.partLanguage')}
        </h2>
        <LanguagePart />
      </section>

      <section className="settings-part" id="settings-how-much" data-part="how-much" aria-labelledby="settings-how-much-title">
        <h2 id="settings-how-much-title" tabIndex={-1}>
          {t('settings.partHowMuch')}
        </h2>
        <HelpLevelControl />
      </section>

      <section className="settings-part" id="settings-colours" data-part="colours" aria-labelledby="settings-colours-title">
        <h2 id="settings-colours-title" tabIndex={-1}>
          {t('settings.partColours')}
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
          {t('settings.partUpdates')}
        </h2>
        <AppUpdateLine />
      </section>

      <section className="settings-part" id="settings-about" data-part="about" aria-labelledby="settings-about-title">
        <h2 id="settings-about-title" tabIndex={-1}>
          {t('settings.partAbout')}
        </h2>
        <AboutPart />
      </section>
    </div>
  )
}

/** The language's name, as the person sees it: each one in its own words. */
function languageName(id: LanguageId): string {
  return LANGUAGES.find((l) => l.id === id)?.name ?? id
}

/**
 * The language choice (#86). Each one is shown in its own words. Every language but English says it is not checked yet.
 * The computer's language is only offered, never switched to by itself.
 */
function LanguagePart() {
  const { lang, t, choose } = useLanguage()
  const [problem, setProblem] = useState<string | null>(null)
  const groupName = useId()
  const suggestion = suggestedLanguage()

  const pick = (next: LanguageId) => {
    setProblem(null)
    choose(next).catch(() => setProblem(t('language.failed')))
  }

  return (
    <div className="language-part">
      <p className="muted">{t('language.intro')}</p>
      <fieldset className="segmented language-choice" aria-label={t('language.group')}>
        {LANGUAGES.map((option) => (
          <label key={option.id}>
            <input type="radio" name={groupName} value={option.id} checked={lang === option.id} onChange={() => pick(option.id)} />
            <span>{option.name}</span>
            {(UNCHECKED_LANGUAGES as readonly string[]).includes(option.id) && <small className="muted">{t('language.unchecked')}</small>}
          </label>
        ))}
      </fieldset>
      <p className="muted language-progress">
        {progressWords(lang, t).done !== null && t('language.progressDone', { done: progressWords(lang, t).done ?? '' })}{' '}
        {progressWords(lang, t).leftEnglish && t('language.progressLeft')}
      </p>
      {suggestion && lang === 'en' && (
        <p>
          {t('language.suggest', { language: languageName(suggestion) })}{' '}
          <button className="link" onClick={() => pick(suggestion)}>
            {t('language.use', { language: languageName(suggestion) })}
          </button>
        </p>
      )}
      {problem && <p role="status">{problem}</p>}
    </div>
  )
}

/** Version, what the app does with cards, where settings are kept, and the project page. */
function AboutPart() {
  const { t } = useLanguage()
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
      <p>{failed ? t('about.noVersion') : version ? t('about.version', { version }) : t('about.reading')}</p>
      <p>{t('about.safe')}</p>
      <SettingsPlaceNote />
      <p>
        <button
          className="link"
          onClick={() => {
            setOpenFailed(false)
            window.studio.openProject().catch(() => setOpenFailed(true))
          }}
        >
          {t('about.projectPage')}
        </button>
      </p>
      {openFailed && <p role="status">{t('about.openFailed')}</p>}
      <p>
        {t('about.free')}{' '}
        <button
          className="link"
          onClick={() => {
            setSupportFailed(false)
            window.studio.openSupport().catch(() => setSupportFailed(true))
          }}
        >
          {t('about.ko')}
        </button>
      </p>
      {supportFailed && <p role="status">{t('about.koFailed')}</p>}
    </div>
  )
}

/**
 * The small line beside "Settings" in the sidebar: an update that is ready, or a problem Safe files has to report.
 * The update part comes at once from the main process. Safe files is read every 15 seconds. If a read fails, it says so.
 */
export function SettingsSignal() {
  const { view, readFailed } = useUpdateView()
  const { t } = useLanguage()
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
  const macHint = mac?.place && !mac.placeDeclined ? t('signal.notApplications') : mac?.chip === 'offer' ? t('signal.faster') : null
  const words = settingsSignalWords({ updateReady, updateOut, macHint, safeFilesLook, failed })
  if (words.length === 0) return null
  return (
    <p className="settings-signal" role="status">
      {words.join('. ')}
    </p>
  )
}
