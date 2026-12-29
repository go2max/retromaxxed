import { useCallback, useEffect, useRef, useState } from 'react'
import type { EjectOutcome } from '../../core/types'

export type CopyState = 'idle' | 'copied' | 'failed'
export type EjectState = 'idle' | 'ejecting' | 'busy' | 'in-use' | 'failed'

/** Copy report and Eject for one card. Lives in Report, so it survives switching tabs. */
export function useCardActions(driveId: string, onEjected: (driveId: string) => void) {
  const [copy, setCopy] = useState<CopyState>('idle')
  const [eject, setEject] = useState<EjectState>('idle')
  const mounted = useRef(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      clearTimeout(timer.current)
    }
  }, [])

  const copyReport = useCallback(async () => {
    let ok = false
    try {
      ok = await window.studio.copyReport(driveId)
    } catch {
      ok = false
    }
    if (!mounted.current) return
    clearTimeout(timer.current)
    setCopy(ok ? 'copied' : 'failed')
    if (ok) {
      timer.current = setTimeout(() => {
        if (mounted.current) setCopy('idle')
      }, 4000)
    }
  }, [driveId])

  const ejectCard = useCallback(async () => {
    setEject('ejecting')
    let outcome: EjectOutcome
    try {
      outcome = await window.studio.ejectCard(driveId)
    } catch {
      outcome = { status: 'failed' }
    }
    // Done closes the report, which unmounts this hook, so the parent is told first.
    if (outcome.status === 'done') {
      onEjected(driveId)
      return
    }
    if (!mounted.current) return
    setEject(outcome.status === 'in-use' || outcome.status === 'busy' ? outcome.status : 'failed')
  }, [driveId, onEjected])

  return { copy, copyReport, eject, ejectCard }
}
