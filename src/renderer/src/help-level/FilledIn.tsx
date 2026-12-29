import { useId, useState } from 'react'

/**
 * A field the app has filled in. It shows the value, the reason in one line, and a "Change" button. "Change" opens the
 * normal text field with the same value. The app never replaces a value the person has typed: it only calls onChange
 * when they type.
 */
export function FilledIn({ label, value, reason, onChange }: { label: string; value: string; reason: string; onChange: (value: string) => void }) {
  const [editing, setEditing] = useState(false)
  const fieldId = useId()
  const reasonId = useId()

  if (editing) {
    return (
      <div className="filled-in">
        <label htmlFor={fieldId}>{label}</label>
        <input id={fieldId} type="text" value={value} aria-describedby={reasonId} onChange={(event) => onChange(event.target.value)} />
        <p className="muted" id={reasonId}>{reason}</p>
      </div>
    )
  }

  return (
    <div className="filled-in">
      <p>
        <span>{label}</span>: <strong>{value}</strong>
      </p>
      <p className="muted" id={reasonId}>{reason}</p>
      <button className="link" aria-describedby={reasonId} onClick={() => setEditing(true)}>
        Change
      </button>
    </div>
  )
}
