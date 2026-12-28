import { useCallback, useEffect, useRef, useState } from 'react'
import type { LedgerReadResult } from '../../../preload/handheld-api'
import { FAILED_TEXT, REMOVED_TEXT } from './text'

export interface RepairsState {
  status: 'idle' | 'loading' | 'ready' | 'error' | 'gone'
  result: LedgerReadResult | null
  copied: 'idle' | 'copied' | 'failed'
  message: string | null
  ensureLoaded: () => void
  reload: () => void
  copy: () => void
  openCopy: () => void
}

/** The repair ledger on the History tab. Read when the tab first shows it; the text is copied and opened in the main process. */
export function useRepairs(driveId: string): RepairsState {
  const [status, setStatus] = useState<RepairsState['status']>('idle')
  const [result, setResult] = useState<LedgerReadResult | null>(null)
  const [copied, setCopied] = useState<RepairsState['copied']>('idle')
  const [message, setMessage] = useState<string | null>(null)
  const mounted = useRef(true)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      clearTimeout(timer.current)
    }
  }, [])

  const reload = useCallback(() => {
    setStatus('loading')
    setMessage(null)
    void (async () => {
      try {
        const read = await window.studio.readRepairs(driveId)
        if (!mounted.current) return
        if (read === null) {
          setStatus('gone')
          setResult(null)
        } else {
          setResult(read)
          setStatus('ready')
        }
      } catch {
        if (mounted.current) setStatus('error')
      }
    })()
  }, [driveId])

  const ensureLoaded = useCallback(() => {
    if (status === 'idle') reload()
  }, [status, reload])

  const copy = useCallback(() => {
    void (async () => {
      let ok = false
      try {
        ok = await window.studio.copyRepairs(driveId)
      } catch {
        ok = false
      }
      if (!mounted.current) return
      clearTimeout(timer.current)
      setCopied(ok ? 'copied' : 'failed')
      if (ok) timer.current = setTimeout(() => mounted.current && setCopied('idle'), 4000)
    })()
  }, [driveId])

  const openCopy = useCallback(() => {
    void (async () => {
      try {
        await window.studio.openRepairs(driveId)
      } catch {
        if (mounted.current) setMessage(FAILED_TEXT)
      }
    })()
  }, [driveId])

  return {
    status,
    result,
    copied,
    message: message ?? (status === 'gone' ? REMOVED_TEXT : null),
    ensureLoaded,
    reload,
    copy,
    openCopy
  }
}
