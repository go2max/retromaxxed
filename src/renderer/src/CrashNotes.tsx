import { Component, useEffect, useState, type ErrorInfo, type ReactNode } from 'react'

/*
 * Crash notes in the window (#337). The start-up banner says what happened last time. A page that fails shows a calm
 * message with "Open again", and the error is noted on this computer. Nothing is sent.
 */

/** Sends an error to the main process for a note. Never throws, and never waits for the answer. */
export function reportWindowError(value: unknown): void {
  try {
    if (value instanceof Error) {
      void window.studio.crash.report(value.message || 'An error with no message', value.stack)
    } else if (typeof value === 'string') {
      void window.studio.crash.report(value)
    } else {
      void window.studio.crash.report('An error of an unknown kind')
    }
  } catch {
    // The note is a courtesy. The window must not fail again because of it.
  }
}

/** The lines the start-up banner shows, until the person hides them. */
export function CrashBanner() {
  const [lines, setLines] = useState<string[]>([])
  const [version, setVersion] = useState(0)
  useEffect(() => {
    let stopped = false
    window.studio.crash
      .banner()
      .then((result) => {
        if (!stopped) setLines(result.show ? result.lines : [])
      })
      .catch(() => {
        if (!stopped) setLines([])
      })
    const stop = window.studio.crash.onNotice(() => setVersion((v) => v + 1))
    return () => {
      stopped = true
      stop()
    }
  }, [version])
  if (lines.length === 0) return null
  return (
    <section className="crash-banner" role="status" aria-label="Last time">
      {lines.map((line) => (
        <p key={line}>{line}</p>
      ))}
      <button
        type="button"
        className="outline"
        onClick={() => {
          void window.studio.crash.dismiss().then(() => setLines([]))
        }}
      >
        OK
      </button>
    </section>
  )
}

interface BoundaryState {
  failed: boolean
}

/** Shows a calm message in place of a page that failed, with "Open again". The rest of the window is kept. */
export class PageBoundary extends Component<{ children: ReactNode }, BoundaryState> {
  state: BoundaryState = { failed: false }

  static getDerivedStateFromError(): BoundaryState {
    return { failed: true }
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    void info
    reportWindowError(error)
  }

  render(): ReactNode {
    if (!this.state.failed) return this.props.children
    return (
      <section className="crash-page" role="alert">
        <h2>This part of the window stopped working.</h2>
        <p>A note was kept on this computer. A card job that was running keeps going. Open again to carry on.</p>
        <button type="button" className="primary" onClick={() => window.location.reload()}>
          Open again
        </button>
      </section>
    )
  }
}

/** Test-only: throws while drawing, if the app was started with RK3326_FORCE_CRASH=render. Renders nothing otherwise. */
export function CrashProbe() {
  const [forced, setForced] = useState<string | null | undefined>(undefined)
  useEffect(() => {
    let stopped = false
    window.studio.crash
      .forced()
      .then((mode) => {
        if (!stopped) setForced(mode)
      })
      .catch(() => {
        if (!stopped) setForced(null)
      })
    return () => {
      stopped = true
    }
  }, [])
  if (forced === 'render') throw new Error('Forced render error for a test, at /home/ana/roms/Zelda.zip')
  return null
}
