import { useId, useState } from 'react'
import { THEME_CHOICES, type ThemeChoice } from '../../core/theme'
import { LOOK_VARIABLES, LOOKS, findLook, lookProperties } from '../../core/looks'
import { useLanguage } from './i18n'

const LABEL_KEYS: Record<'system' | 'light' | 'dark', string> = { system: 'settings.system', light: 'settings.light', dark: 'settings.dark' }

/**
 * Puts the chosen colours on the page. System, Light and Dark keep the light-dark() colours in styles.css; a look sets its
 * own flat colours inline, and its base decides the native controls. Choosing again clears the inline colours.
 */
export function showTheme(choice: ThemeChoice): void {
  const root = document.documentElement
  for (const name of LOOK_VARIABLES) root.style.removeProperty(`--${name}`)
  const look = findLook(choice)
  if (look) {
    for (const [name, value] of lookProperties(look)) root.style.setProperty(name, value)
    root.style.colorScheme = look.base
    root.dataset.look = look.id
  } else {
    root.style.colorScheme = choice === 'system' ? '' : choice
    delete root.dataset.look
  }
}

/** A small picture of a look, drawn only with that look's own colours. It is decoration: the name and words are read. */
function LookPreview({ colours }: { colours: Record<string, string> }) {
  return (
    <span className="look-preview" aria-hidden="true" style={{ background: colours.bg }}>
      <span className="look-preview-side" style={{ background: colours.sidebar }} />
      <span className="look-preview-line" style={{ background: colours.text }} />
      <span className="look-preview-line short" style={{ background: colours.muted }} />
      <span className="look-preview-button" style={{ background: colours.accent }} />
      <span className="look-preview-mark" style={{ background: colours.red }} />
    </span>
  )
}

/** Picks System, Light or Dark, or one of the More looks. The choice is saved on this computer and applied at once. */
export function ThemeChoiceControl() {
  // The saved choice was read before the page was drawn (preload), so it is known at once.
  const [choice, setChoice] = useState<ThemeChoice>(() => window.studio.theme.initial)
  const [problem, setProblem] = useState<string | null>(null)
  const { t } = useLanguage()
  const groupName = useId()
  const looksName = useId()
  const labelId = useId()
  const looksLabelId = useId()

  const pick = (next: ThemeChoice) => {
    const before = choice
    setProblem(null)
    setChoice(next)
    showTheme(next)
    window.studio.theme.set(next).catch(() => {
      setChoice(before)
      if (before) showTheme(before)
      setProblem(t('settings.colourFailed'))
    })
  }

  return (
    <div className="theme-choice">
      {/* Read as the group's name; the Settings part shows "Colours and looks" as the one visible heading. */}
      <p id={labelId} className="sr-only">{t('settings.colours')}</p>
      <fieldset className="segmented" aria-labelledby={labelId}>
        {THEME_CHOICES.map((value) => (
          <label key={value}>
            <input type="radio" name={groupName} value={value} checked={choice === value} onChange={() => pick(value)} />
            <span>{t(LABEL_KEYS[value])}</span>
          </label>
        ))}
      </fieldset>
      {/* Folded, so the list doesn't push the page away; open when one of them is in use. */}
      <details className="looks" open={LOOKS.some((look) => look.id === choice) || undefined}>
        <summary id={looksLabelId} className="looks-head">
          {t('settings.moreLooks')}
        </summary>
        <fieldset className="look-list" aria-labelledby={looksLabelId}>
          {LOOKS.map((look) => (
            <label key={look.id} className={`look-option${choice === look.id ? ' on' : ''}`} title={t(`look.${look.id}.description`)}>
              <input
                type="radio"
                name={looksName}
                value={look.id}
                checked={choice === look.id}
                onChange={() => pick(look.id)}
              />
              <LookPreview colours={look.colours} />
              <span className="look-text">
                <span className="look-name">{look.name}</span>
                <span className="look-hidden">{t(`look.${look.id}.description`)}</span>
              </span>
            </label>
          ))}
        </fieldset>
      </details>
      {problem && <p role="status">{problem}</p>}
    </div>
  )
}
