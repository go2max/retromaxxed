import { useEffect, useState } from 'react'
import { copyText } from '../../../core/device-report'
import type { FactsView } from '../../../core/handheld-facts-view'
import './project-facts.css'

/** The words for each answer. Pure, so the tests can read what the person sees. */
export function factsWords(view: FactsView | null): { lead: string; detail: string | null } {
  if (view === null) return { lead: 'Checking the card…', detail: null }
  if (view.kind === 'not-made') {
    return {
      lead: 'Not made yet.',
      detail: 'On the handheld, open RK3326 Studio from the Tools menu, then choose Facts for the project. It only reads the handheld and writes one text file on this card. Nothing is sent.'
    }
  }
  if (view.kind === 'unreadable') {
    return {
      lead: "Couldn't read the facts file.",
      detail: 'The file on the card is damaged or is not the one the handheld writes. Choose Facts for the project on the handheld again.'
    }
  }
  return {
    lead: 'Ready to copy.',
    detail: `Read all of it below before you copy. ${view.leftOut === 0 ? 'Nothing was left out.' : `${view.leftOut} line${view.leftOut === 1 ? '' : 's'} left out to keep private things out.`} Nothing is sent: copy it and paste it into a GitHub issue or send it to a person.`
  }
}

/** The handheld's facts for the project: the whole text, shown before a Copy button. Reads only; nothing is sent. */
export function ProjectFacts({ driveId }: { driveId: string }) {
  const [view, setView] = useState<FactsView | null>(null)
  const [note, setNote] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    void window.studio.readFacts(driveId).then((next) => {
      if (live) setView(next ?? { kind: 'unreadable' })
    }).catch(() => live && setView({ kind: 'unreadable' }))
    return () => {
      live = false
    }
  }, [driveId])

  const words = factsWords(view)
  const ready = view?.kind === 'ready' ? view : null

  async function copy() {
    if (!ready) return
    const copied = await copyText(ready.text, (text) => navigator.clipboard.writeText(text))
    setNote(copied ? 'Copied.' : "Couldn't copy. Select the text in the box and copy it yourself.")
  }

  return (
    <section className="section project-facts" aria-labelledby="hh-facts">
      <h2 id="hh-facts">Facts for the project</h2>
      <p className="muted">
        The handheld app can write what the project needs to know about this handheld onto this card. It reads only.
      </p>
      <p className="facts-lead" role="status">
        <strong>{words.lead}</strong>
        {words.detail && <> {words.detail}</>}
      </p>
      {ready && (
        <>
          <textarea
            className="facts-text"
            readOnly
            aria-label="Facts for the project, to read and copy"
            value={ready.text}
            rows={Math.min(40, ready.lines + 1)}
            spellCheck={false}
            wrap="off"
          />
          <div className="facts-actions">
            <button type="button" className="outline" onClick={() => void copy()}>
              Copy
            </button>
            {note && <span className="muted" role="status">{note}</span>}
          </div>
        </>
      )}
    </section>
  )
}
