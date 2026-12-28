import { useEffect, useState } from 'react'
import type { CardLayout, CardReport, Partition, ScreenResult } from '../../core/types'
import { BackupTab } from './Backup'
import { GamesTab } from './Games'
import { HistoryTab } from './History'
import { HandheldTab } from './handheld/HandheldTab'
import { PlayTab } from './handheld/PlayTab'
import { useHandheld } from './handheld/useHandheld'
import { useProblems } from './handheld/useProblems'
import { usePlay } from './handheld/usePlay'
import { useRepairs } from './handheld/useRepairs'
import { LogsTab } from './Logs'
import { MoveEntry } from './move/MoveEntry'
import { formatSize } from './format'
import { systemNameLine } from '../../core/system-name'
import { hasUnreadablePart, UNREADABLE_NOTE } from './card-notes'
import { KindSection } from './CardKind'
import type { Pairing } from '../../core/card-kind'
import { Tabs, type TabId } from './Tabs'
import { ToolsTab } from './tools'
import { SavesTab } from './Saves'
import { useSaves } from './useSaves'
import { useBackup } from './useBackup'
import { useCardActions } from './useCardActions'
import { useChanges } from './useChanges'
import { useCheats } from './useCheats'
import { useArtwork } from './useArtwork'
import { useChecks } from './useChecks'
import { useGames } from './useGames'
import { useLogs } from './useLogs'

const SYSTEMS = {
  'arkos-family': 'ArkOS or one of its successors',
  'emuelec-family': 'EmuELEC or similar',
  unknown: 'Not recognised'
} as const

const HOLDS: Record<CardLayout, string> = {
  'system-and-games': 'The system and games',
  'system-only': 'The system. Games may be on a second card',
  'games-only': 'Only games',
  unknown: 'Not sure'
}

/** What the card list tells the report about the other card. Ids and kinds only. */
export interface KindProps {
  pairing: Pairing | undefined
  onOpenCard: (id: string) => void
  onChanged: () => void
}

const MAX_MODELS = 8
const BOX_NOTE_KEY = 'rk3326-studio.boxCardNoteHidden'

type Tone = 'good' | 'bad' | 'unknown' | 'neutral'

function verdict({ chip, layout }: CardReport): { line: string; next: string; tone: Tone } {
  if (layout === 'games-only') {
    return {
      line: 'Second card with games',
      next: 'This card holds only games. The one that starts your handheld is the other card.',
      tone: 'neutral'
    }
  }
  if (chip.chip === 'rk3326') {
    return {
      line: 'Set up for an RK3326 handheld',
      next: 'If your handheld starts with this card, it should be the kind this app is made for.',
      tone: 'good'
    }
  }
  if (chip.chip === 'other') {
    return {
      line: `Set up for ${chip.found}`,
      next: "This card isn't for an RK3326 handheld. Don't install ArkOS or its successors on a handheld that starts with this card.",
      tone: 'bad'
    }
  }
  return {
    line: 'Not sure what this card is for',
    next: "We'd rather say so than guess. Don't install a new system until you know which board you have.",
    tone: 'unknown'
  }
}

/** The partition that holds the games. */
function isGamesPartition(p: Partition): boolean {
  return /^(easyroms|eeroms|roms2)$/i.test(p.label ?? '')
}

function screenValue({ status, panel }: ScreenResult): string {
  if (status === 'conflict') return 'The files disagree'
  if (status === 'unknown') return 'Not recognised'
  return panel ?? 'Recognised, no panel number'
}

function modelsValue(models: string[]): string {
  if (models.length === 0) return 'Not known'
  const shown = models.slice(0, MAX_MODELS).join(', ')
  const more = models.length - MAX_MODELS
  return more > 0 ? `${shown} and ${more} more` : shown
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <li>
      <span className="row-name">{label}</span>
      <span className="value">{value}</span>
    </li>
  )
}

function ReportDeviceButton() {
  return (
    <button className="outline" onClick={() => void window.studio.reportDevice()}>
      Tell the project about this handheld
    </button>
  )
}

function Storage({ partitions }: { partitions: Partition[] }) {
  return (
    <section className="section">
      <h3>Storage</h3>
      {partitions.length === 0 ? (
        <>
          <p className="muted">This computer can't open any part of this card.</p>
          <p className="muted">{UNREADABLE_NOTE}</p>
        </>
      ) : (
        <>
          <div className="storage" aria-hidden="true">
            {partitions.map((p, i) => (
              <span
                key={i}
                className={isGamesPartition(p) ? 'segment games' : `segment grey-${i % 3}`}
                style={{ flexGrow: p.size ?? 0 }}
              />
            ))}
          </div>
          <ul className="rows">
            {partitions.map((p, i) => (
              <li key={i}>
                <div>
                  <span className="row-name">{p.label ?? 'No name'}</span>
                  {!p.mountPath && <span className="muted block">Can't be opened by this computer</span>}
                </div>
                <span className="figure">{formatSize(p.size)}</span>
              </li>
            ))}
          </ul>
          {hasUnreadablePart(partitions) && <p className="muted">{UNREADABLE_NOTE}</p>}
        </>
      )}
    </section>
  )
}

function Handheld({ report }: { report: CardReport }) {
  const { screen, system } = report
  // The exact system, only when something on the card points to one. Otherwise the family is all that's shown.
  const found = report.systemName
  const named = found && ['certain', 'most-likely', 'cant-tell'].includes(found.status) ? found : null
  return (
    <section className="section">
      <h3>Handheld</h3>
      <ul className="rows">
        <Row label="Screen" value={screenValue(screen)} />
        <Row label="Used in" value={modelsValue(screen.models)} />
        <Row label="System" value={named ? systemNameLine(named) : SYSTEMS[system.family]} />
        <Row label="This card holds" value={HOLDS[report.layout]} />
      </ul>
      {screen.models.length > 0 && <p className="muted">This narrows it down, but doesn't prove which handheld you have.</p>}
      {system.evidence.length > 0 && <p className="muted">{system.evidence.join(' ')}</p>}
      {named && <p className="muted">{named.evidence.join(' ')}</p>}
      {screen.status === 'unknown' && !report.isSample && (
        <p>
          <ReportDeviceButton />
        </p>
      )}
    </section>
  )
}

function Overview({
  report,
  onMove,
  kind
}: {
  report: CardReport
  onMove?: () => void
  kind?: KindProps
}) {
  return (
    <>
      {kind && <KindSection report={report} {...kind} />}
      <Handheld report={report} />
      <Storage partitions={report.partitions} />
      {onMove && report.system.family === 'arkos-family' && <MoveEntry onMove={onMove} />}
    </>
  )
}

function HardwareFiles({ report }: { report: CardReport }) {
  return (
    <>
      <p className="muted">
        These .dtb files tell the system which screen and parts the handheld has. Keep a copy of them before you change anything.
      </p>
      {report.dtbs.length === 0 && <p>None found.</p>}
      {report.dtbs.length > 0 && (
        <ul className="rows">
          {report.dtbs.map((d) => (
            <li key={d.name} className="file">
              <div>
                <span className="row-name">{d.name}</span>{' '}
                {d.active && <span className="muted">In use</span>}
                {!d.readable && <span className="warn-text">Couldn't be read</span>}
                {d.sha256 && (
                  <details>
                    <summary>Details</summary>
                    <dl>
                      <dt>Describes</dt>
                      <dd>{d.model ?? 'Not stated'}</dd>
                      <dt>Made for</dt>
                      <dd>{d.compatible.join(', ') || 'Not stated'}</dd>
                      <dt>SHA-256</dt>
                      <dd>
                        <code>{d.sha256}</code>
                      </dd>
                    </dl>
                  </details>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {!report.isSample && (
        <p>
          <ReportDeviceButton />
        </p>
      )}
    </>
  )
}

function readBoxNoteHidden(): boolean {
  try {
    return localStorage.getItem(BOX_NOTE_KEY) === '1'
  } catch {
    return false
  }
}

function rememberBoxNoteHidden(): void {
  try {
    localStorage.setItem(BOX_NOTE_KEY, '1')
  } catch {
    // Without storage the note simply comes back next time.
  }
}

export function Report({
  report,
  onEjected,
  onMove,
  kind
}: {
  report: CardReport
  onEjected: (driveId: string) => void
  onMove: () => void
  kind?: KindProps
}) {
  const [tab, setTab] = useState<TabId>('overview')
  const [boxNoteHidden, setBoxNoteHidden] = useState(readBoxNoteHidden)
  // Each card and each tab starts at the top of the page.
  useEffect(() => {
    window.scrollTo(0, 0)
  }, [tab, report.driveId])
  // Held here, not in the tab, so a backup keeps going and its result stays when the tab changes.
  const backup = useBackup(report.driveId)
  // Backup checks are kept here for the same reason.
  const checks = useChecks(report.driveId, backup.reloadBackups)
  // Same for the Games tab: its search and filters are kept here too.
  const games = useGames(report.driveId)
  // Artwork: the check and its choices are kept here too, so switching tabs doesn't check the card again.
  const artwork = useArtwork(report.driveId)
  // Setting games aside: the selection, the preview and the history are kept here for the same reason.
  const changes = useChanges(report.driveId, games.reload)
  const cardActions = useCardActions(report.driveId, onEjected)
  // Saves: the view, copies and putting back are kept here, so switching tabs doesn't read the card again.
  const saves = useSaves(report.driveId, changes.refreshHistory)
  const keepOnNow = saves.keepOn === true
  // Copies of saves are kept when a card's report opens, if the switch is on. This only reads the card.
  useEffect(() => {
    if (keepOnNow) void saves.keepNow()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [report.driveId, keepOnNow])
  // Logs: the choices, search and opened logs are kept here too, so switching tabs doesn't read the card again.
  const logs = useLogs(report.driveId)
  // Cheats: the open game and its unsaved codes are kept here, so switching tabs keeps them.
  const cheats = useCheats(report.driveId)
  // Problems, the handheld's settings, Play and the repair ledger: each is kept here so switching tabs doesn't read the card again.
  const problems = useProblems(report.driveId, games.reload)
  const handheld = useHandheld(report.driveId)
  const play = usePlay(report.driveId)
  const repairs = useRepairs(report.driveId)
  const { line, next, tone } = verdict(report)

  const holdsSystem = report.layout === 'system-and-games' || report.layout === 'system-only'
  const showBoxNote = holdsSystem && !report.isSample && !boxNoteHidden
  const hideBoxNote = () => {
    rememberBoxNoteHidden()
    setBoxNoteHidden(true)
  }

  const showBackup = () => setTab('backup')
  const showHistory = (changeId: string | null) => {
    changes.setFocusChangeId(changeId)
    setTab('history')
  }

  const ejecting = cardActions.eject === 'ejecting'

  return (
    <article className="card-view">
      <header className="card-head">
        <div className="card-title">
          <h1>{report.title}</h1>
          <div className="card-actions">
            <button className="outline" onClick={() => void cardActions.copyReport()}>
              Copy card report
            </button>
            <button className="outline" disabled={ejecting} onClick={() => void cardActions.ejectCard()}>
              {ejecting ? 'Ejecting…' : 'Eject'}
            </button>
          </div>
        </div>
        <p className="status">
          <span className="dot" data-tone={tone} aria-hidden="true" />
          <span>{line}</span>
        </p>
        <p className="muted">{next}</p>
        {cardActions.copy === 'copied' && (
          <p className="muted card-msg" role="status">
            Copied. Paste it where you're asking for help. It has no game names or personal details.
          </p>
        )}
        {cardActions.copy === 'failed' && (
          <p className="callout card-msg" role="status">
            The report couldn't be copied. Try again.
          </p>
        )}
        {cardActions.eject === 'in-use' && (
          <p className="callout card-msg" role="status">
            Something is still using the card. Close any open files or folders on it and try again.
          </p>
        )}
        {cardActions.eject === 'failed' && (
          <p className="callout card-msg" role="status">
            The card couldn't be ejected. Use your computer's own eject option.
          </p>
        )}
      </header>

      {showBoxNote && (
        <section className="callout box-note">
          <p>
            Is this the card that came in the box? Those often fail early. Copy it to a good-quality card and keep it as a
            spare.
          </p>
          <p>
            <button className="link" onClick={hideBoxNote}>
              Got it
            </button>
          </p>
        </section>
      )}
      {report.cloneHint && <p className="callout">{report.cloneHint}</p>}
      {report.notes.map((note) => (
        <p className="muted note" key={note}>
          {note}
        </p>
      ))}

      <Tabs
        value={tab}
        onChange={setTab}
        panels={{
          overview: <Overview report={report} onMove={onMove} kind={kind} />,
          games: (
            <GamesTab
              driveId={report.driveId}
              view={games}
              artwork={artwork}
              changes={changes}
              cheats={cheats}
              problems={problems}
              onOpenBackup={showBackup}
              onShowHistory={showHistory}
            />
          ),
          saves: <SavesTab driveId={report.driveId} saves={saves} onOpenHistory={() => setTab('history')} />,
          backup: <BackupTab view={backup} busy={changes.applying || changes.undoing !== null} checks={checks} />,
          handheld: <HandheldTab view={handheld} />,
          play: <PlayTab view={play} onGoTo={() => setTab('handheld')} />,
          history: <HistoryTab changes={changes} repairs={repairs} />,
          logs: <LogsTab view={logs} onGoTo={(tab) => setTab(tab)} />,
          tools: <ToolsTab driveId={report.driveId} />,
          files: <HardwareFiles report={report} />
        }}
      />
      <p className="sr-only" aria-live="polite">
        {changes.announcement}
      </p>
    </article>
  )
}
