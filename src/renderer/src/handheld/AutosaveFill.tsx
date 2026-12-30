import { FilledIn } from '../help-level/FilledIn'
import { useHelpLevel } from '../help-level/useHelpLevel'
import { AUTOSAVE_LABEL, AUTOSAVE_OPTIONS, AUTOSAVE_REASON, isAutosaveValue } from '../../../core/autosave-offer'
import type { HandheldState } from './useHandheld'

/**
 * "Write in-game saves to the card" shown with the handheld app's install on a card without it (#383). Shown as a
 * filled-in value in "Do it for me", open in "Let me decide". Saved only with the install's yes.
 */
export function AutosaveFill({ view }: { view: HandheldState }) {
  const { level } = useHelpLevel()
  if (!view.autosaveOffered) return null
  return (
    <FilledIn
      label={AUTOSAVE_LABEL}
      value={view.newAutosave}
      reason={AUTOSAVE_REASON}
      options={AUTOSAVE_OPTIONS}
      open={level === 'technical'}
      onChange={(value) => {
        if (isAutosaveValue(value)) view.setNewAutosave(value)
      }}
    />
  )
}
