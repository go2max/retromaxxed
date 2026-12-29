import { useCallback, useEffect, useRef, useState } from 'react'
import { REGIONS } from '../../core/duplicates'
import type { Library } from '../../core/types'
import type { Loaded } from './useBackup'
import { useGameFilters, type GameFilters } from './useGameFilters'

export type GamesMode = 'all' | 'duplicates' | 'problems' | 'artwork'

const REGION_KEY = 'rk3326-studio.preferredRegion'
const DEFAULT_REGION = 'USA'

function readRegion(): string {
  try {
    const saved = window.localStorage.getItem(REGION_KEY)
    if (saved && REGIONS.includes(saved)) return saved
  } catch {
    // Storage can be blocked. The default still works.
  }
  return DEFAULT_REGION
}

function saveRegion(region: string): void {
  try {
    window.localStorage.setItem(REGION_KEY, region)
  } catch {
    // Not saved, but the choice still applies for this session.
  }
}

export interface GamesView {
  library: Loaded<Library> | null
  mode: GamesMode
  text: string
  consoles: string[]
  region: string
  /** Per-console open or closed, once the person has chosen. Otherwise it follows whether a search or filter is on. */
  toggled: Record<string, boolean>
  /** Consoles where the person chose to show every row. */
  showAll: Record<string, boolean>
  ensureLoaded: () => void
  /** Lists the games again, keeping the current list on screen until the new one arrives. */
  reload: () => void
  setMode: (mode: GamesMode) => void
  setText: (text: string) => void
  setConsoles: (consoles: string[]) => void
  setRegion: (region: string) => void
  setToggled: (folder: string, open: boolean) => void
  setShowAll: (folder: string) => void
  clearFilters: () => void
  /** Advanced filters (issue #168). Kept here so they survive switching tabs and opening a game's page. */
  filters: GameFilters
}

/**
 * Games tab state for one card. It lives in Report, not in the tab, so the search and filters
 * survive switching tabs. Report is keyed by card, so each card starts fresh.
 */
export function useGames(driveId: string): GamesView {
  const [library, setLibrary] = useState<Loaded<Library> | null>(null)
  const [mode, setMode] = useState<GamesMode>('all')
  const [text, setText] = useState('')
  const [consoles, setConsoles] = useState<string[]>([])
  const [region, setRegionState] = useState<string>(readRegion)
  const [toggled, setToggledMap] = useState<Record<string, boolean>>({})
  const [showAll, setShowAllMap] = useState<Record<string, boolean>>({})
  const requested = useRef(false)
  const mounted = useRef(false)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const ensureLoaded = useCallback(() => {
    if (requested.current) return
    requested.current = true
    setLibrary({ status: 'loading' })
    window.studio.readLibrary(driveId).then(
      (value) => {
        if (mounted.current) setLibrary(value ? { status: 'ready', value } : { status: 'error' })
      },
      () => {
        if (mounted.current) setLibrary({ status: 'error' })
      }
    )
  }, [driveId])

  const reload = useCallback(() => {
    window.studio.readLibrary(driveId).then(
      (value) => {
        if (mounted.current && value) setLibrary({ status: 'ready', value })
      },
      () => {}
    )
  }, [driveId])

  const setRegion = useCallback((next: string) => {
    setRegionState(next)
    saveRegion(next)
  }, [])

  const setToggled = useCallback((folder: string, open: boolean) => {
    setToggledMap((current) => ({ ...current, [folder]: open }))
  }, [])

  const setShowAll = useCallback((folder: string) => {
    setShowAllMap((current) => ({ ...current, [folder]: true }))
  }, [])

  const filters = useGameFilters(driveId, library)
  const { clearAdvanced } = filters

  const clearFilters = useCallback(() => {
    setText('')
    setConsoles([])
    clearAdvanced()
  }, [clearAdvanced])

  return {
    library,
    mode,
    text,
    consoles,
    region,
    toggled,
    showAll,
    ensureLoaded,
    reload,
    setMode,
    setText,
    setConsoles,
    setRegion,
    setToggled,
    setShowAll,
    clearFilters,
    filters
  }
}
