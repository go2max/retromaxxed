import { useEffect, useRef, useState } from 'react'
import type { ToolScreenProps } from '../index'

type Run = ToolScreenProps['run']

/** What "live-status" returns. The picture comes only when it is newer than the last one this page has. */
interface LiveStatus {
  status: 'live'
  running: boolean
  message: string | null
  note: string | null
  count: number
  rate: number
  remainingSeconds: number
  seq: number
  picture: { seq: number; png: string; width: number; height: number; notes: string[]; blended: boolean } | null
}

/** Any other answer: one plain sentence. */
interface Stop {
  status: 'stop' | 'refused' | 'started' | 'stopped' | 'saved' | 'cancelled'
  message?: string
}

const POLL_MS = 200

/** The live view of the handheld's screen, on the same page as the single picture. The window only asks; the computer keeps the pictures. */
export default function LivePart({ run }: { run: Run }) {
  const [running, setRunning] = useState(false)
  const [status, setStatus] = useState<LiveStatus | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const seqRef = useRef(0)
  const sectionRef = useRef<HTMLElement | null>(null)
  const runningRef = useRef(false)
  const inFlight = useRef(false)

  function setOn(on: boolean) {
    runningRef.current = on
    setRunning(on)
  }

  async function start() {
    setMessage(null)
    setStatus(null)
    seqRef.current = 0
    const result = await run('live-start', { turn: 0 })
    if (!result.ok) {
      setMessage('That did not work. Nothing was changed.')
      return
    }
    const value = result.value as Stop
    if (value.status !== 'started') {
      setMessage(value.message ?? 'That did not work. Nothing was changed.')
      return
    }
    setOn(true)
  }

  async function stop() {
    setOn(false)
    const result = await run('live-stop', {})
    if (result.ok) setMessage((result.value as Stop).message ?? 'Live view stopped.')
  }

  async function save() {
    setMessage(null)
    const result = await run('screen-save', {})
    if (!result.ok) {
      setMessage('That did not work. Nothing was saved.')
      return
    }
    setMessage((result.value as Stop).message ?? null)
  }

  // Asks for the newest picture every 200 ms, but never two questions at once: the next one waits for the answer.
  useEffect(() => {
    if (!running) return
    let alive = true
    const id = window.setInterval(async () => {
      if (inFlight.current) return
      inFlight.current = true
      const result = await run('live-status', { since: seqRef.current })
      inFlight.current = false
      if (!alive) return
      if (!result.ok) {
        setOn(false)
        setMessage('The live view could not be read. It has stopped. Nothing was changed.')
        return
      }
      const value = result.value as LiveStatus
      if (value.picture) seqRef.current = value.picture.seq
      setStatus(value)
      if (!value.running) {
        setOn(false)
        setMessage(value.message)
      }
    }, POLL_MS)
    return () => {
      alive = false
      window.clearInterval(id)
    }
    // run is stable for the life of the page
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running])

  // Closing the page (or leaving the tool) stops the live view. Tabs are hidden, not closed: a hidden section has no size.
  // Scrolling away does not stop it.
  useEffect(() => {
    const section = sectionRef.current
    const watch = section ? new IntersectionObserver((entries) => {
      if (entries.some((e) => e.boundingClientRect.width === 0 && e.boundingClientRect.height === 0) && runningRef.current) void run('live-stop', {}).then(() => setOn(false))
    }) : null
    if (section && watch) watch.observe(section)
    return () => {
      watch?.disconnect()
      if (runningRef.current) void run('live-stop', {})
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const minutes = status ? Math.floor(status.remainingSeconds / 60) : 0
  const seconds = status ? status.remainingSeconds % 60 : 0

  return (
    <section className="section" aria-label="Live view" ref={sectionRef}>
      <h3>Live view</h3>
      <p className="muted small">
        Shows the handheld’s screen here, a few pictures a second, over the same connection as before. Games may run slower while this is on.
      </p>
      <p className="muted small">
        Everything visible on the screen is shown too, including typed text and Wi-Fi password screens. Nothing is recorded or sent anywhere else.
      </p>
      <p className="muted small">
        It stops by itself after 10 minutes, when the connection drops, when this page closes, and when the app quits. The handheld
        must also allow it: press “Let the computer see this screen” on the handheld first.
      </p>
      <div className="inline-actions">
        {running ? (
          <button type="button" className="outline" onClick={() => void stop()}>
            Stop
          </button>
        ) : (
          <button type="button" className="primary" onClick={() => void start()}>
            Start
          </button>
        )}
      </div>
      {running && (
        <div>
          {status?.picture ? (
            <img
              className="wifi-screen-picture"
              alt="Live picture of the handheld’s screen"
              src={`data:image/png;base64,${status.picture.png}`}
              width={status.picture.width}
              height={status.picture.height}
            />
          ) : (
            <p role="status">Waiting for the first picture.</p>
          )}
          {status && (
            <p className="muted small" role="status">
              About {status.rate} pictures a second, {status.count} so far. Games may run slower while this is on. Stops in{' '}
              {minutes} min {seconds} s.
            </p>
          )}
          {status?.note && <p className="muted small">{status.note}</p>}
          <div className="inline-actions">
            <button type="button" className="outline" onClick={() => void save()} disabled={!status?.picture}>
              Save the picture shown
            </button>
          </div>
        </div>
      )}
      {message && (
        <p role="alert" className="callout">
          {message}
        </p>
      )}
    </section>
  )
}
