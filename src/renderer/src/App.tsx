import { useCallback, useEffect, useRef, useState } from 'react'
import type { CardReport, Drive } from '../../core/types'
import { Report } from './Report'

const POLL_MS = 4000

export function App() {
  const [cards, setCards] = useState<Drive[] | null>(null)
  const [listFailed, setListFailed] = useState(false)
  const [report, setReport] = useState<CardReport | null>(null)
  const [scanning, setScanning] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const seen = useRef<Set<string>>(new Set())
  // Only the newest scan may update the screen, in case someone switches cards quickly.
  const latest = useRef(0)

  const open = useCallback(async (load: () => Promise<CardReport | null>) => {
    const ticket = ++latest.current
    setScanning(true)
    setProblem(null)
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
        const added = found.find((c) => !seen.current.has(c.id))
        seen.current = ids
        // A newly plugged-in card opens by itself. A removed one closes.
        if (added) void open(() => window.studio.scanCard(added.id))
        else setReport((current) => (current && !current.isSample && !ids.has(current.driveId) ? null : current))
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

  return (
    <div className="app">
      <header className="top">
        <h1>RK3326 Studio</h1>
        <p className="readonly">Early version. It only looks at cards and never changes them.</p>
        <button className="quiet" onClick={() => void window.studio.openProject()}>
          Project page
        </button>
      </header>

      <nav className="cards" aria-label="Cards">
        <h2>Cards</h2>
        <ul>
          {cards?.map((card) => (
            <li key={card.id}>
              <button
                aria-current={report?.driveId === card.id}
                onClick={() => void open(() => window.studio.scanCard(card.id))}
              >
                {card.name}
              </button>
            </li>
          ))}
          {report?.isSample && (
            <li>
              <button aria-current="true">Sample card</button>
            </li>
          )}
        </ul>
        {cards?.length === 0 && !report?.isSample && <p>None plugged in.</p>}
        {listFailed && <p>Your computer didn't share its list of drives. We'll keep trying.</p>}
      </nav>

      <main aria-live="polite" aria-busy={scanning}>
        {problem && <p className="problem">{problem}</p>}
        {scanning && !report ? (
          <p>Reading the card…</p>
        ) : report ? (
          <Report report={report} />
        ) : (
          <Welcome onSample={() => void open(() => window.studio.openSample())} />
        )}
      </main>
    </div>
  )
}

function Welcome({ onSample }: { onSample: () => void }) {
  return (
    <section className="welcome">
      <h2>Plug in your handheld's SD card</h2>
      <p>Turn the handheld off, take out the card, and put it in your computer or a card reader. It will open here by itself.</p>
      <p className="warning">
        <strong>If Windows asks to format the card, choose Cancel.</strong> Formatting would erase it. Windows asks because it can't
        read one part of the card, which is normal.
      </p>
      <p>No card nearby?</p>
      <button onClick={onSample}>Try a sample card</button>
    </section>
  )
}
