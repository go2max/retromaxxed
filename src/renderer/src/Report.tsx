import { useEffect, useRef, useState, type DragEvent as ReactDragEvent } from 'react'
import { createPortal } from 'react-dom'
import { ButtonLayoutContext, type LayoutStart } from './button-layout-start'
import { CardCleanup } from './CardCleanup'
import { matchSectionShortcut, shortcutLines } from '../../core/shortcuts'
import type { AfterEject, CardLayout, CardReport, ChangeCheck, DtbFile, DtbProblem, Partition, ScreenResult } from '../../core/types'
import { afterEjectNotice } from '../../core/after-eject-words'
import { BackupTab } from './Backup'
import { GamesTab } from './Games'
import { HistoryTab } from './History'
import { HandheldTab } from './handheld/HandheldTab'
import { ClockMatch } from './handheld/ClockMatch'
import { PlayTab } from './handheld/PlayTab'
import { useHandheld, type HandheldState } from './handheld/useHandheld'
import { useProblems } from './handheld/useProblems'
import { usePlay } from './handheld/usePlay'
import { useRepairs } from './handheld/useRepairs'
import { LogsTab } from './Logs'
import { MoveEntry } from './move/MoveEntry'
import { formatSize } from './format'
import { needsDeviceReport } from '../../core/device-report'
import { DeviceReportButton } from './DeviceReport'
import { systemNameLine } from '../../core/system-name'
import { hasUnreadablePart, UNREADABLE_NOTE } from './card-notes'
import { KindSection } from './CardKind'
import type { Pairing } from '../../core/card-kind'
import { Tabs, SectionTabs, type TabId } from './Tabs'
import { ToolsTab, TOOLS_LIST, type HandedGame, type ToolStart } from './tools'
import { HelpWithPage, HelpWord } from './help/HelpWord'
import { HELP_TOOL_IDS } from './help/tool-ids'
import { OPEN_PAGE } from './help/help-events'
import { isHelpTab } from '../../core/help-pages'
import { LEAVE_TEXT } from './tools/edit-details/fields'
import { SavesTab } from './Saves'
import { KeepSavesAsk } from './KeepSavesAsk'
import { CardQuestionLine, useCardQuestion } from './CardQuestion'
import { useSaves } from './useSaves'
import { useBackup } from './useBackup'
import { useCardActions } from './useCardActions'
import { useChanges } from './useChanges'
import { useCheats } from './useCheats'
import type { BoardResult } from '../../core/board'
import { useArtwork } from './useArtwork'
import { useChecks } from './useChecks'
import { useGames } from './useGames'
import { useLogs } from './useLogs'
import { NewLifeLine } from './NewLifeLine'
import { WifiBadge } from './handheld/WifiBadge'

const SYSTEMS = {
  'arkos-family': 'ArkOS or one of its successors',
  'emuelec-family': 'EmuELEC or similar',
  unknown: 'Not recognised'
} as const

const HOLDS: Record<CardLayout, string> = {
  'system-and-games': 'The system and games',
  'system-only': 'The system only',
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
      line: 'Set up for an RK3326 or PX30 handheld',
      next: 'If your handheld starts with this card, it should be the kind this app is made for.',
      tone: 'good'
    }
  }
  if (chip.chip === 'other') {
    return {
      line: `Set up for ${chip.found}`,
      next: "This card isn't for an RK3326 or PX30 handheld. Don't install ArkOS or its successors on a handheld that starts with this card.",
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
  if (status === 'unknown') return 'Unknown panel'
  return panel ?? 'Known, no panel number'
}

/** The board line. Only a known board is named. "Can't tell" is never shown as genuine. */
function boardValue(board: BoardResult | undefined): string {
  switch (board?.answer) {
    case 'known':
      return board.board ?? "Can't tell"
    case 'likely-clone':
      return 'Likely a clone'
    case 'blank':
      return "Can't tell: blank card"
    default:
      return "Can't tell"
  }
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

function Storage({ partitions }: { partitions: Partition[] }) {
  return (
    <section className="section">
      <h2>Storage</h2>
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
  const named = found && ['certain', 'most-likely', 'cant-tell', 'handheld-said'].includes(found.status) ? found : null
  return (
    <section className="section">
      <h2>Handheld</h2>
      <ul className="rows">
        <Row label="Board" value={boardValue(report.board)} />
        <Row label="Panel" value={screenValue(screen)} />
        <Row label="Used in" value={modelsValue(screen.models)} />
        <Row label="System" value={named ? systemNameLine(named) : SYSTEMS[system.family]} />
        <Row label="This card holds" value={HOLDS[report.layout]} />
      </ul>
      <p className="muted">
        The board and panel show what this card is set up for. They may not be the screen that is actually fitted.
      </p>
      {report.board && report.board.basedOn.length > 0 && (
        <p className="muted">Based on: {report.board.basedOn.join(', ')}.</p>
      )}
      {report.board && report.board.evidence.length > 0 && <p className="muted">{report.board.evidence.join(' ')}</p>}
      {screen.models.length > 0 && <p className="muted">This narrows it down, but doesn't prove which handheld you have.</p>}
      {system.evidence.length > 0 && <p className="muted">{system.evidence.join(' ')}</p>}
      {named && <p className="muted">{named.evidence.join(' ')}</p>}
      {needsDeviceReport(report) && (
        <div>
          <DeviceReportButton report={report} />
        </div>
      )}
    </section>
  )
}

/**
 * Reads the card's history once when the Overview opens. Never acts: it only says what it found.
 * Null while the check is not known (a change is running, or the card can't be read).
 */
function useChangeCheck(driveId: string): ChangeCheck | null {
  const [check, setCheck] = useState<ChangeCheck | null>(null)
  useEffect(() => {
    let live = true
    window.studio
      .checkChanges(driveId)
      .then((result) => live && setCheck(result))
      .catch(() => live && setCheck(null))
    return () => {
      live = false
    }
  }, [driveId])
  return check
}

/** Runs once when the Overview opens, and only for a card this computer ejected. Reads only. */
function useAfterEject(driveId: string): AfterEject | null {
  const [outcome, setOutcome] = useState<AfterEject | null>(null)
  useEffect(() => {
    let live = true
    window.studio
      .afterEject(driveId)
      .then((result) => live && setOutcome(result))
      .catch(() => live && setOutcome(null))
    return () => {
      live = false
    }
  }, [driveId])
  return outcome
}

function Overview({
  report,
  onMove,
  onFormat,
  onNewCards,
  onShowHistory,
  kind,
  handheld,
  busy,
  onGoHandheld,
  hasSaves,
  onOpenSaves,
  onBlackScreen,
  onFillCard
}: {
  report: CardReport
  onMove?: () => void
  onFormat?: () => void
  onNewCards?: () => void
  /** Opens the black screen helper on the Tools tab. */
  onBlackScreen: () => void
  /** Opens "Fill this card from a folder" on the Tools tab. */
  onFillCard: () => void
  onShowHistory: (changeId: string | null) => void
  /** Whether the card has saves. The keep-a-copy question is asked only then. */
  hasSaves: boolean
  onOpenSaves: () => void
  kind?: KindProps
  handheld: HandheldState
  busy: boolean
  onGoHandheld: () => void
}) {
  const check = useChangeCheck(report.driveId)
  const afterEject = afterEjectNotice(useAfterEject(report.driveId) ?? { status: 'nothing' })
  return (
    <>
      {kind && <KindSection report={report} {...kind} />}
      <CardCleanup driveId={report.driveId} />
      {afterEject && (
        <section className="callout change-note" aria-label={afterEject.heading}>
          <p>
            <strong>{afterEject.heading}</strong>
          </p>
          {afterEject.lines.map((line) => (
            <p key={line}>{line}</p>
          ))}
        </section>
      )}
      {check && check.interrupted.length > 0 && (
        <section className="callout change-note" aria-label="A change stopped partway">
          <p>
            A change stopped partway. History can finish putting it back.{' '}
            <button type="button" className="link" onClick={() => onShowHistory(check.interrupted[0]!.id)}>
              Open History
            </button>
          </p>
        </section>
      )}
      {check && check.unreadable > 0 && (
        <section className="callout change-note" aria-label="A history record couldn't be read">
          <p>
            {check.unreadable === 1 ? 'A history record on this card' : `${check.unreadable} history records on this card`} couldn&apos;t be read, so{' '}
            {check.unreadable === 1 ? 'it is' : 'they are'} not shown. Nothing was changed. Undo can&apos;t use {check.unreadable === 1 ? 'it' : 'them'}.
          </p>
        </section>
      )}
      {/* A games card has no start-up files, so there is nothing to say about the handheld, and nothing is wrong. */}
      {report.layout !== 'games-only' && <Handheld report={report} />}
      <ClockMatch
        partitions={report.partitions}
        isSample={report.isSample}
        view={handheld}
        busy={busy}
        onGoHandheld={onGoHandheld}
      />
      <KeepSavesAsk driveId={report.driveId} isSample={report.isSample} hasSaves={hasSaves} busy={busy} onOpenSaves={onOpenSaves} />
      <Storage partitions={report.partitions} />
      <section className="section" aria-labelledby="black-entry">
        <h3 id="black-entry">Screen stays black?</h3>
        <p className="muted">Answer two questions and the helper says what is most likely wrong. It changes nothing.</p>
        <p>
          <button className="outline" onClick={onBlackScreen}>
            Open the black screen helper
          </button>
        </p>
      </section>
      {onNewCards && !report.isSample && report.system.family !== 'unknown' && (
        <section className="section" aria-labelledby="new-cards-from-this">
          <h3 id="new-cards-from-this">New cards</h3>
          <p className="muted">Make two new cards from this one: a system card and a games card. This card is only read.</p>
          <p>
            <button className="primary" onClick={onNewCards}>
              Make new cards from this one
            </button>
          </p>
        </section>
      )}
      {onMove && report.system.family === 'arkos-family' && <MoveEntry onMove={onMove} onFormat={onFormat} />}
      {!report.isSample && report.system.family !== 'arkos-family' && (
        <section className="section" aria-labelledby="games-card-entry">
          <h3 id="games-card-entry">Use this card for games</h3>
          {isGamesOrEmpty(report) && (
            <>
              <p className="muted">Fill it from a folder on this computer: games, saves and pictures. You see everything before it is copied.</p>
              <p>
                <button className="primary" onClick={onFillCard}>
                  Fill this card from a folder
                </button>
              </p>
            </>
          )}
          {onFormat && (
            <>
              <p className="muted small">A new card has to be made a games card first. That erases it. You choose the card again on the next page.</p>
              <p>
                <button className="outline" onClick={onFormat}>
                  Make a games card
                </button>
              </p>
            </>
          )}
        </section>
      )}
    </>
  )
}

/** A card that holds only games, or nothing yet: the one "Fill this card from a folder" is for. */
function isGamesOrEmpty(report: CardReport): boolean {
  return report.layout === 'games-only' || report.empty === true
}

const PROBLEM_TEXT: Record<DtbProblem, string> = {
  unreadable: "Couldn't be read",
  'too-large': 'Too large to be a hardware file. Not read',
  empty: 'Empty. Not a hardware file',
  'not-a-device-tree': 'Not a hardware file. Damaged or renamed',
  'cut-off': 'Cut off. Shorter than its header says'
}

function CopyButton({ text }: { text: string }) {
  const [note, setNote] = useState<string | null>(null)
  return (
    <>
      <button
        type="button"
        className="link small"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(text)
            setNote('Copied.')
          } catch {
            setNote("Couldn't copy. Select the text instead.")
          }
        }}
      >
        Copy
      </button>
      {note && (
        <span className="muted small" role="status">
          {' '}
          {note}
        </span>
      )}
    </>
  )
}

/** One device a file's hash is listed for, as the list gives it. */
interface DeviceMatch {
  board: string
  screen: string
  system: string
  file: string
  source: string
  confirmedBy: string
}
/** One line of the signature check, from the Hardware tool's screenFiles action, by file name. */
interface ScreenFileLine {
  name: string
  status: 'known' | 'unknown' | 'unreadable'
  matches?: DeviceMatch[]
}
/** The signature check for the whole card, or why it could not be made. */
type ListCheck = { ok: true; byName: Record<string, ScreenFileLine> } | { ok: false; reason: string }

const LIST_TEXT: Record<string, string> = {
  database: "The list of known files couldn't be read. No file was compared with it, so none is shown as known or unknown.",
  'card-unreadable': "The start-up partition couldn't be read, so the files couldn't be checked against the list.",
  'card-gone': 'The card was taken out. Put it back in and check again.',
  busy: 'Something else is using the card. Wait for it to finish, then check again.'
}

/** One line per file. Everything longer sits in Details, closed. */
function DtbRow({ file: d, line }: { file: DtbFile; line: ScreenFileLine | undefined }) {
  const matches = line?.status === 'known' ? line.matches ?? [] : []
  return (
    <li className="file hw-file">
      <div className="hw-line">
        <span className="row-name">{d.name}</span>
        <span className="muted small">
          {formatSize(d.size)}
          {d.modified ? ` · changed ${d.modified}` : ''}
        </span>
        {d.active && <span className="muted small">In use</span>}
        {d.problem && <span className="warn-text small">{PROBLEM_TEXT[d.problem]}</span>}
        {d.problem === null && line?.status === 'known' && (
          <span className="small hw-match">
            Known: {matches.map((m) => m.board).join(', ')}
          </span>
        )}
        {d.problem === null && line?.status === 'unknown' && <span className="muted small">Not in the list</span>}
      </div>
      {d.problem === null && (
        <details>
          <summary>Details</summary>
          <dl>
            <dt>Describes</dt>
            <dd>{d.model ?? 'Not stated'}</dd>
            <dt>Made for</dt>
            <dd>{d.compatible.join(', ') || 'Not stated'}</dd>
            <dt>SHA-256 of the whole file</dt>
            <dd>
              <code className="hw-hash">{d.sha256}</code> <CopyButton text={d.sha256} />
            </dd>
          </dl>
          {matches.length > 0 && (
            <div className="hw-matches">
              <p className="muted small">Listed as the same file:</p>
              {matches.map((m, i) => (
                <dl key={i}>
                  <dt>Device</dt>
                  <dd>{m.board}</dd>
                  <dt>Screen</dt>
                  <dd>{m.screen}</dd>
                  <dt>System</dt>
                  <dd>{m.system}</dd>
                  <dt>Name in the source</dt>
                  <dd>{m.file}</dd>
                  <dt>Source</dt>
                  <dd>
                    <code className="hw-hash">{m.source}</code>
                  </dd>
                  <dt>Checked by</dt>
                  <dd>{m.confirmedBy}</dd>
                </dl>
              ))}
            </div>
          )}
        </details>
      )}
    </li>
  )
}

function HardwareFiles({ report }: { report: CardReport }) {
  const [shown, setShown] = useState({ dtbs: report.dtbs, otherFiles: report.otherFiles })
  const speaker = report.board?.speakerWarning ?? null
  const [checking, setChecking] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const [list, setList] = useState<ListCheck | null>(null)

  // Compares the files with the community list in the main process. Only names and text come back.
  const checkList = async (driveId: string): Promise<ListCheck> => {
    try {
      const result = await window.studio.runTool(driveId, 'hardware-compare', 'screenFiles')
      if (!result.ok) return { ok: false, reason: result.reason }
      const lines = (result.value as { lines: ScreenFileLine[] }).lines
      return { ok: true, byName: Object.fromEntries(lines.map((l) => [l.name, l])) }
    } catch {
      return { ok: false, reason: 'failed' }
    }
  }

  // A different card, or a new scan of this one, replaces what was shown.
  useEffect(() => {
    let alive = true
    setShown({ dtbs: report.dtbs, otherFiles: report.otherFiles })
    setNote(null)
    setList(null)
    void checkList(report.driveId).then((result) => {
      if (alive) setList(result)
    })
    return () => {
      alive = false
    }
  }, [report])

  const checkAgain = async () => {
    setChecking(true)
    setNote(null)
    try {
      // The sample card isn't a real drive, so it is opened again instead.
      const next = report.isSample ? await window.studio.openSample() : await window.studio.scanCard(report.driveId)
      if (!next) setNote('That card is no longer connected. Plug it back in to check again.')
      else {
        setShown({ dtbs: next.dtbs, otherFiles: next.otherFiles })
        setList(await checkList(next.driveId))
        setNote('Checked again. Nothing on the card was changed.')
      }
    } catch {
      setNote("That didn't work. Try again, and check the card is still in.")
    } finally {
      setChecking(false)
    }
  }

  return (
    <div className="hw">
      {speaker && <p className="callout">{speaker}</p>}
      <p className="muted">
        These .dtb files tell the system which screen and parts the handheld has. Keep a copy of them before you change anything.
      </p>
      <p className="hw-actions">
        <button type="button" className="outline" disabled={checking} onClick={checkAgain}>
          {checking ? 'Checking…' : 'Check again'}
        </button>
        {note && (
          <span className="muted small" role="status">
            {note}
          </span>
        )}
      </p>
      {list && !list.ok && <p className="warn-text small">{LIST_TEXT[list.reason] ?? "The files couldn't be checked against the list. Try again."}</p>}
      {shown.dtbs.length === 0 ? (
        <p>No <HelpWord id="dtb">DTB</HelpWord> found.</p>
      ) : (
        <div className="hw-list" role="region" aria-label="Hardware files" tabIndex={0}>
          <ul className="rows">
            {shown.dtbs.map((d) => (
              <DtbRow key={d.name} file={d} line={list?.ok ? list.byName[d.name] : undefined} />
            ))}
          </ul>
        </div>
      )}
      {shown.otherFiles.length > 0 && (
        <section className="hw-other" aria-label="Other files on the start-up partition">
          <h2>Other files on BOOT</h2>
          <p className="muted small">Listed so you can see them. They are not read.</p>
          <div className="hw-list" role="region" aria-label="Other start-up files" tabIndex={0}>
            <ul className="rows">
              {shown.otherFiles.map((f) => (
                <li key={f.path} className="file hw-line">
                  <span className="row-name">{f.path}</span>
                  <span className="muted small">
                    {formatSize(f.size)}
                    {f.modified ? ` · changed ${f.modified}` : ''}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </section>
      )}
      {needsDeviceReport(report) && (
        <div>
          <DeviceReportButton report={report} />
        </div>
      )}
    </div>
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
  name,
  onEjected,
  onMove,
  onFormat,
  onNewCards,
  startTool: openTool = null,
  onStartToolUsed,
  kind,
  wide = false,
  sections = null,
  onSectionPick
}: {
  report: CardReport
  /** The card's name as the card list shows it, so one card never has two names. The sample keeps its own title. */
  name?: string
  /** Opens the guided "Set up my new cards" steps with this card in the first step. Not offered on a sample. */
  onNewCards?: () => void
  /** A tool to open as soon as this report shows (the games card just made is filled next). Used once. */
  startTool?: string | null
  onStartToolUsed?: () => void
  onEjected: (driveId: string) => void
  onMove: () => void
  onFormat?: () => void
  kind?: KindProps
  /** A wide window: the sections go in the sidebar, under this card, and the bar above the page is left out. */
  wide?: boolean
  /** The sidebar place for the sections of this card, when it is on screen. Null: none here. */
  sections?: HTMLElement | null
  /** A section clicked in the sidebar: the page shows this card again first (Settings, Help or Start may be open). */
  onSectionPick?: () => void
}) {
  const [tab, setTab] = useState<TabId>(openTool !== null ? 'tools' : 'overview')
  // A game's "Button layout" link: the Handheld tab opens with that game chosen.
  const [layoutStart, setLayoutStart] = useState<LayoutStart | null>(null)
  // A tool open on the Tools tab shows its own help line; the card page's line is left out then.
  const [toolOpen, setToolOpen] = useState(openTool !== null)
  useEffect(() => {
    const on = (event: Event) => setToolOpen((event as CustomEvent<boolean>).detail === true)
    window.addEventListener('studio:tool-open', on)
    return () => window.removeEventListener('studio:tool-open', on)
  }, [])
  // A card notice's "Back up this card" button asks for the Backup tab.
  useEffect(() => {
    const showBackup = () => setTab('backup')
    window.addEventListener('studio:show-backup', showBackup)
    return () => window.removeEventListener('studio:show-backup', showBackup)
  }, [])
  // Asks the Tools tab to open one tool. A new object each time, so asking again for the same tool works.
  const [toolRequest, setToolRequest] = useState<{ id: string; picked?: HandedGame[]; start?: ToolStart } | null>(openTool !== null ? { id: openTool } : null)
  useEffect(() => {
    if (openTool !== null) onStartToolUsed?.()
    // Only when the report first shows.
  }, [])
  // A request is used once: leaving the Tools tab clears it, so coming back does not open the tool again.
  useEffect(() => {
    if (tab !== 'tools') setToolRequest(null)
  }, [tab])
  // Set by the open tool while it holds choices. Its state is dropped when the tab changes, so ask first.
  const toolsUnsaved = useRef(false)
  const changeTab = (next: TabId) => {
    if (next === tab) return
    if (tab === 'tools' && toolsUnsaved.current && !window.confirm(LEAVE_TEXT)) return
    setTab(next)
  }
  // Tool screens ask for a tab by name (for example the Backup button in Card health history). No tool gets a path.
  useEffect(() => {
    const open = (event: Event) => {
      const id = (event as CustomEvent<unknown>).detail
      if (id === 'backup' || id === 'overview' || id === 'saves' || id === 'games') setTab(id)
    }
    window.addEventListener('studio:open-tab', open)
    return () => window.removeEventListener('studio:open-tab', open)
  }, [])
  // "Open this page in the app" from the Help tab: a card tab, or a tool (which opens on the Tools tab).
  const [startTool, setStartTool] = useState<string | null>(null)
  useEffect(() => {
    const open = (event: Event) => {
      const id = (event as CustomEvent<unknown>).detail
      if (typeof id !== 'string') return
      if (isHelpTab(id)) {
        setStartTool(null)
        setTab(id as TabId)
      } else if (HELP_TOOL_IDS.includes(id)) {
        setStartTool(id)
        setTab('tools')
      }
    }
    window.addEventListener(OPEN_PAGE, open)
    return () => window.removeEventListener(OPEN_PAGE, open)
  }, [])
  const [boxNoteHidden, setBoxNoteHidden] = useState(readBoxNoteHidden)
  // Each card and each tab starts at the top of the page.
  useEffect(() => {
    window.scrollTo(0, 0)
  }, [tab, report.driveId])
  // Ctrl+1 to Ctrl+4 (Cmd on Mac) jump to a section. Not while typing in a field.
  useEffect(() => {
    const isMac = navigator.platform.toLowerCase().includes('mac')
    const onKey = (event: globalThis.KeyboardEvent) => {
      const target = event.target instanceof HTMLElement ? event.target : null
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return
      const id = matchSectionShortcut(event, isMac)
      if (!id) return
      event.preventDefault()
      setTab(id)
      document.getElementById(`tab-${id}`)?.focus()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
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
  const cardQuestion = useCardQuestion(report.driveId)
  // Copies of saves are kept by default, unless turned off for this card or for every card (see KeepSavesAsk).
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

  // A tool may have added, moved or taken back games. The lists held here are read again when they are next shown; the old
  // list stays on screen until then, so nothing flickers.
  const toolRan = useRef(false)
  const reloadGames = games.library === null ? null : games.reload
  useEffect(() => {
    if (tab === 'tools' || !toolRan.current) return
    toolRan.current = false
    reloadGames?.()
    void changes.refreshHistory()
  }, [tab])
  // "Tools" pressed while a tool is on screen goes back to the list. Coming back from Settings or Help, the tool stays open.
  const pickSection = (id: TabId) => {
    const toolsShown = document.getElementById('panel-tools')?.offsetParent != null
    onSectionPick?.()
    if (id === 'tools' && tab === 'tools' && toolsShown) window.dispatchEvent(new CustomEvent(TOOLS_LIST, { detail: report.driveId }))
    else changeTab(id)
  }
  const [dropRefused, setDropRefused] = useState<string | null>(null)
  const addGames = (start: ToolStart) => {
    setDropRefused(null)
    setToolRequest({ id: 'game-importer', start })
    setTab('tools')
  }
  const dropHere = (event: ReactDragEvent) =>
    tab !== 'tools' && Array.from(event.dataTransfer.types).includes('Files') && !(event.target as Element).closest('.games')

  return (
    <article
      className="card-view"
      onDragOver={(event) => {
        if (dropHere(event)) event.preventDefault()
      }}
      onDrop={(event) => {
        // The Games list and the tools take their own drops. Anywhere else on the card's page, a drop adds games too.
        if (!dropHere(event)) return
        event.preventDefault()
        void window.studio.dropGames(report.driveId).then((result) => {
          setDropRefused(result.ok ? null : result.reason)
          if (result.ok) addGames('dropped')
        })
      }}
    >
      {dropRefused && (
        <p className="callout" role="status">
          {dropRefused}
        </p>
      )}
      <header className="card-head">
        <div className="card-title">
          <h1>{name ?? report.title}</h1>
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
        <CardQuestionLine question={cardQuestion.question} />
        {!report.isSample && <WifiBadge driveId={report.driveId} />}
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
        {cardActions.eject === 'busy' && (
          <p className="callout card-msg" role="status">
            A change is still writing to the card. Wait for it to finish, then eject again. Nothing was ejected.
          </p>
        )}
        {cardActions.eject === 'in-use' && cardActions.ejectTool && (
          <div className="callout card-msg" role="status">
            <p>{cardActions.ejectTool.job} is still running on this card. Stop it, then eject again.</p>
            <button className="outline" onClick={() => void cardActions.stopTool()}>
              Stop {cardActions.ejectTool.job.toLowerCase()}
            </button>
          </div>
        )}
        {cardActions.eject === 'in-use' && !cardActions.ejectTool && (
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

      <details className="shortcuts">
        <summary>Keyboard shortcuts</summary>
        <ul>
          {shortcutLines(navigator.platform.toLowerCase().includes('mac')).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </details>

      <NewLifeLine
        driveId={report.driveId}
        onOpen={() => {
          setToolRequest({ id: 'card-health' })
          setTab('tools')
        }}
      />
      {!(tab === 'tools' && toolOpen) && <HelpWithPage page={tab} />}
      {wide && sections && createPortal(<SectionTabs value={tab} onChange={pickSection} vertical />, sections)}
      <Tabs
        value={tab}
        onChange={changeTab}
        bar={!wide}
        panels={{
          overview: (
            <Overview
              report={report}
              onMove={onMove}
              onFormat={onFormat}
              onNewCards={onNewCards}
              onShowHistory={showHistory}
              kind={kind}
              handheld={handheld}
              busy={changes.applying || changes.undoing !== null}
              onGoHandheld={() => setTab('handheld')}
              hasSaves={saves.view.status === 'ready' && saves.view.view.saves.length > 0}
              onOpenSaves={() => setTab('saves')}
              onBlackScreen={() => {
                setToolRequest({ id: 'black-screen' })
                setTab('tools')
              }}
              onFillCard={() => {
                setToolRequest({ id: 'fill-from-folder' })
                setTab('tools')
              }}
            />
          ),
          games: (
            <ButtonLayoutContext.Provider value={(start) => { setLayoutStart(start); setTab('handheld') }}>
              <GamesTab
                driveId={report.driveId}
                view={games}
                artwork={artwork}
                changes={changes}
                cheats={cheats}
                problems={problems}
                onOpenBackup={showBackup}
                onShowHistory={showHistory}
                onAddGames={addGames}
              />
            </ButtonLayoutContext.Provider>
          ),
          saves: (
            <SavesTab
              driveId={report.driveId}
              saves={saves}
              onOpenHistory={() => setTab('history')}
              onTurnOnAutosave={() => {
                handheld.startAutosave()
                setTab('handheld')
              }}
            />
          ),
          backup: <BackupTab driveId={report.driveId} view={backup} busy={changes.applying || changes.undoing !== null} checks={checks} />,
          handheld: <HandheldTab view={handheld} driveId={report.driveId} onOpenBackup={showBackup} onOpenGames={() => setTab('games')} layoutStart={layoutStart} />,
          play: (
            <PlayTab
              view={play}
              onGoTo={() => setTab('handheld')}
              onSetAside={(game) => {
                changes.previewGames([game])
                setTab('games')
              }}
              onMove={(game) => {
                // Opens Collections with this game already picked. Nothing is saved until the person saves there.
                setToolRequest({ id: 'collections', picked: [game] })
                setTab('tools')
              }}
            />
          ),
          history: <HistoryTab changes={changes} repairs={repairs} />,
          logs: <LogsTab view={logs} onGoTo={(tab) => setTab(tab)} />,
          tools: <ToolsTab driveId={report.driveId} unsaved={toolsUnsaved} startTool={startTool} request={toolRequest} onRan={() => void (toolRan.current = true)} />,
          files: <HardwareFiles report={report} />
        }}
      />
      <p className="sr-only" aria-live="polite">
        {changes.announcement}
      </p>
    </article>
  )
}
