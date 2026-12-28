import { useEffect, useId, useState } from 'react'
import { THEME_CHOICES, type ThemeChoice } from '../../core/theme'

const LABELS: Record<ThemeChoice, string> = { system: 'System', light: 'Light', dark: 'Dark' }

// The page's light-dark() colours follow the page's colour-scheme. Light or Dark sets it here, so the page matches even where
// the computer's media query doesn't follow the setting. System clears it, so the page follows the computer.
function showScheme(choice: ThemeChoice): void {
  document.documentElement.style.colorScheme = choice === 'system' ? '' : choice
}

/** Picks System, Light or Dark. The choice is saved on this computer and applied at once. */
export function ThemeChoiceControl() {
  const [choice, setChoice] = useState<ThemeChoice | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const groupName = useId()
  const labelId = useId()

  useEffect(() => {
    let stopped = false
    window.studio.theme
      .get()
      .then((saved) => {
        if (!stopped) {
          setChoice(saved)
          showScheme(saved)
        }
      })
      .catch(() => {
        if (!stopped) {
          setChoice('system')
          showScheme('system')
          setProblem("Couldn't read your colour choice. Using the system setting.")
        }
      })
    return () => {
      stopped = true
    }
  }, [])

  const pick = (next: ThemeChoice) => {
    const before = choice
    setProblem(null)
    setChoice(next)
    showScheme(next)
    window.studio.theme.set(next).catch(() => {
      setChoice(before)
      if (before) showScheme(before)
      setProblem("Couldn't save your colour choice. It stays as it was.")
    })
  }

  return (
    <div className="theme-choice">
      <p id={labelId}>Colours</p>
      <fieldset className="segmented" aria-labelledby={labelId}>
        {THEME_CHOICES.map((value) => (
          <label key={value}>
            <input type="radio" name={groupName} value={value} checked={choice === value} disabled={choice === null} onChange={() => pick(value)} />
            <span>{LABELS[value]}</span>
          </label>
        ))}
      </fieldset>
      {problem && <p role="status">{problem}</p>}
    </div>
  )
}
