import { NOT_PERMITTED_BUTTON, NOT_PERMITTED_HELP_ID } from '../../../core/flash/mac-access-words'
import { HelpWord } from '../help/HelpWord'

/**
 * Opens System Settings at Removable Volumes (macOS). Shown only after the Mac refused the card. The main process
 * opens a fixed address; this button sends nothing.
 */
export function MacSettingsButton() {
  return (
    <p>
      <button type="button" className="outline" onClick={() => void window.studio.openRemovableSettings()}>
        {NOT_PERMITTED_BUTTON}
      </button>{' '}
      <HelpWord id={NOT_PERMITTED_HELP_ID}>What this means</HelpWord>
    </p>
  )
}
