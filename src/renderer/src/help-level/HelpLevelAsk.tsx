import { useId, useState } from 'react'
import { HELP_LEVEL_CHANGE_NOTE, HELP_LEVEL_SAME_NOTE, HELP_LEVEL_WORDS, HELP_LEVELS, SUGGESTED_HELP_LEVEL, type HelpLevel } from '../../../core/help-level'
import { useHelpLevel } from './useHelpLevel'
import { openHelp } from '../help/help-events'

/**
 * The first page: how much the app should do. No card is read or changed until one of the two buttons is pressed.
 * Neither button is picked for the person; the suggested one is only marked.
 */
export function HelpLevelAsk() {
  const { choose, problem } = useHelpLevel()
  const [busy, setBusy] = useState(false)
  const headingId = useId()

  const pick = async (next: HelpLevel) => {
    setBusy(true)
    await choose(next)
    setBusy(false)
  }

  return (
    <section className="help-ask" aria-labelledby={headingId}>
      <h1 id={headingId}>How much should the app do for you?</h1>
      <p>RK3326 Studio helps you back up, sort and fix the card from your handheld. Choose how you like to work.</p>
      <p>
        <button type="button" className="link" onClick={() => openHelp()}>
          Help: read first
        </button>
      </p>
      <div className="help-ask-choices">
        {HELP_LEVELS.map((value) => {
          const words = HELP_LEVEL_WORDS[value]
          const descId = `${headingId}-${value}`
          const suggested = value === SUGGESTED_HELP_LEVEL
          return (
            <article key={value} className="help-ask-choice">
              <h2>
                {words.name}
                {suggested && <span className="muted"> (suggested)</span>}
              </h2>
              <div id={descId} className="help-ask-about">
                <p>{words.fits}</p>
                <ul>
                  {words.points.map((point) => (
                    <li key={point}>{point}</li>
                  ))}
                </ul>
              </div>
              <button className="primary big" aria-describedby={descId} disabled={busy} onClick={() => void pick(value)}>
                {words.name}
              </button>
            </article>
          )
        })}
      </div>
      <p>{HELP_LEVEL_SAME_NOTE}</p>
      <p className="muted">{HELP_LEVEL_CHANGE_NOTE}</p>
      {problem && <p className="callout problem" role="alert">{problem}</p>}
    </section>
  )
}
