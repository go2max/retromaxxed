import { useCallback, useEffect, useRef, useState } from 'react'
import { REGIONS } from '../../core/duplicates'
import { languageForLocale } from '../../core/game-release'
import { readSavedLanguage, readSavedRegion, saveLanguage, saveRegion } from './duplicate-prefs'
import type { Library } from '../../core/types'
import type { Loaded } from './useBackup'
import { useGameFilters, type GameFilters } from './useGameFilters'

export type GamesMode = 'all' | 'duplicates' | 'problems' | 'artwork'

/** This computer's language as the rules name it, or '' when the app does not know it. Read from the window's locale. */
function computerLanguageNow(): string {
  return languageForLocale(window.navigator.language) ?? ''
}

/** The language's source when nothing is saved: the computer's, or unknown when the computer's language is not on the list. */
function languageStartSource(): LanguageSource {
  if (readSavedLanguage() !== null) return 'chosen'
  return computerLanguageNow() ? 'computer' : 'unknown'
}

/** Where the region came from: the person's choice, this computer's settings, or nothing (the app asks). */
export type RegionSource = 'chosen' | 'computer' | 'unknown'

/** Where the language came from: the person's choice ("No preference" included), this computer's settings, or nothing known. */
export type LanguageSource = 'chosen' | 'computer' | 'unknown'

export interface GamesView {
  library: Loaded<Library> | null
  mode: GamesMode
  text: string
  consoles: string[]
  region: string
  /** 'computer': filled in from this computer's country. 'unknown': the app asks; region is ''. */
  regionSource: RegionSource
  /** A name from the duplicate rules' language list, or '' for "No preference". */
  language: string
  /** 'computer': this computer's language. 'unknown': the computer's language is not one the app knows. */
  languageSource: LanguageSource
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
  setLanguage: (language: string) => void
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
  const [region, setRegionState] = useState<string>(() => readSavedRegion() ?? '')
  const [regionSource, setRegionSource] = useState<RegionSource>(() => (readSavedRegion() ? 'chosen' : 'unknown'))
  const [language, setLanguageState] = useState<string>(() => readSavedLanguage() ?? computerLanguageNow())
  const [languageSource, setLanguageSource] = useState<LanguageSource>(() => languageStartSource())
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
    setRegionSource('chosen')
    saveRegion(next)
  }, [])

  const setLanguage = useCallback((next: string) => {
    setLanguageState(next)
    setLanguageSource('chosen')
    saveLanguage(next)
  }, [])

  // With no choice saved, this computer's country gives the region, with its reason. Unknown country: the app asks.
  useEffect(() => {
    if (readSavedRegion()) return
    let live = true
    window.studio.computerRegion
      .get()
      .then((found) => {
        if (!live) return
        if (found.region && REGIONS.includes(found.region)) {
          setRegionState(found.region)
          setRegionSource('computer')
        }
      })
      .catch(() => {
        // No answer: the app asks the person.
      })
    return () => {
      live = false
    }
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
    regionSource,
    language,
    languageSource,
    toggled,
    showAll,
    ensureLoaded,
    reload,
    setMode,
    setText,
    setConsoles,
    setRegion,
    setLanguage,
    setToggled,
    setShowAll,
    clearFilters,
    filters
  }
}
