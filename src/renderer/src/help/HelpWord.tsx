import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { PROBLEM_HELP } from '../../../core/help-problems'
import { helpForPage } from '../../../core/help-search'
import { entryById, helpEntries } from './entries'
import { openHelp } from './help-events'
import './help.css'

/**
 * A word in the app that needs explaining. A small card opens with its short text and "Read more". Escape closes it
 * and puts focus back on the word. If the id has no entry, the word is shown alone: never a link to nothing.
 */
export function HelpWord({ id, children }: { id: string; children: ReactNode }) {
  const entry = entryById(id)
  const [open, setOpen] = useState(false)
  const wrap = useRef<HTMLSpanElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const cardId = useId()

  // A click anywhere else closes the card.
  useEffect(() => {
    if (!open) return
    const onDown = (event: MouseEvent) => {
      if (!wrap.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open])

  if (!entry) return <>{children}</>

  const close = () => {
    setOpen(false)
    button.current?.focus()
  }
  const onKeyDown = (event: KeyboardEvent<HTMLSpanElement>) => {
    if (event.key === 'Escape' && open) {
      event.preventDefault()
      event.stopPropagation()
      close()
    }
  }

  return (
    <span className="help-word" ref={wrap} onKeyDown={onKeyDown}>
      <button
        type="button"
        ref={button}
        className="help-word-button"
        aria-expanded={open}
        aria-controls={open ? cardId : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        {children}
      </button>
      {open && (
        <span id={cardId} role="region" aria-label={`About ${entry.title}`} className="help-card">
          <strong>{entry.title}</strong>
          <span>{entry.short}</span>
          <button
            type="button"
            className="link"
            onClick={() => {
              setOpen(false)
              openHelp(entry.id)
            }}
          >
            Read more
          </button>
        </span>
      )}
    </span>
  )
}

/** The quiet line "Help with this page". Shown only when an entry explains the page. */
export function HelpWithPage({ page }: { page: string }) {
  const entry = helpForPage(helpEntries, page)
  if (!entry) return null
  return (
    <p className="help-with-page">
      <button type="button" className="link" onClick={() => openHelp(entry.id)}>
        Help with this page
      </button>
    </p>
  )
}

/** Under an error message: "Read about …", when the error names an entry that exists. */
export function ProblemHelp({ id }: { id: string | null | undefined }) {
  const entry = id ? entryById(id) : null
  if (!entry) return null
  return (
    <p className="help-problem">
      <button type="button" className="link" onClick={() => openHelp(entry.id)}>
        Read about: {entry.title}
      </button>
    </p>
  )
}

/** Under a tool: one quiet line that links to the help for a message a tool can show (busy, stopped, failed). */
export function ToolProblemHelp() {
  const ids = [PROBLEM_HELP.busy, PROBLEM_HELP.cancelled, PROBLEM_HELP.failed]
  const found = ids.map((id) => (id ? entryById(id) : null)).filter((e): e is NonNullable<typeof e> => e !== null)
  if (found.length === 0) return null
  return (
    <p className="help-problem">
      If a tool stops or fails:{' '}
      {found.map((entry, index) => (
        <span key={entry.id}>
          {index > 0 && ' · '}
          <button type="button" className="link" onClick={() => openHelp(entry.id)}>
            {entry.title}
          </button>
        </span>
      ))}
    </p>
  )
}
