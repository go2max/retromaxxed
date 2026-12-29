import { useState } from 'react'
import type { ToolScreen, ToolScreenProps } from '../index'

/** The sentences and lines the main process sends back. Names are card names, never computer paths. */
interface View {
  sentences: string[]
  lines: Array<{ name: string; text: string }>
  shown: number
  total: number
}

function Screen({ run }: ToolScreenProps) {
  const [view, setView] = useState<View | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const check = async () => {
    setBusy(true)
    setProblem(null)
    const result = await run('look')
    setBusy(false)
    if (!result.ok) {
      setView(null)
      setProblem(result.reason === 'busy' ? 'Something else is using the card. Wait for it to finish, then try again.' : 'That did not work. Check the card is still in, then try again.')
      return
    }
    setView(result.value as View)
  }

  return (
    <>
      <section>
        <p>
          Take the card out, put it back in, then press the button. The app compares the files it wrote to this card last
          time with the card as it is now. It changes nothing on the card.
        </p>
        <p>
          <button type="button" onClick={check} disabled={busy}>
            {busy ? 'Checking…' : 'Check again'}
          </button>
        </p>
        {problem && <p role="alert">{problem}</p>}
      </section>
      {view && (
        <section aria-live="polite">
          {view.sentences.map((sentence, i) => (
            <p key={i}>{sentence}</p>
          ))}
          {view.lines.length > 0 && (
            <>
              <h3>Files that do not match</h3>
              <ul className="rows">
                {view.lines.map((line, i) => (
                  <li key={i}>
                    <span className="row-name">{line.name}</span> <span className="muted small">{line.text}</span>
                  </li>
                ))}
              </ul>
              {view.total > view.shown && <p className="muted small">Showing {view.shown} of {view.total}.</p>}
            </>
          )}
        </section>
      )}
    </>
  )
}

export const tool: ToolScreen = {
  id: 'check-again',
  title: 'Check again',
  summary: 'Compares what the app wrote to this card last time with the card as it is now. It changes nothing.',
  group: 'Check and repair',
  Screen
}
