import { useEffect, useState, type ReactNode } from 'react'
import { useHelpLevel } from './useHelpLevel'

/**
 * Technical choices, folded under a plain title. Folded for "Do it for me", open for "Let me decide". Uses the native
 * disclosure element, so the keyboard and screen readers already work.
 */
export function MoreChoices({ title, children }: { title: string; children: ReactNode }) {
  const { level } = useHelpLevel()
  const technical = level === 'technical'
  const [open, setOpen] = useState(technical)
  useEffect(() => {
    setOpen(technical)
  }, [technical])
  return (
    <details className="more-choices" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>{title}</summary>
      {children}
    </details>
  )
}
