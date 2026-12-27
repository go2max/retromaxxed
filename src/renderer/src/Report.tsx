import type { CardReport } from '../../core/types'
import { formatSize } from './format'

const SYSTEMS = {
  'arkos-family': 'ArkOS or one of its successors',
  'emuelec-family': 'EmuELEC or similar',
  unknown: 'Not recognised'
} as const

function verdict({ chip }: CardReport): { line: string; next: string } {
  if (chip.chip === 'rk3326') {
    return {
      line: 'Set up for an RK3326 handheld',
      next: 'If your handheld starts with this card, it should be the kind this app is made for.'
    }
  }
  if (chip.chip === 'other') {
    return {
      line: `Set up for ${chip.found}`,
      next: "This card isn't for an RK3326 handheld. Don't install ArkOS or its successors on a handheld that starts with this card."
    }
  }
  return {
    line: 'Not sure what this card is for',
    next: "We'd rather say so than guess. Don't install a new system until you know which board you have."
  }
}

export function Report({ report }: { report: CardReport }) {
  const { line, next } = verdict(report)
  const totalGames = report.consoles.reduce((sum, c) => sum + c.games, 0)
  const most = Math.max(1, ...report.consoles.map((c) => c.games))

  return (
    <article className="report">
      <section className="screen" data-chip={report.chip.chip}>
        <p className="screen-name">{report.title}</p>
        <h2>{line}</h2>
        <p>{next}</p>
      </section>

      {report.cloneHint && <p className="warning">{report.cloneHint}</p>}
      {report.notes.map((note) => (
        <p className="note" key={note}>
          {note}
        </p>
      ))}

      <section>
        <h3>System</h3>
        <p>{SYSTEMS[report.system.family]}</p>
        <p className="muted">{report.system.evidence.join(' ')}</p>
      </section>

      <section>
        <h3>Partitions</h3>
        <ul className="partitions">
          {report.partitions.map((p, i) => (
            <li key={i}>
              <strong>{p.label ?? 'No name'}</strong>
              <span>{formatSize(p.size)}</span>
              <span className="muted">{p.mountPath ? 'Readable' : "Can't be opened by this computer"}</span>
            </li>
          ))}
        </ul>
      </section>

      {report.consoles.length > 0 && (
        <section>
          <h3>Games</h3>
          <p>
            About {totalGames.toLocaleString()} across {report.consoles.length} consoles.
          </p>
          <ul className="consoles">
            {report.consoles.map((c) => (
              <li key={c.folder}>
                <span>{c.name}</span>
                <span className="bar" aria-hidden="true">
                  <span style={{ width: `${(c.games / most) * 100}%` }} />
                </span>
                <span className="count">{c.games.toLocaleString()}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section>
        <h3>Hardware files</h3>
        <p className="muted">
          These .dtb files tell the system which screen and parts the handheld has. Keep a copy of them before you change anything.
        </p>
        {report.dtbs.length === 0 && <p>None found.</p>}
        <ul className="dtbs">
          {report.dtbs.map((d) => (
            <li key={d.name}>
              <strong>{d.name}</strong> {d.active && <span className="tag">In use</span>}
              {!d.readable && <span className="tag">Couldn't be read</span>}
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
            </li>
          ))}
        </ul>
        {!report.isSample && (
          <button onClick={() => void window.studio.reportDevice()}>Tell the project about this handheld</button>
        )}
      </section>
    </article>
  )
}
