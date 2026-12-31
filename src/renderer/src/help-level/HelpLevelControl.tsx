import { useId } from 'react'
import { HELP_LEVEL_WORDS, HELP_LEVELS } from '../../../core/help-level'
import { useHelpLevel } from './useHelpLevel'
import { useLanguage } from '../i18n'

/** The side-panel setting. Changing it takes effect at once and keeps anything that was typed. */
export function HelpLevelControl() {
  const { loaded, level, choose, problem } = useHelpLevel()
  const { t } = useLanguage()
  const groupName = useId()
  const labelId = useId()
  const disabled = !loaded

  return (
    <div className="help-level-choice">
      {/* Read by screen readers as the group's name; the Settings part shows the heading once. */}
      <p id={labelId} className="sr-only">{t('settings.howMuchLabel')}</p>
      <fieldset className="segmented" aria-labelledby={labelId}>
        {HELP_LEVELS.map((value) => (
          <label key={value}>
            <input type="radio" name={groupName} value={value} checked={level === value} disabled={disabled} onChange={() => void choose(value)} />
            <span>{HELP_LEVEL_WORDS[value].name}</span>
          </label>
        ))}
      </fieldset>
      {level && <p className="muted">{HELP_LEVEL_WORDS[level].detail}</p>}
      {problem && <p role="status">{problem}</p>}
    </div>
  )
}
