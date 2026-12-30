import { useId, useState } from 'react'

/**
 * A field the app has filled in. It shows the value, the reason in one line, and a "Change" button. "Change" opens the
 * normal field with the same value: a text field, or a list when `options` are given. The app never replaces a value
 * the person has typed: it only calls onChange when they change it. `open` starts with the field shown ("Let me decide").
 */
export function FilledIn({
  label,
  value,
  reason,
  onChange,
  options,
  open = false
}: {
  label: string
  value: string
  reason: string
  onChange: (value: string) => void
  options?: { value: string; label: string }[]
  open?: boolean
}) {
  const [editing, setEditing] = useState(open)
  const fieldId = useId()
  const reasonId = useId()
  const shown = options?.find((option) => option.value === value)?.label ?? value

  if (editing) {
    return (
      <div className="filled-in">
        <label htmlFor={fieldId}>{label}</label>
        {options ? (
          <select id={fieldId} value={value} aria-describedby={reasonId} onChange={(event) => onChange(event.target.value)}>
            {options.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        ) : (
          <input id={fieldId} type="text" value={value} aria-describedby={reasonId} onChange={(event) => onChange(event.target.value)} />
        )}
        <p className="muted" id={reasonId}>{reason}</p>
      </div>
    )
  }

  return (
    <div className="filled-in">
      <p>
        <span>{label}</span>: <strong>{shown}</strong>
      </p>
      <p className="muted" id={reasonId}>{reason}</p>
      <button className="link" aria-describedby={reasonId} onClick={() => setEditing(true)}>
        Change
      </button>
    </div>
  )
}
