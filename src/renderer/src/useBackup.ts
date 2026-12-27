import { useCallback, useEffect, useRef, useState } from 'react'
import type { BackupOutcome, BackupPlan, BackupProgress, BackupSummary } from '../../core/types'

export type Loaded<T> = { status: 'loading' } | { status: 'error' } | { status: 'ready'; value: T }

export interface BackupView {
  plan: Loaded<BackupPlan> | null
  backups: Loaded<BackupSummary[]> | null
  running: boolean
  progress: BackupProgress | null
  outcome: BackupOutcome | null
  announcement: string
  ensureLoaded: () => void
  start: () => void
  openFolder: () => void
  /** Reloads the list of earlier backups. */
  reloadBackups: () => void
}

/**
 * Backup state for one card. It lives in Report, so it survives switching tabs.
 * Report is keyed by card, so one card's result never shows on another.
 * Results that arrive after Report has closed are dropped.
 */
export function useBackup(driveId: string): BackupView {
  const [plan, setPlan] = useState<Loaded<BackupPlan> | null>(null)
  const [backups, setBackups] = useState<Loaded<BackupSummary[]> | null>(null)
  const [running, setRunning] = useState(false)
  const [progress, setProgress] = useState<BackupProgress | null>(null)
  const [outcome, setOutcome] = useState<BackupOutcome | null>(null)
  const [announcement, setAnnouncement] = useState('')
  const mounted = useRef(false)
  const requested = useRef(false)
  const busy = useRef(false)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const refreshBackups = useCallback(async () => {
    try {
      const list = await window.studio.listBackups(driveId)
      if (mounted.current) setBackups(list ? { status: 'ready', value: list } : { status: 'error' })
    } catch {
      if (mounted.current) setBackups({ status: 'error' })
    }
  }, [driveId])

  /** Counts files and lists earlier backups the first time the Backup tab opens. */
  const ensureLoaded = useCallback(() => {
    if (requested.current) return
    requested.current = true
    setPlan({ status: 'loading' })
    setBackups({ status: 'loading' })
    window.studio.planBackup(driveId).then(
      (value) => {
        if (mounted.current) setPlan(value ? { status: 'ready', value } : { status: 'error' })
      },
      () => {
        if (mounted.current) setPlan({ status: 'error' })
      }
    )
    void refreshBackups()
  }, [driveId, refreshBackups])

  const start = useCallback(async () => {
    if (busy.current) return
    busy.current = true
    setRunning(true)
    setProgress(null)
    setOutcome(null)
    setAnnouncement('Backup started.')
    const stop = window.studio.onBackupProgress((next) => {
      if (mounted.current) setProgress(next)
    })
    let result: BackupOutcome
    try {
      // A null answer means the card has gone.
      result = (await window.studio.createBackup(driveId)) ?? { status: 'failed', reason: 'card-removed' }
    } catch {
      result = { status: 'failed', reason: 'other' }
    } finally {
      stop()
      busy.current = false
    }
    if (!mounted.current) return
    setOutcome(result)
    setRunning(false)
    setProgress(null)
    setAnnouncement(
      result.status === 'complete'
        ? 'Backup finished.'
        : result.status === 'incomplete'
          ? 'Backup finished, but some files could not be read.'
          : 'Backup did not finish.'
    )
    void refreshBackups()
  }, [driveId, refreshBackups])

  const openFolder = useCallback(() => {
    void window.studio.openBackupFolder(driveId).catch(() => {})
  }, [driveId])

  return { plan, backups, running, progress, outcome, announcement, ensureLoaded, start, openFolder, reloadBackups: refreshBackups }
}
