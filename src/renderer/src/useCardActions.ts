import { useCallback, useEffect, useRef, useState } from 'react'
import type { EjectOutcome } from '../../core/types'

export type CopyState = 'idle' | 'copied' | 'failed'
export type EjectState = 'idle' | 'ejecting' | 'busy' | 'in-use' | 'failed'

/** Copy report and Eject for one card. Lives in Report, so it survives switching tabs. */
export function useCardActions(driveId: string, onEjected: (driveId: string) => void) {
  const [copy, setCopy] = useState<CopyState>('idle')
  const [eject, setEject] = useState<EjectState>('idle')
  /** The tool still running on the card, when the eject was refused for it: its job name and id, for Stop. */
  const [ejectTool, setEjectTool] = useState<{ job: string; toolId: string } | null>(null)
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
    setEjectTool(null)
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
    if (outcome.status === 'in-use') setEjectTool(outcome.tool ?? null)
  }, [driveId, onEjected])

  /** Stops the tool that is running on the card. The person can then eject again. */
  const stopTool = useCallback(async () => {
    if (!ejectTool) return
    await window.studio.cancelTool(driveId, ejectTool.toolId)
    if (mounted.current) setEjectTool(null)
  }, [driveId, ejectTool])

  return { copy, copyReport, eject, ejectCard, ejectTool, stopTool }
}
