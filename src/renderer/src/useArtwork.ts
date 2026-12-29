import { useCallback, useEffect, useRef, useState } from 'react'
import type { ArtReport } from '../../core/types'

/** "needs": no usable picture, or a stand-in picture, not counting "couldn't check". "missing": none, or the listed file isn't there. */
export type ArtFilter = 'needs' | 'missing' | 'placeholder' | 'unchecked' | 'all'

const PICTURES_KEY = 'rk3326-studio.gameplayPictures'

export type ArtCheck = { status: 'checking'; done: number; total: number } | { status: 'ready'; report: ArtReport } | { status: 'error' }

function readPictures(): boolean {
  try {
    return window.localStorage.getItem(PICTURES_KEY) === '1'
  } catch {
    // Storage can be blocked. The option then starts off, as it always does.
    return false
  }
}

function savePictures(on: boolean): void {
  try {
    window.localStorage.setItem(PICTURES_KEY, on ? '1' : '0')
  } catch {
    // Not remembered, but the choice still applies for this session.
  }
}

export interface ArtworkView {
  /** Null until the Artwork view is first opened. */
  check: ArtCheck | null
  /** Starts the check once. Also retries after a failed check. */
  ensureChecked: () => void
  /** Checks again after a picture has changed. A message, if given, stays above the list until the next change. */
  refresh: (message?: string) => void
  /** The last change's message, or null. */
  notice: string | null
  filter: ArtFilter
  setFilter: (filter: ArtFilter) => void
  /** Whether gameplay pictures may be loaded from the internet. Off by default. */
  pictures: boolean
  setPictures: (on: boolean) => void
  /** Per-console open or closed, once the person has chosen. Consoles open by default. */
  toggled: Record<string, boolean>
  /** Consoles where the person chose to show every row. */
  showAll: Record<string, boolean>
  setToggled: (folder: string, open: boolean) => void
  setShowAll: (folder: string) => void
}

/**
 * Artwork state for one card. It lives in Report, not in the tab, so the check and the choices survive switching tabs.
 * Report is keyed by card, so each card starts fresh.
 */
export function useArtwork(driveId: string): ArtworkView {
  const [check, setCheck] = useState<ArtCheck | null>(null)
  const [filter, setFilter] = useState<ArtFilter>('needs')
  const [pictures, setPicturesState] = useState<boolean>(readPictures)
  const [notice, setNotice] = useState<string | null>(null)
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

  const ensureChecked = useCallback(() => {
    if (requested.current) return
    requested.current = true
    setCheck({ status: 'checking', done: 0, total: 0 })
    const stop = window.studio.onArtProgress((progress) => {
      if (!mounted.current) return
      setCheck((current) =>
        current?.status === 'checking' ? { status: 'checking', done: progress.done, total: progress.total } : current
      )
    })
    window.studio.checkArtwork(driveId).then(
      (report) => {
        if (!mounted.current) return
        if (report) {
          setCheck({ status: 'ready', report })
        } else {
          requested.current = false
          setCheck({ status: 'error' })
        }
      },
      () => {
        if (!mounted.current) return
        requested.current = false
        setCheck({ status: 'error' })
      }
    ).finally(stop)
  }, [driveId])

  // Checks again without leaving the list. The message is kept here, not in the row, because a saved game can leave the list.
  const refresh = useCallback((message?: string) => {
    if (message) setNotice(message)
    window.studio.checkArtwork(driveId).then((report) => {
      if (mounted.current && report) setCheck({ status: 'ready', report })
    }, () => {})
  }, [driveId])

  const setPictures = useCallback((on: boolean) => {
    setPicturesState(on)
    savePictures(on)
  }, [])

  const setToggled = useCallback((folder: string, open: boolean) => {
    setToggledMap((current) => ({ ...current, [folder]: open }))
  }, [])

  const setShowAll = useCallback((folder: string) => {
    setShowAllMap((current) => ({ ...current, [folder]: true }))
  }, [])

  return {
    check,
    ensureChecked,
    refresh,
    notice,
    filter,
    setFilter,
    pictures,
    setPictures,
    toggled,
    showAll,
    setToggled,
    setShowAll
  }
}
