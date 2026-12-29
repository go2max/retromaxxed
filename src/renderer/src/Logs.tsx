import { useEffect, useId, useMemo, useRef, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import type { LogFile, LogLine } from '../../core/types'
import { countsText, lineDomId, LINE_STEP, visibleLines, type MergedFinding } from './logView'
import type { LogsView } from './useLogs'

const WHEN = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

const GO_TO: Record<'backup' | 'games', string> = { backup: 'Go to Backup', games: 'Go to Games' }

function whenText(log: LogFile): string {
  return log.modified === null ? 'Date unknown' : WHEN.format(new Date(log.modified))
}

/** The text with every match wrapped in a mark. Text only: nothing here is parsed as HTML. */
function marked(text: string, query: string): ReactNode {
  const needle = query.trim()
  if (!needle) return text
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return text.split(new RegExp(`(${escaped})`, 'gi')).map((part, i) => (i % 2 === 1 ? <mark key={i}>{part}</mark> : part))
}

function LogLineRow({ logId, line, query, hit }: { logId: string; line: LogLine; query: string; hit: boolean }) {
  const label = line.level === 'error' ? 'Error: ' : line.level === 'warning' ? 'Warning: ' : null
  return (
    <div
      id={lineDomId(logId, line.n)}
      tabIndex={-1}
      className={hit ? 'log-line hit' : 'log-line'}
      data-level={line.level ?? undefined}
    >
      <span className="log-n">{line.n}</span>
      <span className="log-text">
        {label && <span className="sr-only">{label}</span>}
        {marked(line.text, query)}
      </span>
    </div>
  )
}

/** One log's lines, in pieces of LINE_STEP. Links to lines not yet shown open the piece that holds them. */
function LogLines({ log, view }: { log: LogFile; view: LogsView }) {
  const lines = visibleLines(log, view.onlyProblems, view.query)
  const count = view.shown[log.id] ?? LINE_STEP
  const rows = lines.slice(0, count)
  const hitN = view.jump?.logId === log.id ? view.jump.n : null
  if (lines.length === 0) return <p className="muted">No lines match.</p>
  return (
    <>
      <div className="log-lines">
        {rows.map((line) => (
          <LogLineRow key={line.n} logId={log.id} line={line} query={view.query} hit={line.n === hitN} />
        ))}
      </div>
      {lines.length > count && (
        <p className="show-more">
          <button type="button" className="outline" onClick={() => view.showMore(log.id)}>
            Show more lines
          </button>{' '}
          <span className="muted small">{(lines.length - count).toLocaleString()} more</span>
        </p>
      )}
    </>
  )
}

/** The heading, notes and lines of one log. Used by both views. */
function LogSection({ log, view }: { log: LogFile; view: LogsView }) {
  return (
    <section className="log-section" aria-label={log.name}>
      <h3 className="log-name">{log.name}</h3>
      <p className="muted small">
        {log.fileName} · {whenText(log)} · {countsText(log)}
      </p>
      {log.cut && <p className="muted small">Only the newest part is shown.</p>}
      <LogLines log={log} view={view} />
    </section>
  )
}

function Finding({ finding, view, onGoTo }: { finding: MergedFinding; view: LogsView; onGoTo: (tab: 'backup' | 'games') => void }) {
  return (
    <li className="finding">
      <h3 className="finding-title">
        <span className="dot" data-tone={finding.goTo === 'backup' ? 'unknown' : undefined} aria-hidden="true" />
        <span>{finding.title}</span>
      </h3>
      <p className="muted finding-meaning">{finding.meaning}</p>
      <p className="finding-label">Things to try</p>
      <ol className="fixes">
        {finding.fixes.map((fix) => (
          <li key={fix}>{fix}</li>
        ))}
      </ol>
      <p className="muted small finding-from">
        Found in{' '}
        {finding.sources.map((source, i) => (
          <span key={source.log.id}>
            {i > 0 && '; '}
            {source.log.name}:{' '}
            {source.lines.map((n, j) => (
              <span key={n}>
                {j > 0 && ', '}
                <button type="button" className="link" onClick={() => view.jumpTo(source.log.id, n)}>
                  line {n}
                </button>
              </span>
            ))}
          </span>
        ))}
        {finding.count > finding.sources.reduce((sum, s) => sum + s.lines.length, 0) && ' and more'}
      </p>
      {finding.goTo && (
        <p>
          <button type="button" className="link" onClick={() => onGoTo(finding.goTo!)}>
            {GO_TO[finding.goTo]}
          </button>
        </p>
      )}
    </li>
  )
}

/**
 * Shown when no log was found. The steps are RetroArch's own menu steps from the libretro docs. The menu
 * names can differ on other systems, and this app can't tell which system the card is for, so it says so.
 */
function LogGuide() {
  const headId = useId()
  return (
    <section className="logs-guide" aria-labelledby={headId}>
      <h2 id={headId} className="logs-h">
        How to turn on logging
      </h2>
      <p className="muted">
        RetroArch keeps a log only when logging is on. Turn it on, play the game until it fails, then check again. Each
        new start can overwrite the old log, so check straight after the failure.
      </p>
      <ol className="logs-steps">
        <li>Open RetroArch and go to Settings.</li>
        <li>Choose Logging.</li>
        <li>Turn on Logging Verbosity.</li>
        <li>Turn on Log to File.</li>
      </ol>
      <p className="muted">
        The log is written to the system logs folder, which you can see under Directory in the same settings. This app can't tell which
        system this card is for, so the menu names above are the general RetroArch ones. They can differ on your system.
      </p>
      <p>
        <strong>Turn it off again:</strong> go back to Settings, then Logging, and turn off Log to File and Logging
        Verbosity. A log written all the time wears the card.
      </p>
      <p className="muted small">
        EmulationStation writes its own log, es_log.txt, with no setting to change. This app does not change it.
      </p>
      <p className="muted small">
        Source:{' '}
        <a href="https://docs.libretro.com/guides/generating-retroarch-logs/" target="_blank" rel="noreferrer">
          Generating Logs, libretro docs
        </a>
      </p>
    </section>
  )
}

export function LogsTab({ view, onGoTo }: { view: LogsView; onGoTo: (tab: 'backup' | 'games') => void }) {
  const { ensureLoaded, report, logs, findings, notes, mode, setMode, selected, select, onlyProblems, query } = view
  const radioName = useId()
  const foundId = useId()

  useEffect(() => {
    ensureLoaded()
  }, [ensureLoaded])

  // A link to a line scrolls to it and moves focus there, so the line is read out. A jump made before this tab was
  // opened again is already handled, so coming back to the tab doesn't scroll to it again.
  const handledJump = useRef(view.jump?.seq ?? 0)
  useEffect(() => {
    if (!view.jump || view.jump.seq === handledJump.current) return
    handledJump.current = view.jump.seq
    const el = document.getElementById(lineDomId(view.jump.logId, view.jump.n))
    el?.scrollIntoView({ block: 'center' })
    el?.focus({ preventScroll: true })
  }, [view.jump])

  const inView = mode === 'one' ? (selected ? [selected] : []) : logs
  const matches = useMemo(
    () => inView.reduce((sum, log) => sum + visibleLines(log, onlyProblems, query).length, 0),
    [inView, onlyProblems, query]
  )
  const total = inView.reduce((sum, log) => sum + log.lines.length, 0)
  const countLine = query.trim()
    ? matches === 0
      ? 'No lines match.'
      : `${matches.toLocaleString()} matching ${matches === 1 ? 'line' : 'lines'}`
    : onlyProblems
      ? `${matches.toLocaleString()} problem ${matches === 1 ? 'line' : 'lines'}`
      : `${total.toLocaleString()} ${total === 1 ? 'line' : 'lines'}`

  const onSearchKey = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape' && query !== '') {
      event.preventDefault()
      view.setQuery('')
    }
  }

  const loading = report === null
  const failed = report?.status === 'error'
  const hasErrorLines = logs.some((log) => log.errors > 0)

  return (
    <div className="logs">
      <p className="muted logs-intro">
        Logs are notes the handheld writes while it runs. They can show why something didn't start. Nothing on your card is changed.
      </p>

      <div className="logs-top">
        <fieldset className="segmented">
          <legend className="sr-only">Show</legend>
          <label>
            <input
              type="radio"
              name={radioName}
              value="one"
              checked={mode === 'one'}
              onChange={() => setMode('one')}
            />
            <span>One at a time</span>
          </label>
          <label>
            <input type="radio" name={radioName} value="all" checked={mode === 'all'} onChange={() => setMode('all')} />
            <span>All at once</span>
          </label>
        </fieldset>
        <div className="logs-buttons">
          <button type="button" className="outline" onClick={view.openFile}>
            Open a log file
          </button>
          <button type="button" className="outline" disabled={view.checking} onClick={view.check}>
            Check again
          </button>
        </div>
      </div>

      {view.openProblem && (
        <p className="callout" role="status">
          That file couldn't be read as text. Choose a .log or .txt file.
        </p>
      )}

      {loading ? (
        <p className="muted">Reading the logs…</p>
      ) : failed ? (
        <p className="callout problem" role="alert">Couldn't read the logs on this card. Your card wasn't changed.</p>
      ) : logs.length === 0 ? (
        <>
          <p>No logs on this card yet.</p>
          <LogGuide />
        </>
      ) : (
        <>
          {findings.length > 0 ? (
            <section className="logs-found" aria-labelledby={foundId}>
              <h2 id={foundId} className="logs-h">
                What we found
              </h2>
              <ul className="findings">
                {findings.map((finding) => (
                  <Finding key={finding.ruleId} finding={finding} view={view} onGoTo={onGoTo} />
                ))}
              </ul>
            </section>
          ) : (
            <section className="logs-found">
              <p>No problems we recognise.</p>
              {hasErrorLines && (
                <p className="muted">Some lines look like errors, but we don't have an explanation for them yet.</p>
              )}
            </section>
          )}

          <div className="logs-filters">
            <label className="check">
              <input type="checkbox" checked={onlyProblems} onChange={(event) => view.setOnlyProblems(event.target.checked)} />
              <span>Only problems</span>
            </label>
            <input
              type="search"
              className="search"
              placeholder="Search logs"
              aria-label="Search logs"
              value={query}
              onChange={(event) => view.setQuery(event.target.value)}
              onKeyDown={onSearchKey}
            />
            <p className="muted small count-line" aria-live="polite">
              {countLine}
            </p>
            <button type="button" className="outline" disabled={inView.length === 0} onClick={view.copyForSharing}>
              Copy for sharing
            </button>
          </div>
          {view.share === 'copied' && (
            <p className="muted" role="status">
              Copied. Passwords, Wi-Fi names and addresses are removed where we can spot them. Have a quick look before you post it.
            </p>
          )}
          {view.share === 'failed' && (
            <p className="callout" role="status">
              The logs couldn't be copied. Check again and try once more.
            </p>
          )}

          {mode === 'one' ? (
            <div className="logs-one">
              <ul className="log-list">
                {logs.map((log) => (
                  <li key={log.id}>
                    <button
                      type="button"
                      className="log-row"
                      aria-current={selected?.id === log.id ? 'true' : undefined}
                      onClick={() => select(log.id)}
                    >
                      <span className="row-name">{log.name}</span>
                      <span className="muted small block">
                        {log.fileName} · {whenText(log)}
                      </span>
                      <span className="muted small block">{countsText(log)}</span>
                      {log.cut && <span className="muted small block">Only the newest part is shown.</span>}
                    </button>
                  </li>
                ))}
              </ul>
              {selected && <LogSection key={selected.id} log={selected} view={view} />}
            </div>
          ) : (
            <div className="logs-all">
              {logs.map((log) => (
                <LogSection key={log.id} log={log} view={view} />
              ))}
            </div>
          )}
        </>
      )}

      {notes.map((note) => (
        <p className="muted note" key={note}>
          {note}
        </p>
      ))}
    </div>
  )
}
