import { useEffect, useState } from 'react'

/** Shows the one sentence about where settings are kept, only when there is one to say. */
export function SettingsPlaceNote() {
  const [note, setNote] = useState<string | null>(null)

  useEffect(() => {
    let stopped = false
    window.studio.settingsPlace
      .note()
      .then((next) => {
        if (!stopped) setNote(next)
      })
      .catch(() => {
        if (!stopped) setNote("Couldn't read where settings are kept.")
      })
    return () => {
      stopped = true
    }
  }, [])

  if (!note) return null
  return <p className="settings-place-note">{note}</p>
}
