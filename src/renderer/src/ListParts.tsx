import { useEffect, useRef, useState } from 'react'

/** Rows shown per console before "Show all". */
export const ROW_LIMIT = 50

export function plural(n: number, one: string, many: string): string {
  return n === 1 ? one : many
}

export function ConsoleFilter({
  options,
  selected,
  names,
  onChange
}: {
  options: { folder: string; name: string; games: number }[]
  selected: string[]
  names: Map<string, string>
  onChange: (folders: string[]) => void
}) {
  const ref = useRef<HTMLDetailsElement>(null)
  const [open, setOpen] = useState(false)

  // Escape and a click anywhere else close the list. The listeners stay attached, and check whether the list is open,
  // because the browser reports opening a little after the click.
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || !ref.current?.open) return
      event.preventDefault()
      setOpen(false)
      ref.current.open = false
      ref.current.querySelector('summary')?.focus()
    }
    const onPointer = (event: globalThis.PointerEvent) => {
      if (ref.current?.open && !ref.current.contains(event.target as Node)) {
        ref.current.open = false
        setOpen(false)
      }
    }
    document.addEventListener('keydown', onKey)
    document.addEventListener('pointerdown', onPointer)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('pointerdown', onPointer)
    }
  }, [])

  const label =
    selected.length === 0
      ? 'All consoles'
      : selected.length === 1
        ? (names.get(selected[0]!) ?? selected[0]!)
        : `${selected.length} consoles`

  const toggle = (folder: string) => {
    onChange(selected.includes(folder) ? selected.filter((f) => f !== folder) : [...selected, folder])
  }

  return (
    <div className="console-filter">
      <details ref={ref} className="consoles" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
        <summary aria-label="Consoles">{label}</summary>
        <div className="console-options">
          {options.map((option) => (
            <label key={option.folder} className="check">
              <input type="checkbox" checked={selected.includes(option.folder)} onChange={() => toggle(option.folder)} />
              <span>{option.name}</span>
              <span className="muted count">{option.games.toLocaleString()}</span>
            </label>
          ))}
        </div>
      </details>
      {selected.length > 0 && (
        <button type="button" className="link" onClick={() => onChange([])}>
          Clear
        </button>
      )}
    </div>
  )
}

export function ConsoleHeading({
  name,
  count,
  open,
  controls,
  onToggle
}: {
  name: string
  count: number
  open: boolean
  controls: string
  onToggle: (open: boolean) => void
}) {
  return (
    <h3 className="console-head">
      <button type="button" className="console-toggle" aria-expanded={open} aria-controls={controls} onClick={() => onToggle(!open)}>
        <span className="row-name">{name}</span>
        <span className="muted figure">{count.toLocaleString()}</span>
      </button>
    </h3>
  )
}

export function LibraryNotes({ notes }: { notes: string[] }) {
  return (
    <>
      {notes.map((note) => (
        <p className="muted note" key={note}>
          {note}
        </p>
      ))}
    </>
  )
}
