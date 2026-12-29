import { useRef, type KeyboardEvent, type ReactNode } from 'react'

export type TabId = 'overview' | 'games' | 'saves' | 'handheld' | 'play' | 'backup' | 'history' | 'logs' | 'tools' | 'files'

const TABS: { id: TabId; label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'games', label: 'Games' },
  { id: 'saves', label: 'Saves' },
  { id: 'handheld', label: 'Handheld' },
  { id: 'play', label: 'Play' },
  { id: 'backup', label: 'Backup' },
  { id: 'history', label: 'History' },
  { id: 'logs', label: 'Logs' },
  { id: 'tools', label: 'Tools' },
  { id: 'files', label: 'Hardware' }
]

/** Accessible tab strip: arrow keys, Home and End move and select; only the selected tab is in the Tab order. */
export function Tabs({
  value,
  onChange,
  panels
}: {
  value: TabId
  onChange: (id: TabId) => void
  panels: Record<TabId, ReactNode>
}) {
  const buttons = useRef<Partial<Record<TabId, HTMLButtonElement | null>>>({})

  const select = (index: number) => {
    const next = TABS[(index + TABS.length) % TABS.length]
    if (!next) return
    onChange(next.id)
    buttons.current[next.id]?.focus()
  }

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    switch (event.key) {
      case 'ArrowRight':
        select(index + 1)
        break
      case 'ArrowLeft':
        select(index - 1)
        break
      case 'Home':
        select(0)
        break
      case 'End':
        select(TABS.length - 1)
        break
      default:
        return
    }
    event.preventDefault()
  }

  return (
    <div className="tabs-wrap">
      <div role="tablist" aria-label="Card sections" className="tablist">
        {TABS.map((tab, index) => (
          <button
            key={tab.id}
            ref={(el) => {
              buttons.current[tab.id] = el
            }}
            type="button"
            role="tab"
            id={`tab-${tab.id}`}
            aria-selected={value === tab.id}
            aria-controls={`panel-${tab.id}`}
            tabIndex={value === tab.id ? 0 : -1}
            className="tab"
            onClick={() => onChange(tab.id)}
            onKeyDown={(event) => onKeyDown(event, index)}
          >
            {tab.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`panel-${value}`} aria-labelledby={`tab-${value}`} tabIndex={0} className="panel">
        {panels[value]}
      </div>
    </div>
  )
}
