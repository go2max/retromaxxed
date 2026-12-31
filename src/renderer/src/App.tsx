import { afterPoll } from './tools/card-hold'
import { cardJobLine, type JobStatusView } from './card-job-line'
import { isCardHeld, pagesToKeep } from './tools/card-hold'
import { isDifferentCard } from '../../core/different-card'

/** Pages kept on screen at once (the one shown included). The oldest without a running job goes first. */
const KEPT_MAX = 6
import { useCallback, useEffect, useRef, useState } from 'react'
import type { CardLayout, CardReport, Drive } from '../../core/types'
import { Report } from './Report'
import { MoveFlow } from './move/MoveFlow'
import { FormatCardScreen, NO_SYSTEM_CARD } from './format/FormatCardScreen'
import { SettingsPage, SettingsSignal, type SettingsFocus } from './Settings'
import { isSettingsPage, settingsPartOf, type SettingsPartId } from '../../core/settings-parts'
import { cardLabels, UNREADABLE_NOTE, type KnownCard } from './card-notes'
import { suggestName } from '../../core/card-label'
import { KIND_WORDS, pairCards, pairingLine, type KindedCard } from '../../core/card-kind'
import { MyCards } from './my-cards/MyCards'
import { KeptBackups } from './KeptBackups'
import { useHelpLevel } from './help-level/useHelpLevel'
import { HelpLevelAsk } from './help-level/HelpLevelAsk'
import { SetUp, type SetUpCard } from './setup/SetUp'
import { CrashBanner, CrashProbe, PageBoundary } from './CrashNotes'
import { HelpTab } from './help/HelpTab'
import { OPEN_HELP, OPEN_PAGE, openHelp, openPage } from './help/help-events'
import { HelpWord, ProblemHelp } from './help/HelpWord'
import { WifiCopies } from './tools/wifi-copies/tool'
import { useLanguage } from './i18n'

const POLL_MS = 4000

export function App() {
  const { t } = useLanguage()
  const [cards, setCards] = useState<Drive[] | null>(null)
  const [jobs, setJobs] = useState<JobStatusView | null>(null)
  /** Said once when a card's job starts, ends or needs a look. Not every percent: screen readers would never stop. */
  const [announce, setAnnounce] = useState('')
  const lastStates = useRef(new Map<string, string>())
  const [listFailed, setListFailed] = useState(false)
  const [report, setReport] = useState<CardReport | null>(null)
  // Said when files are dropped with no card open. Cleared when a card opens.
  const [dropNote, setDropNote] = useState<string | null>(null)
  // A card opening takes the note away, however it was opened.
  useEffect(() => {
    if (report !== null) setDropNote(null)
  }, [report])
  /** The last card shown, kept when Start is open: it stays listed with its sections, and one click leads back to it. */
  const [backTo, setBackTo] = useState<CardReport | null>(null)
  /** Card pages kept mounted (hidden) while a tool is open on them or a job runs there. Oldest first. */
  const [kept, setKept] = useState<CardReport[]>([])
  /** A card that was taken out while its page is open: its last result stays, and nothing can be written. */
  const [takenOut, setTakenOut] = useState<string | null>(null)
  /** Bumped when another card takes a card's place in the same reader: its old page is never reused. */
  const epochs = useRef(new Map<string, number>())
  const pagesRef = useRef<HTMLDivElement>(null)
  const jobsRef = useRef<JobStatusView | null>(null)
  const [scanning, setScanning] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  // Set after a card has been ejected, until another card appears.
  const [ejectedId, setEjectedId] = useState<string | null>(null)
  const seen = useRef<Set<string>>(new Set())
  /** Each card as it was last listed, to notice another card in the same reader. */
  const lastSeen = useRef<Map<string, Drive>>(new Map())
  /** The report on screen, for the poll, which outlives a render. */
  const reportRef = useRef<CardReport | null>(null)
  reportRef.current = report
  const help = useHelpLevel()
  // The Help tab covers the main area; the screen under it stays mounted, so nothing typed or opened is lost.
  const [helpView, setHelpView] = useState<{ id: string | null } | null>(null)
  const helpScroll = useRef(0)
  // Until the question is answered, nothing opens by itself. The main process refuses card reads too.
  const answered = useRef(false)
  answered.current = help.level !== null
  // The friendly names of remembered cards in the reader, as My cards reports them (matched on the card's last read).
  const [remembered, setRemembered] = useState<{ driveId: string; name: string; since: string }[]>([])
  // The kind of each listed card, as the scan and the person's choices give it. Null until it has been read.
  const [kinds, setKinds] = useState<{ id: string; name: string; kind: CardLayout; empty: boolean | null }[] | null>(null)
  const [kindVersion, setKindVersion] = useState(0)
  const cardIds = (cards ?? []).map((c) => c.id).join('\n')
  const knownCards = new Map<string, KnownCard>()
  for (const k of kinds ?? []) knownCards.set(k.id, { layout: k.kind })
  for (const r of remembered) knownCards.set(r.driveId, { ...knownCards.get(r.driveId), name: r.name, since: r.since })
  const labels = cardLabels(cards ?? [], knownCards)
  useEffect(() => {
    if (cardIds === '') {
      setKinds([])
      return
    }
    let stopped = false
    window.studio
      .cardKinds()
      .then((list) => {
        if (!stopped) setKinds(list)
      })
      .catch(() => {
        if (!stopped) setKinds(null)
      })
    return () => {
      stopped = true
    }
  }, [cardIds, kindVersion])
  const jobLine = (id: string) => cardJobLine(jobs, id, Date.now())
  const kindedCards: KindedCard[] = (kinds ?? []).map((k) => ({ id: k.id, name: labels.get(k.id) ?? k.name, kind: k.kind }))
  const pairings = pairCards(kindedCards)
  // The ejected card doesn't open again by itself until it has been taken out (gone from the list) once.
  const suppressed = useRef<string | null>(null)
  // Only the newest scan may update the screen, in case someone switches cards quickly.
  const latest = useRef(0)
  // The move flow replaces the main area. While it is open, a newly plugged card doesn't open by itself.
  const [moving, setMoving] = useState<CardReport | null>(null)
  // The page "Make a games card": the handheld's card it was opened from, or NO_SYSTEM_CARD.
  const [formatting, setFormatting] = useState<string | null>(null)
  // A tool to open on the next report of this one card (the games card just made is filled next).
  const [toolFor, setToolFor] = useState<{ driveId: string; tool: string } | null>(null)
  // The one Settings page (in the main area), and the part to bring into view when it opens. A new object each time.
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsFocus, setSettingsFocus] = useState<SettingsFocus>({ part: null, at: 0 })
  const settingsRef = useRef(false)
  settingsRef.current = settingsOpen
  // The sections of the open card go in the sidebar, under it, when the window is wide. This is the sidebar's place.
  const wide = useWideWindow()
  const [sectionsEl, setSectionsEl] = useState<HTMLElement | null>(null)
  // The start page's part to bring into view (My cards, Set up new cards). A new object each time.
  const [startPlace, setStartPlace] = useState<{ selector: string; at: number } | null>(null)
  // The guided "Set up my new cards" steps are open: they have the whole area, and "My cards" is hidden under them.
  const [guidedOpen, setGuidedOpen] = useState(false)
  const movingRef = useRef(false)
  movingRef.current = moving !== null
  // The guided steps ask for one card after the other: a card put in for a step must not open its own page over them.
  const guidedRef = useRef(false)
  guidedRef.current = guidedOpen
  // A system card's own page ("Make new cards from this one") opens the steps with that card in the first step.
  const [guidedFirst, setGuidedFirst] = useState<string | null>(null)
  const onGuided = useCallback((on: boolean) => {
    setGuidedOpen(on)
    if (!on) setGuidedFirst(null)
  }, [])
  const makeNewCards = (driveId: string) => {
    setMoving(null)
    setFormatting(null)
    setGuidedFirst(driveId)
    setGuidedOpen(true)
    setReport(null)
  }

  // The one start: the card the person picked opens the existing move flow, which opens the first step not done.
  const startSetUp = async (driveId: string) => {
    setProblem(null)
    const found = await window.studio.scanCard(driveId).catch(() => null)
    if (!found) {
      setProblem('That card is no longer connected. Plug it back in to try again.')
      return
    }
    setReport(found)
    setMoving(found)
  }

  const open = useCallback(async (load: () => Promise<CardReport | null>) => {
    const ticket = ++latest.current
    setSettingsOpen(false)
    setScanning(true)
    setProblem(null)
    setEjectedId(null)
    try {
      const result = await load()
      if (ticket !== latest.current) return
      setReport(result)
      if (!result) setProblem('That card is no longer connected. Plug it back in to try again.')
    } catch {
      if (ticket !== latest.current) return
      setReport(null)
      setProblem("Something went wrong while reading the card. Nothing on it was changed. Unplug it, plug it back in and try again.")
    } finally {
      if (ticket === latest.current) setScanning(false)
    }
  }, [])

  // The games card was just made: open that card (never the one the page was opened from) on the page that fills it.
  // The computer needs a moment to show a new card, so it is looked for a few times.
  const fillCard = async (driveId: string) => {
    setToolFor({ driveId, tool: 'fill-from-folder' })
    setReport(null)
    setFormatting(null)
    await open(async () => {
      for (let n = 0; n < 10; n++) {
        const found = await window.studio.scanCard(driveId)
        if (found) return found
        await new Promise((resolve) => window.setTimeout(resolve, 1000))
      }
      return null
    })
  }

  // The full listing (with sizes) arrives after the quick look. It replaces the quick one only for the same card.
  useEffect(
    () =>
      window.studio.onSizesReady((full) => {
        setReport((current) => (current && current.driveId === full.driveId && current.sizesPending ? full : current))
      }),
    []
  )

  const onEjected = useCallback((id: string) => {
    suppressed.current = id
    setEjectedId(id)
    // Only close the report if it is still showing the card that was ejected.
    setReport((current) => (current?.driveId === id ? null : current))
    setBackTo((current) => (current?.driveId === id ? null : current))
  }, [])

  // A tool's refusal offers to open the card in the way. The page opens it the same way the sidebar does.
  useEffect(() => {
    const onOpen = (event: Event) => {
      const id = (event as CustomEvent<unknown>).detail
      if (typeof id !== 'string') return
      setMoving(null)
      void window.studio.markCardSeen(id)
      void open(() => window.studio.scanCard(id))
    }
    window.addEventListener('studio:open-card', onOpen)
    return () => window.removeEventListener('studio:open-card', onOpen)
  }, [open])

  // The pages to render: the kept ones, and the one shown last (its object is the newest report).
  jobsRef.current = jobs
  const pages: CardReport[] = report ? [...kept.filter((p) => p.driveId !== report.driveId), report] : kept
  const overlayOpen = moving !== null || formatting !== null || settingsOpen || guidedOpen || ejectedId !== null
  // The card listed in the sidebar with its sections: the open one, or the last one while Start, Settings or Help is open.
  // Its sections are quiet (no highlight) unless its page is on screen.
  const sideReport = report ?? backTo
  const sideQuiet = report === null || overlayOpen || helpView !== null
  const showSections = wide && sideReport !== null
  // The card kept for Start's "back" entry stays mounted (hidden) so its sections can be drawn and a click can show it.
  const pagesWithBack = sideReport && !pages.some((p) => p.driveId === sideReport.driveId) ? [...pages, sideReport] : pages
  const pageKey = (id: string) => `${id}#${epochs.current.get(id) ?? 0}`

  // Keeps a page while a tool is open on its card or a job runs there; drops the rest, as before. At most KEPT_MAX pages:
  // the oldest one without a running job goes first.
  useEffect(() => {
    const busy = (id: string) => isCardHeld(id) || (jobs?.running ?? []).some((j) => j.driveId === id && j.changed)
    const running = (id: string) => (jobs?.running ?? []).some((j) => j.driveId === id && j.changed)
    const shown = report?.driveId ?? null
    setKept((prev) => {
      const byId = new Map(prev.map((p) => [p.driveId, p]))
      if (report) byId.set(report.driveId, report)
      const ids = pagesToKeep({ prev: [...byId.keys()], shown, busy, running, max: KEPT_MAX })
      return ids.map((id) => byId.get(id)!).filter(Boolean)
    })
  }, [report, jobs])

  // The person's focus goes to the heading of the page they just opened, not to the page they left.
  useEffect(() => {
    if (!report) return
    const heading = pagesRef.current?.querySelector<HTMLElement>(`[data-page="${CSS.escape(report.driveId)}"] h1, [data-page="${CSS.escape(report.driveId)}"] h2`)
    if (heading) {
      heading.tabIndex = -1
      heading.focus()
    }
    // Only when the shown card changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [report?.driveId])

  // What each card is doing, once a second. The card list is polled on its own.
  useEffect(() => {
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const tick = async () => {
      try {
        const view = await window.studio.jobStatus()
        if (!stopped) setJobs(view)
      } catch {
        // The next tick tries again.
      }
      if (!stopped) timer = setTimeout(tick, 1000)
    }
    void tick()
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [])

  // Announces a card's change once: started, done, needs a look. Never the percent.
  useEffect(() => {
    const next = new Map<string, string>()
    const said: string[] = []
    for (const card of cards ?? []) {
      const line = cardJobLine(jobs, card.id, Date.now())
      const state = line ? line.state : 'idle'
      next.set(card.id, state)
      const before = lastStates.current.get(card.id)
      if (before === undefined || before === state) continue
      const name = labels.get(card.id) ?? card.name
      if (state === 'running') said.push(`${name}: started.`)
      else if (state === 'done') said.push(`${name}: done.`)
      else if (state === 'needs-look') said.push(`${name}: needs a look.`)
    }
    lastStates.current = next
    if (said.length > 0) setAnnounce(said.join(' '))
  }, [jobs, cards, labels])

  useEffect(() => {
    let stopped = false
    let timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      try {
        const found = await window.studio.listCards()
        if (stopped) return
        setCards(found)
        setListFailed(false)
        const ids = new Set(found.map((c) => c.id))
        if (suppressed.current && !ids.has(suppressed.current)) suppressed.current = null
        const added = found.find((c) => !seen.current.has(c.id) && c.id !== suppressed.current)
        seen.current = ids
        // A newly plugged-in card opens by itself. A removed one closes.
        // A tool open on a card keeps its page: a card that drops out of one poll is not closed, and a card that comes
        // back is not opened again over the tool's result (see tools/card-hold.ts).
        const shown = reportRef.current
        // Another card in the same reader takes this card's place: its old page (and result) is never reused.
        for (const card of found) {
          const before = lastSeen.current.get(card.id)
          if (before && isDifferentCard(before, card)) {
            epochs.current.set(card.id, (epochs.current.get(card.id) ?? 0) + 1)
            setKept((prev) => prev.filter((p) => p.driveId !== card.id))
          }
        }
        // The shown card is not in the list: it was taken out. Its page stays (no writes) until the person leaves it.
        const shownIsGone = shown !== null && !shown.isSample && !found.some((c) => c.id === shown.driveId)
        setTakenOut((current) => (shownIsGone ? shown!.driveId : current === shown?.driveId && !shownIsGone ? null : current))
        const busyHere = shown !== null && !shown.isSample && (isCardHeld(shown.driveId) || (jobsRef.current?.running ?? []).some((j) => j.driveId === shown.driveId && j.changed))
        let choice = afterPoll({
          openId: shown && !shown.isSample ? shown.driveId : null,
          found,
          lastSeen: lastSeen.current,
          newId: added?.id ?? null,
          // A new card never opens over a page with a job or a tool running on it.
          mayOpen: answered.current && !movingRef.current && !guidedRef.current && !settingsRef.current && !busyHere
        })
        if (shownIsGone && choice === 'close') choice = 'keep'
        for (const card of found) lastSeen.current.set(card.id, card)
        if (choice === 'close') setReport((current) => (current && !current.isSample && current.driveId === shown?.driveId ? null : current))
        else if (choice !== 'keep') {
          // Another card in the same place: its old page closes at once, before the new card is read.
          if (choice.open === shown?.driveId) setReport(null)
          void open(() => window.studio.scanCardQuick(choice.open))
        }
      } catch {
        if (!stopped) setListFailed(true)
      }
      if (!stopped) timer = setTimeout(poll, POLL_MS)
    }
    void poll()
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [open])

  // Help opens from any screen, and from the question at the start (it opens no card).
  useEffect(() => {
    const onOpen = (event: Event) => {
      const id = (event as CustomEvent<{ id: string | null } | undefined>).detail?.id ?? null
      setHelpView((current) => {
        if (current === null) helpScroll.current = window.scrollY
        return { id }
      })
    }
    window.addEventListener(OPEN_HELP, onOpen)
    return () => window.removeEventListener(OPEN_HELP, onOpen)
  }, [])
  const closeHelp = () => {
    setHelpView(null)
    window.scrollTo(0, helpScroll.current)
  }
  // A Settings part asked for from Help (or a button): the Settings page opens on that part.
  useEffect(() => {
    const onPage = (event: Event) => {
      const id = (event as CustomEvent<unknown>).detail
      if (id === 'kept-backups') {
        setHelpView(null)
        setSettingsOpen(false)
        setMoving(null)
        setFormatting(null)
        setKeptOpen(true)
        return
      }
      if (typeof id !== 'string' || !isSettingsPage(id)) return
      setHelpView(null)
      setSettingsFocus({ part: settingsPartOf(id), at: Date.now() })
      setSettingsOpen(true)
    }
    window.addEventListener(OPEN_PAGE, onPage)
    return () => window.removeEventListener(OPEN_PAGE, onPage)
  }, [])
  // The page "Backups on this computer" is open. It hides the start page; Settings and Start close it.
  const [keptOpen, setKeptOpen] = useState(false)
  // The start page's own parts (My cards, Set up new cards) are brought into view after the page is drawn.
  useEffect(() => {
    if (!startPlace) return
    const el = document.querySelector<HTMLElement>(startPlace.selector)
    if (!el) return
    if (!el.hasAttribute('tabindex')) el.tabIndex = -1
    el.scrollIntoView?.({ block: 'start' })
    el.focus()
  }, [startPlace])
  // Start: back to the start page. It closes what is open the way the page's own exits do. A running job is not stopped.
  const goStart = () => {
    setHelpView(null)
    setMoving(null)
    setFormatting(null)
    setSettingsOpen(false)
    setKeptOpen(false)
    if (report) setBackTo(report)
    setReport(null)
  }
  // A section clicked while Settings, Help, a move or Start is open shows that card's page again.
  const backToCard = () => {
    setHelpView(null)
    setSettingsOpen(false)
    setKeptOpen(false)
    setMoving(null)
    setFormatting(null)
    if (!report && backTo) setReport(kept.find((p) => p.driveId === backTo.driveId) ?? backTo)
  }
  const goPlace = (selector: string) => {
    goStart()
    setStartPlace({ selector, at: Date.now() })
  }
  const openSettings = (part: SettingsPartId | null = null) => {
    setHelpView(null)
    setSettingsFocus({ part, at: Date.now() })
    setSettingsOpen(true)
  }
  const atStart = report === null && !settingsOpen && !keptOpen && helpView === null && moving === null && formatting === null
  // The sidebar's "Backups on this computer": the page opens over the start page, and the card (if any) waits behind it.
  const openKept = () => {
    setHelpView(null)
    setSettingsOpen(false)
    setMoving(null)
    setFormatting(null)
    setKeptOpen(true)
  }
  // "Open this page in the app": Help closes, then the screen under it is asked for the page.
  const openFromHelp = (page: string) => {
    closeHelp()
    window.setTimeout(() => openPage(page), 0)
  }
  const helpScreen = helpView && (
    <HelpTab
      key={helpView.id ?? 'list'}
      startId={helpView.id}
      hasCard={report !== null}
      onClose={closeHelp}
      onOpenPage={openFromHelp}
    />
  )

  if (!help.loaded) return null
  if (help.level === null) return helpScreen ?? <HelpLevelAsk />

  return (
    <div className="app">
      <aside className="side">
        <p className="brand">RetroMaxxed</p>
        <p className="muted small brand-sub">{t('nav.brandSub')}</p>

        <nav aria-label={t('nav.start')}>
          <button className="nav-item" aria-current={atStart ? 'true' : undefined} onClick={goStart}>
            {t('nav.start')}
          </button>
        </nav>

        <nav className="cards" aria-label={t('nav.cards')}>
          <h2>{t('nav.cards')}</h2>
          <p className="sr-only" aria-live="polite">{announce}</p>
          <ul>
            {cards?.map((card) => {
              const shownHere = showSections && sideReport?.driveId === card.id && !sideReport.isSample
              return (
              <li key={card.id}>
                <button
                  className="nav-item"
                  aria-current={!sideQuiet && report?.driveId === card.id ? 'true' : undefined}
                  onClick={() => {
                    setMoving(null)
                    void window.studio.markCardSeen(card.id)
                    void open(() => window.studio.scanCard(card.id))
                  }}
                >
                  {labels.get(card.id) ?? card.name}
                </button>
                {jobLine(card.id) && <span className="muted block card-job">{jobLine(card.id)?.text}</span>}
                {kindedCards.some((k) => k.id === card.id) && (
                  <span className="muted block card-kind">
                    {[KIND_WORDS[kindedCards.find((k) => k.id === card.id)!.kind], pairingLine(pairings.get(card.id))]
                      .filter(Boolean)
                      .join('. ')}
                  </span>
                )}
                {/* The card's sections go here, under the open card (wide windows only). */}
                {shownHere && <div className={sideQuiet ? 'side-sections quiet' : 'side-sections'} ref={setSectionsEl} />}
              </li>
              )
            })}
            {sideReport?.isSample && (
              <li>
                <button className="nav-item" aria-current={!sideQuiet && report?.isSample ? 'true' : undefined} onClick={backToCard}>
                  {t('nav.sample')}
                </button>
                {showSections && <div className={sideQuiet ? 'side-sections quiet' : 'side-sections'} ref={setSectionsEl} />}
              </li>
            )}
          </ul>
          {cards?.length === 0 && !report?.isSample && <p>{t('nav.noDrives')}</p>}
          {listFailed && <p>{t('nav.listFailed')}</p>}
        </nav>

        <div className="side-bottom">
        <nav className="no-card" aria-label={t('nav.noCard')}>
          <h2>{t('nav.noCard')}</h2>
          <ul>
            <li>
              <button className="nav-item" onClick={() => goPlace('#new-cards-entry')}>
                {t('nav.setUp')}
              </button>
            </li>
            <li>
              <button className="nav-item" onClick={() => goPlace('#my-cards-title')}>
                {t('nav.myCards')}
              </button>
            </li>
            <li>
              <button className="nav-item" aria-current={keptOpen ? 'true' : undefined} onClick={openKept}>
                {t('nav.kept')}
              </button>
            </li>
          </ul>
        </nav>

        <div className="side-foot">
          <button className="link" onClick={() => openHelp()}>
            {t('nav.help')}
          </button>
          <div className="side-settings">
            <button className="link" aria-current={settingsOpen ? 'true' : undefined} onClick={() => openSettings()}>
              {t('nav.settings')}
            </button>
            <SettingsSignal />
          </div>
        </div>
        </div>
      </aside>

      <main
        aria-live="polite"
        aria-busy={scanning}
        onDragOver={(event) => {
          if (Array.from(event.dataTransfer.types).includes('Files')) event.preventDefault()
        }}
        onDrop={(event) => {
          // With a card open, the Games tab takes the drop. With none, say what to do.
          if (!Array.from(event.dataTransfer.types).includes('Files') || report !== null) return
          event.preventDefault()
          setDropNote('Open a card first, then drop your games.')
        }}
      >
        {dropNote && (
          <p className="callout" role="status">
            {dropNote}
          </p>
        )}
        {helpScreen}
        <div hidden={helpView !== null}>
        <CrashBanner />
        <PageBoundary>
        <CrashProbe />
        {problem && <p className="callout problem" role="alert">{problem}</p>}
        {problem && <ProblemHelp id="sd-card" />}
        <div hidden={settingsOpen || keptOpen}>
        {moving ? (
          <MoveFlow key={moving.driveId} card={moving} onExit={() => setMoving(null)} />
        ) : formatting ? (
          <FormatCardScreen key={formatting} systemDriveId={formatting} cardsKey={(cards ?? []).map((c) => c.id).join('\n')} onExit={() => setFormatting(null)} onFill={(id) => void fillCard(id)} />
        ) : scanning && !report ? (
          <p>Reading the card…</p>
        ) : report ? null : ejectedId ? (
          <section className="ejected">
            <h1>{ejectedId === 'sample' ? 'The sample card is closed. There is no card to take out.' : "It's safe to take the card out."}</h1>
          </section>
        ) : (
          <Welcome
            onFormat={() => setFormatting(NO_SYSTEM_CARD)}
            onSample={() => void open(() => window.studio.openSample())}
            setUp={{ cards: (cards ?? []).map((c) => setUpCard(c, labels.get(c.id) ?? c.name, kinds)), onPick: (id) => void startSetUp(id) }}
            guided={guidedOpen}
            presetCardId={guidedFirst ?? undefined}
            onGuided={onGuided}
          />
        )}
        </div>
        {/* The card pages. Always mounted: a page that is not shown is hidden, never unmounted, so a running tool keeps
            its state, and a tool that is open is not cancelled by a change of card. */}
        <div ref={pagesRef} hidden={!report || overlayOpen}>
          {pagesWithBack.map((r) => {
            const shown = report?.driveId === r.driveId
            const gone = takenOut === r.driveId
            return (
              <div key={pageKey(r.driveId)} data-page={r.driveId} hidden={!shown}>
                {gone && (
                  <p className="callout" role="status">
                    This card was taken out. Its last result stays here until you leave this page. Nothing can be written to it.
                  </p>
                )}
                <fieldset className="page-fieldset" disabled={gone}>
                  <Report
                    report={r}
                    name={r.isSample ? undefined : labels.get(r.driveId)}
                    onEjected={onEjected}
                    onMove={() => setMoving(r)}
                    onFormat={() => setFormatting(r.system.family === 'arkos-family' ? r.driveId : NO_SYSTEM_CARD)}
                    onNewCards={() => makeNewCards(r.driveId)}
                    wide={wide}
                    sections={showSections && r.driveId === sideReport?.driveId ? sectionsEl : null}
                    onSectionPick={backToCard}
                    startTool={toolFor?.driveId === r.driveId ? toolFor.tool : null}
                    onStartToolUsed={() => setToolFor(null)}
                    kind={{
                      pairing: pairings.get(r.driveId),
                      onOpenCard: (id) => {
                        setMoving(null)
                        void open(() => window.studio.scanCard(id))
                      },
                      onChanged: () => {
                        setKindVersion((v) => v + 1)
                        void open(() => window.studio.scanCard(r.driveId))
                      }
                    }}
                  />
                </fieldset>
              </div>
            )
          })}
        </div>
        {/* Always mounted, so a card plugged in while a report is open is still read in the background (#139). */}
        <div hidden={moving !== null || formatting !== null || settingsOpen || keptOpen || scanning || report !== null || ejectedId !== null || guidedOpen}>
          <MyCards drives={cards} onPlugged={setRemembered} suggest={(id) => suggestName(kinds?.find((k) => k.id === id)?.kind ?? null, cards?.find((c) => c.id === id)?.size ?? null)} />
        </div>
        </PageBoundary>
        </div>
        {keptOpen && (
          <div hidden={settingsOpen}>
            <KeptBackups onExit={goStart} />
          </div>
        )}
        {settingsOpen && <SettingsPage focus={settingsFocus} onExit={goStart} />}
      </main>
    </div>
  )
}

function Welcome({
  onSample,
  onFormat,
  setUp,
  guided,
  presetCardId,
  onGuided
}: {
  onSample: () => void
  onFormat: () => void
  setUp: { cards: SetUpCard[]; onPick: (id: string) => void }
  guided: boolean
  presetCardId?: string
  onGuided: (on: boolean) => void
}) {
  // While the guided new-cards page is open, it has the whole area: the intro and the other choices are hidden (not
  // unmounted, so the set-up keeps its place). The state lives in App, which also hides "My cards" then.
  const focused = guided
  return (
    <section className="welcome">
      <div className="welcome-intro" hidden={focused}>
        <h1>Plug in your handheld's <HelpWord id="sd-card">SD card</HelpWord></h1>
        <p>Turn the handheld off, take out the card, and put it in your computer or a card reader. It will open here by itself.</p>
        {/* Always shown: the computer asks the moment a card goes in, before the app has read it. */}
        <p className="callout">{UNREADABLE_NOTE}</p>
        <p>No card nearby?</p>
        <button className="outline" onClick={onSample}>
          Try a sample card
        </button>
        {/* Copies made over Wi-Fi need no card: the list and Save a copy work from here. */}
        <WifiCopies hideWhenEmpty run={(action, args) => window.studio.runTool('', 'wifi-copies', action, args)} />
      </div>
      {/* Not rendered (not just hidden) while the guided steps are open: the class on it would show it anyway. */}
      <SetUp
        {...setUp}
        presetCardId={presetCardId}
        onFocus={onGuided}
        extra={
          focused ? null : (
            <section className="set-up" aria-labelledby="new-games-card">
              <h2 id="new-games-card">Only a new card for games</h2>
              <p className="muted">
                Make a new card the <HelpWord id="make-games-card">games card</HelpWord>, then fill it from a folder on this computer. Your handheld's card isn't needed for this.
              </p>
              <p>
                <button className="outline" onClick={onFormat}>
                  Make a games card
                </button>
              </p>
            </section>
          )
        }
      />
    </section>
  )
}

/** A listed card as the start sees it. "Has a system" and "empty" come from the scan (cards:kinds). */
function setUpCard(card: Drive, name: string, kinds: { id: string; kind: CardLayout; empty: boolean | null }[] | null): SetUpCard {
  const found = kinds?.find((k) => k.id === card.id)
  const hasSystem = found === undefined ? null : found.kind === 'system-and-games' || found.kind === 'system-only'
  return { id: card.id, name, size: card.size, hasSystem, empty: found?.empty ?? null }
}

/** True when the window is 760 px wide or more: the sidebar lists the card's sections. Below it the sidebar folds. */
function useWideWindow(): boolean {
  const query = '(min-width: 760px)'
  const [wide, setWide] = useState(() => window.matchMedia?.(query).matches ?? true)
  useEffect(() => {
    const media = window.matchMedia?.(query)
    if (!media) return
    const on = () => setWide(media.matches)
    on()
    media.addEventListener('change', on)
    return () => media.removeEventListener('change', on)
  }, [])
  return wide
}
