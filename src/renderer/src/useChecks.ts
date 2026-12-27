import { useCallback, useEffect, useRef, useState } from 'react'
import type { BackupCheck } from '../../core/types'

export type CheckState = { status: 'checking' } | { status: 'done'; result: BackupCheck } | { status: 'error' }

export interface ChecksView {
  /** Keyed by backup name. Kept in Report, so it survives switching tabs. */
  checks: Record<string, CheckState>
  check: (name: string) => void
}

/**
 * Re-reads earlier backups one at a time. Results that arrive after Report has closed are dropped.
 * `onFinished` runs after every check so the list of backups can reload.
 */
export function useChecks(driveId: string, onFinished: () => void): ChecksView {
  const [checks, setChecks] = useState<Record<string, CheckState>>({})
  const mounted = useRef(false)
  const finished = useRef(onFinished)
  useEffect(() => {
    finished.current = onFinished
  }, [onFinished])

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const set = useCallback((name: string, state: CheckState) => {
    setChecks((current) => ({ ...current, [name]: state }))
  }, [])

  const check = useCallback(
    (name: string) => {
      set(name, { status: 'checking' })
      window.studio.checkBackup(driveId, name).then(
        (result) => {
          if (!mounted.current) return
          set(name, result ? { status: 'done', result } : { status: 'error' })
          finished.current()
        },
        () => {
          if (!mounted.current) return
          set(name, { status: 'error' })
          finished.current()
        }
      )
    },
    [driveId, set]
  )

  return { checks, check }
}
