import { useEffect, useState } from 'react'
import type { CardReport, Partition } from '../../core/types'
import { BackupTab } from './Backup'
import { GamesTab } from './Games'
import { HistoryTab } from './History'
import { formatSize } from './format'
import { Tabs, type TabId } from './Tabs'
import { useBackup } from './useBackup'
import { useChanges } from './useChanges'
import { useGames } from './useGames'

const SYSTEMS = {
  'arkos-family': 'ArkOS or one of its successors',
  'emuelec-family': 'EmuELEC or similar',
  unknown: 'Not recognised'
} as const

type Tone = 'good' | 'bad' | 'unknown'

function verdict({ chip }: CardReport): { line: string; next: string; tone: Tone } {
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
  return /^(easyroms|eeroms)$/i.test(p.label ?? '')
}

function Storage({ partitions }: { partitions: Partition[] }) {
  return (
    <section className="section">
      <h3>Storage</h3>
      {partitions.length === 0 ? (
        <p className="muted">No partitions found.</p>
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
        </>
      )}
    </section>
  )
}

function Overview({ report }: { report: CardReport }) {
  return (
    <>
      <Storage partitions={report.partitions} />
      <section className="section">
        <h3>System</h3>
        <p>{SYSTEMS[report.system.family]}</p>
        <p className="muted">{report.system.evidence.join(' ')}</p>
      </section>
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
          <button className="outline" onClick={() => void window.studio.reportDevice()}>
            Tell the project about this handheld
          </button>
        </p>
      )}
    </>
  )
}

export function Report({ report }: { report: CardReport }) {
  const [tab, setTab] = useState<TabId>('overview')
  // Each card and each tab starts at the top of the page.
  useEffect(() => {
    window.scrollTo(0, 0)
  }, [tab, report.driveId])
  // Held here, not in the tab, so a backup keeps going and its result stays when the tab changes.
  const backup = useBackup(report.driveId)
  // Same for the Games tab: its search and filters are kept here too.
  const games = useGames(report.driveId)
  // Setting games aside: the selection, the preview and the history are kept here for the same reason.
  const changes = useChanges(report.driveId, games.reload)
  const { line, next, tone } = verdict(report)

  const showBackup = () => setTab('backup')
  const showHistory = (changeId: string | null) => {
    changes.setFocusChangeId(changeId)
    setTab('history')
  }

  return (
    <article className="card-view">
      <header className="card-head">
        <h1>{report.title}</h1>
        <p className="status">
          <span className="dot" data-tone={tone} aria-hidden="true" />
          <span>{line}</span>
        </p>
        <p className="muted">{next}</p>
      </header>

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
          overview: <Overview report={report} />,
          games: <GamesTab view={games} changes={changes} onOpenBackup={showBackup} onShowHistory={showHistory} />,
          backup: <BackupTab view={backup} busy={changes.applying || changes.undoing !== null} />,
          history: <HistoryTab changes={changes} />,
          files: <HardwareFiles report={report} />
        }}
      />
      <p className="sr-only" aria-live="polite">
        {changes.announcement}
      </p>
    </article>
  )
}
