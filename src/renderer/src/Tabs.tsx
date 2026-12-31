import { useRef, type KeyboardEvent, type ReactNode } from 'react'
import { nextTabIndex } from './tab-keys'
import { useLanguage } from './i18n'

export type TabId = 'overview' | 'games' | 'saves' | 'handheld' | 'play' | 'backup' | 'history' | 'logs' | 'tools' | 'files'

/** The card's sections, in order. One list: the sidebar shows it under the open card; below 760 px a bar shows it. */
const TABS: { id: TabId; key: string }[] = [
  { id: 'overview', key: 'page.overview' },
  { id: 'games', key: 'page.games' },
  { id: 'saves', key: 'page.saves' },
  { id: 'handheld', key: 'page.handheld' },
  { id: 'play', key: 'page.play' },
  { id: 'backup', key: 'page.backup' },
  { id: 'history', key: 'page.history' },
  { id: 'logs', key: 'page.logs' },
  { id: 'tools', key: 'page.tools' },
  { id: 'files', key: 'page.hardware' }
]

export const SECTION_IDS: readonly TabId[] = TABS.map((tab) => tab.id)

/**
 * The accessible list of sections: arrow keys, Home and End move and select; only the selected one is in the Tab order.
 * Vertical (the sidebar) uses Up and Down; the bar uses Left and Right. Left and Right also work in the sidebar.
 */
export function SectionTabs({
  value,
  onChange,
  vertical = false
}: {
  value: TabId
  onChange: (id: TabId) => void
  vertical?: boolean
}) {
  const buttons = useRef<Partial<Record<TabId, HTMLButtonElement | null>>>({})
  const { t } = useLanguage()

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const next = nextTabIndex(event.key, index, TABS.length, vertical)
    if (next === null) return
    event.preventDefault()
    const tab = TABS[next]
    if (!tab) return
    onChange(tab.id)
    buttons.current[tab.id]?.focus()
  }

  return (
    <div
      role="tablist"
      aria-label={t('nav.cardSections')}
      aria-orientation={vertical ? 'vertical' : 'horizontal'}
      className={vertical ? 'section-list' : 'tablist'}
    >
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
          className={vertical ? 'section-tab' : 'tab'}
          onClick={() => onChange(tab.id)}
          onKeyDown={(event) => onKeyDown(event, index)}
        >
          {t(tab.key)}
        </button>
      ))}
    </div>
  )
}

/** The panel of the shown section. With `bar`, the horizontal bar of sections comes above it (narrow windows). */
export function Tabs({
  value,
  onChange,
  panels,
  bar = true
}: {
  value: TabId
  onChange: (id: TabId) => void
  panels: Record<TabId, ReactNode>
  bar?: boolean
}) {
  return (
    <div className="tabs-wrap">
      {bar && <SectionTabs value={value} onChange={onChange} />}
      {value !== 'tools' && (
        <div role="tabpanel" id={`panel-${value}`} aria-labelledby={`tab-${value}`} tabIndex={0} className="panel">
          {panels[value]}
        </div>
      )}
      {/* The Tools panel stays mounted (hidden) when another section is shown: an open or running tool keeps its state. */}
      <div role="tabpanel" id="panel-tools" aria-labelledby="tab-tools" tabIndex={0} className="panel" hidden={value !== 'tools'}>
        {panels.tools}
      </div>
    </div>
  )
}
