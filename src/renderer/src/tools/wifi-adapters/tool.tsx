import { useState, type FormEvent } from 'react'
import { ADAPTER_DATA_DATE, type AdapterLookup, type AdapterRow } from '../../../../core/wifi-adapters'
import type { ToolScreen, ToolScreenProps } from '../index'
import './wifi-adapters.css'

const REPORT_URL = 'https://github.com/go2max/rk3326-studio/issues/new?template=device-report.yml'

/** Rows for one USB ID are shown together, each with its own source. */
function Answer({ rows, usbId, truncated }: AdapterLookup) {
  if (rows.length === 0) {
    return (
      <div className="adapter-answer" role="status">
        <p>
          <strong>Unknown.</strong> {usbId ? `${usbId} is not in our list.` : 'Nothing in our list matches that.'} That does not mean
          it won&apos;t work.
        </p>
        <p className="muted">
          {usbId
            ? 'Check the ID, then try the adapter on your handheld.'
            : 'Try the USB ID instead of the name. Two adapters with the same name can use different chips.'}
        </p>
      </div>
    )
  }
  return (
    <div className="adapter-answer" role="status">
      <ul className="rows adapter-rows">
        {rows.map((row, index) => (
          <li key={`${row.id}-${row.sourceTitle}-${index}`}>
            <AnswerRow row={row} />
          </li>
        ))}
      </ul>
      {truncated && <p className="muted">Showing the first {rows.length}. Type the USB ID for an exact answer.</p>}
      <p className="muted">
        A driver in the list does not prove that one adapter works. Test it on your handheld. The same product name is often sold with
        different chips, so check the ID.
      </p>
    </div>
  )
}

function AnswerRow({ row }: { row: AdapterRow }) {
  const label =
    row.result !== 'listed'
      ? 'Driver not found in what we checked.'
      : row.kind === 'system'
        ? `Listed as supported by ${row.system}.`
        : `The ${row.driver} driver knows this adapter. Whether your handheld's system has that driver depends on the system.`
  return (
    <div className="adapter-row">
      <span className="row-name">
        {row.id}
        {row.name ? ` · ${row.name}` : ''}
      </span>
      <span>{label}</span>
      <span className="muted small">
        Chip {row.chipset}, driver {row.driver}.
      </span>
      {row.namedBy && (
        <span className="muted small">
          {row.namedBy.system}, {row.namedBy.date}: {row.namedBy.claim}
        </span>
      )}
      <span className="muted small">
        {row.kind === 'system' ? 'Firmware' : 'Driver version'}: {row.firmware}.
      </span>
      <span className="muted small">
        Source: {row.sourceTitle}, {row.sourceDate}. {row.claim}
      </span>
      <span className="muted small adapter-url">{row.sourceUrl}</span>
    </div>
  )
}

function Screen({ run }: ToolScreenProps) {
  const [text, setText] = useState('')
  const [lookup, setLookup] = useState<AdapterLookup | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function check(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const query = text.trim()
    if (!query) return
    setBusy(true)
    setProblem(null)
    const result = await run('lookup', { query })
    setBusy(false)
    if (result.ok) {
      setLookup(result.value as AdapterLookup)
    } else {
      setLookup(null)
      setProblem("That didn't work. Try again.")
    }
  }

  return (
    <div className="adapter-tool">
      <form className="adapter-form" onSubmit={check} role="search">
        <label htmlFor="adapter-query">USB ID, product name or chip name</label>
        <div className="adapter-input">
          <input
            id="adapter-query"
            type="text"
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder="for example 0bda:8179"
            autoComplete="off"
            spellCheck={false}
            maxLength={80}
          />
          <button type="submit" className="primary" disabled={busy || text.trim() === ''}>
            Check
          </button>
        </div>
        <p className="muted small">Works offline. The list is checked against driver tables and project files, not against real tests.</p>
      </form>

      {problem && <p className="warn-text" role="alert">{problem}</p>}
      {lookup && <Answer {...lookup} />}

      <section className="adapter-help">
        <h2>Find the USB ID</h2>
        <ul className="rows">
          <li>
            <span className="row-name">Windows</span>
            <span>
              Open Device Manager, double-click the adapter, choose the Details tab, then pick Hardware Ids. Look for VID_xxxx&amp;PID_xxxx
              and type the two codes as xxxx:xxxx.
            </span>
          </li>
          <li>
            <span className="row-name">macOS</span>
            <span>
              Hold Option, open the Apple menu, choose System Information, then USB. Find the adapter and copy its Vendor ID and Product ID,
              such as 0x0bda and 0x8179.
            </span>
          </li>
          <li>
            <span className="row-name">Linux</span>
            <span>
              Open a terminal and run lsusb. Each line shows an ID such as 0bda:8179 after the word ID. Paste the whole line here if you
              like.
            </span>
          </li>
        </ul>
      </section>

      <section className="adapter-help">
        <h2>Before you buy or plug in</h2>
        <p>
          Some handhelds have Wi-Fi built in. Check yours first. If yours doesn&apos;t, you need a USB-C adapter that supports OTG, which lets
          the handheld act as the USB host for the Wi-Fi adapter.
        </p>
      </section>

      <section className="adapter-help">
        <h2>Add or correct a result</h2>
        <p>
          Entries live in one file, data/wifi-adapters.json. The format is described in docs/wifi-adapters.md, and a test checks every edit.
          You can also send a device report:
        </p>
        <p className="adapter-url muted small">{REPORT_URL}</p>
        <p className="muted small">List checked: {ADAPTER_DATA_DATE}.</p>
      </section>
    </div>
  )
}

export const tool: ToolScreen = {
  id: 'wifi-adapters',
  title: 'Will this Wi-Fi adapter work?',
  summary: 'Look up a USB Wi-Fi adapter by its USB ID or name. Works offline.',
  group: 'Handheld',
  Screen
}
