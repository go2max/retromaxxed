import { useCallback, useEffect, useRef, useState } from 'react'
import type { BackupCheck, BackupCheckRecord, BackupProgress } from '../../core/types'

export type CheckState = { status: 'checking' } | { status: 'done'; result: BackupCheck } | { status: 'error' }

export interface ChecksView {
  /** Keyed by backup name, for this session. Kept in Report, so it survives switching tabs. */
  checks: Record<string, CheckState>
  /** The last finished check of each backup, from the app's own record. Keyed by backup name. */
  last: Record<string, BackupCheckRecord>
  /** The backup being read right now, with how far it has got. */
  current: { name: string; progress: BackupProgress | null } | null
  /** True while a check or a Verify-all run is going. */
  running: boolean
  /** True after Stop was pressed, until the run ends. */
  stopping: boolean
  check: (name: string) => void
  checkAll: (names: string[]) => void
  stop: () => void
}

/**
 * Re-reads earlier backups one at a time. Verify-all runs them in order and stops early when asked.
 * Results that arrive after Report has closed are dropped. `onFinished` runs after each check so the list can reload.
 */
export function useChecks(driveId: string, onFinished: () => void, kept = false): ChecksView {
  const [checks, setChecks] = useState<Record<string, CheckState>>({})
  const [last, setLast] = useState<Record<string, BackupCheckRecord>>({})
  const [current, setCurrent] = useState<ChecksView['current']>(null)
  const [running, setRunning] = useState(false)
  const [stopping, setStopping] = useState(false)
  const mounted = useRef(false)
  const stopRequested = useRef(false)
  const runningNow = useRef(false)
  const finished = useRef(onFinished)
  useEffect(() => {
    finished.current = onFinished
  }, [onFinished])

  useEffect(() => {
    mounted.current = true
    const stopListening = window.studio.onBackupCheckProgress((progress) => {
      if (mounted.current) setCurrent((now) => (now ? { ...now, progress } : now))
    })
    // A kept card (on the page "Backups on this computer") is named by its record and backup number; it has no last-check line.
    if (!kept) {
      void window.studio.lastBackupChecks(driveId).then(
        (records) => {
          if (mounted.current && records) setLast(Object.fromEntries(records.map((r) => [r.name, r])))
        },
        () => {}
      )
    }
    return () => {
      mounted.current = false
      stopListening()
    }
  }, [driveId, kept])

  const set = useCallback((name: string, state: CheckState | null) => {
    setChecks((now) => {
      const next = { ...now }
      if (state) next[name] = state
      else delete next[name]
      return next
    })
  }, [])

  /** Runs one check and waits for it. Never throws. */
  const checkOne = useCallback(
    async (name: string) => {
      set(name, { status: 'checking' })
      setCurrent({ name, progress: null })
      let result: BackupCheck | null = null
      try {
        result = kept ? await window.studio.checkKeptBackup(driveId, Number(name)) : await window.studio.checkBackup(driveId, name)
      } catch {
        result = null
      }
      if (!mounted.current) return
      setCurrent(null)
      // A kept row shows its own stop line; the Backup page drops a stopped check, as before.
      if (result?.status === 'stopped' && !kept) set(name, null)
      else set(name, result ? { status: 'done', result } : { status: 'error' })
      if (!kept) {
        const records = await window.studio.lastBackupChecks(driveId).catch(() => null)
        if (mounted.current && records) setLast(Object.fromEntries(records.map((r) => [r.name, r])))
      }
      if (mounted.current) finished.current()
    },
    [driveId, set, kept]
  )

  const checkAll = useCallback(
    (names: string[]) => {
      if (runningNow.current || names.length === 0) return
      runningNow.current = true
      stopRequested.current = false
      setRunning(true)
      setStopping(false)
      void (async () => {
        for (const name of names) {
          if (stopRequested.current || !mounted.current) break
          await checkOne(name)
        }
        runningNow.current = false
        if (mounted.current) {
          setRunning(false)
          setStopping(false)
          setCurrent(null)
        }
      })()
    },
    [checkOne]
  )

  const check = useCallback((name: string) => checkAll([name]), [checkAll])

  const stop = useCallback(() => {
    if (!runningNow.current) return
    stopRequested.current = true
    setStopping(true)
    void window.studio.stopBackupCheck().catch(() => {})
  }, [])

  return { checks, last, current, running, stopping, check, checkAll, stop }
}
