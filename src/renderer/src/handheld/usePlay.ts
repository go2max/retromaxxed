import { useCallback, useEffect, useRef, useState } from 'react'
import type { PlayReport, Suggestion } from '../../../preload/handheld-api'
import type { MenuStats } from '../../../core/menu-counts'
import { isBusy } from './text'

export interface PlayState {
  report: PlayReport | null
  status: 'loading' | 'ready' | 'error'
  suggestion: Suggestion | null
  /** True once the card has no more games to offer. */
  noSuggestion: boolean
  suggesting: boolean
  /** The menu's own start counts. Kept apart from play times. */
  menu: MenuStats | null
  menuStatus: 'loading' | 'ready' | 'error'
  ensureLoaded: () => void
  anotherOne: () => void
  /** Saves the menu counts as CSV. Resolves to the status text, or null when nothing was saved. */
  saveMenu: () => Promise<string | null>
}

/**
 * The Play tab: play times, boards, badges and one suggestion at a time. Held per card, so it reads the card once per
 * opening of the card. The first open also writes badges and suggestions for the handheld, if recording is on; the
 * main process does that quietly and skips it while another card action runs.
 */
export function usePlay(driveId: string): PlayState {
  const [report, setReport] = useState<PlayReport | null>(null)
  const [status, setStatus] = useState<PlayState['status']>('loading')
  const [suggestion, setSuggestion] = useState<Suggestion | null>(null)
  const [noSuggestion, setNoSuggestion] = useState(false)
  const [suggesting, setSuggesting] = useState(false)
  const mounted = useRef(true)
  const started = useRef(false)
  const suggestingRef = useRef(false)
  const [menu, setMenu] = useState<MenuStats | null>(null)
  const [menuStatus, setMenuStatus] = useState<PlayState['menuStatus']>('loading')

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const pickOne = useCallback(async () => {
    if (suggestingRef.current) return
    suggestingRef.current = true
    setSuggesting(true)
    try {
      const next = await window.studio.suggestPlay(driveId)
      if (!mounted.current) return
      if (next === null || isBusy(next)) {
        setSuggestion(null)
        setNoSuggestion(true)
      } else {
        setSuggestion(next)
        setNoSuggestion(false)
      }
    } catch {
      if (mounted.current) setNoSuggestion(true)
    } finally {
      suggestingRef.current = false
      if (mounted.current) setSuggesting(false)
    }
  }, [driveId])

  const ensureLoaded = useCallback(() => {
    if (started.current) return
    started.current = true
    void (async () => {
      try {
        const read = await window.studio.readPlays(driveId)
        if (!mounted.current) return
        setReport(read)
        setStatus(read ? 'ready' : 'error')
      } catch {
        if (mounted.current) setStatus('error')
      }
      try {
        const counts = await window.studio.readMenuStats(driveId)
        if (mounted.current) {
          setMenu(counts)
          setMenuStatus(counts ? 'ready' : 'error')
        }
      } catch {
        if (mounted.current) setMenuStatus('error')
      }
      // Quiet: badges and suggestions are written only if recording is on, and never over another card action.
      void window.studio.syncPlays(driveId).catch(() => null)
      void pickOne()
    })()
  }, [driveId, pickOne])

  return {
    report,
    status,
    suggestion,
    noSuggestion,
    suggesting,
    menu,
    menuStatus,
    ensureLoaded,
    anotherOne: () => void pickOne(),
    saveMenu: async () => {
      const result = await window.studio.saveMenuStats(driveId)
      if (!result) return 'That did not work. Check the card is still in.'
      if (result.status === 'saved') return `Saved ${Number(result.games).toLocaleString()} games. The card was not changed.`
      if (result.status === 'nothing') return 'There were no counts to save.'
      if (result.status === 'cancelled') return null
      if (result.reason === 'on-card') return 'Choose a folder on your computer. Saving to the card is not allowed here.'
      return 'The file could not be saved. Try another folder.'
    }
  }
}
