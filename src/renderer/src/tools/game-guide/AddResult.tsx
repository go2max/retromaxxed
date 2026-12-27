import { useRef, useState, type FormEvent } from 'react'
import { entryProblems, OWN_TEST, RATINGS, RATING_LABEL, RATING_MEANING, resultText, type Rating } from '../../../../core/compatibility-format'
import { allConsoles } from '../../../../core/consoles'

export interface GameChoice {
  title: string
  folder: string
}

/** Today's date where the person is, as YYYY-MM-DD. */
function today(): string {
  const now = new Date()
  return [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-')
}

/** A short form that makes text for a GitHub issue or pull request. Nothing is sent anywhere. */
export function AddResult({ game, onClose }: { game: GameChoice | null; onClose: () => void }) {
  const [title, setTitle] = useState(game?.title ?? '')
  const [folder, setFolder] = useState(game?.folder ?? '')
  const [rating, setRating] = useState<Rating>('full-speed')
  const [emulator, setEmulator] = useState('')
  const [core, setCore] = useState('')
  const [settings, setSettings] = useState('')
  const [system, setSystem] = useState('')
  const [board, setBoard] = useState('')
  const [tester, setTester] = useState('')
  const [date, setDate] = useState(today)
  const [note, setNote] = useState('')
  const [problems, setProblems] = useState<string[]>([])
  const [made, setMade] = useState<string | null>(null)
  const [status, setStatus] = useState('')
  const textRef = useRef<HTMLTextAreaElement>(null)
  const consoles = allConsoles()

  const submit = (event: FormEvent) => {
    event.preventDefault()
    const settingList = settings.split('\n').map((s) => s.trim()).filter((s) => s !== '')
    const candidate = {
      game: title.trim(),
      console: folder,
      rating,
      emulator: emulator.trim(),
      core: core.trim(),
      settings: settingList,
      system: system.trim(),
      board: board.trim(),
      tester: tester.trim() || 'Anonymous',
      date,
      source: OWN_TEST,
      ...(note.trim() ? { note: note.trim() } : {})
    }
    const found = entryProblems(candidate, folder || undefined)
    setProblems(found.map((p) => `${p.charAt(0).toUpperCase()}${p.slice(1)}.`))
    setStatus('')
    setMade(found.length === 0 ? resultText({ ...candidate, settings: settingList, note: note }) : null)
  }

  const copy = async () => {
    const text = made ?? ''
    try {
      await navigator.clipboard.writeText(text)
      setStatus('Copied.')
    } catch {
      textRef.current?.select()
      setStatus('Select the text and copy it.')
    }
  }

  return (
    <section aria-labelledby="guide-add-title">
      <h3 id="guide-add-title">Add a result</h3>
      <p className="muted small">
        Fill in what you saw. The form makes text you can paste into a GitHub issue or pull request. Nothing is sent from
        this app. The steps are in docs/compatibility-guide.md.
      </p>
      <form className="guide-form" onSubmit={submit}>
        <div className="field">
          <label htmlFor="guide-game">Game</label>
          <input id="guide-game" value={title} onChange={(e) => setTitle(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="guide-console">Console</label>
          <select id="guide-console" value={folder} onChange={(e) => setFolder(e.target.value)}>
            <option value="">Choose a console</option>
            {consoles.map((c) => (
              <option key={c.folder} value={c.folder}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="guide-rating">Rating</label>
          <select id="guide-rating" value={rating} onChange={(e) => setRating(e.target.value as Rating)}>
            {RATINGS.map((r) => (
              <option key={r} value={r}>
                {RATING_LABEL[r]}
              </option>
            ))}
          </select>
          <span className="muted small">{RATING_MEANING[rating]}</span>
        </div>
        <div className="field">
          <label htmlFor="guide-emulator">Emulator</label>
          <input id="guide-emulator" value={emulator} onChange={(e) => setEmulator(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="guide-core">Core (leave empty if the emulator has none)</label>
          <input id="guide-core" value={core} onChange={(e) => setCore(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="guide-settings">Settings that helped, one per line</label>
          <textarea id="guide-settings" rows={3} value={settings} onChange={(e) => setSettings(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="guide-system">System name and version</label>
          <input id="guide-system" value={system} onChange={(e) => setSystem(e.target.value)} placeholder="For example, ArkOS 6.0" />
        </div>
        <div className="field">
          <label htmlFor="guide-board">Handheld model or board</label>
          <input id="guide-board" value={board} onChange={(e) => setBoard(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="guide-tester">Your name or handle (optional)</label>
          <input id="guide-tester" value={tester} onChange={(e) => setTester(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="guide-date">Date tested</label>
          <input id="guide-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="guide-note">Note (optional)</label>
          <textarea id="guide-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        {problems.length > 0 && (
          <ul className="guide-problems" aria-label="Fix these first">
            {problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        )}
        <div className="guide-actions">
          <button type="submit" className="primary">
            Make the text
          </button>
          <button type="button" className="outline" onClick={onClose}>
            Close
          </button>
        </div>
      </form>
      {made !== null && (
        <div>
          <label htmlFor="guide-output" className="muted small block">
            Paste this into a GitHub issue or pull request
          </label>
          <textarea id="guide-output" ref={textRef} className="guide-text" readOnly rows={16} value={made} />
          <div className="guide-actions">
            <button type="button" className="outline" onClick={() => void copy()}>
              Copy
            </button>
            <span className="muted small" role="status">
              {status}
            </span>
          </div>
        </div>
      )}
    </section>
  )
}
