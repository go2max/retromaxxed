import { useCallback, useEffect, useRef, useState } from 'react'
import type { BackupProgress } from '../../core/types'
import type { RestoreOutcome, RestorePreview, RestoreTarget } from '../../core/save-restore'
import type { SavesView } from '../../core/saves-view'

export interface SaveVersion {
  id: string
  seen: string
  empty: boolean
  /** From a shared file. Only chosen when the person picks it. */
  shared: boolean
  bytes: number
  files: number
}

export type SavesLoad = { status: 'loading' } | { status: 'ready'; view: SavesView } | { status: 'error' }

/** A preview waiting to be confirmed. `label` names what it would do, in plain words. */
export type PreviewState =
  | { status: 'loading'; label: string }
  | { status: 'ready'; label: string; preview: RestorePreview; targets: RestoreTarget[] }
  | { status: 'error'; label: string; message: string }

export interface SavesState {
  view: SavesLoad
  reload: () => Promise<void>
  /** Null until the setting is read. */
  keepOn: boolean | null
  setKeepOn: (on: boolean) => void
  keeping: boolean
  /** Adds the card's changed saves to the computer's copies. Runs by itself when the card's report opens, if the switch is on. */
  keepNow: () => Promise<void>
  /** Hides missing saves from the top of the tab, by key, or all of them with 'all'. Their copies stay. */
  dismiss: (keys: string[] | 'all') => Promise<void>
  /** The save whose versions are open, or null. */
  openKey: string | null
  openSave: (key: string | null) => void
  versions: Record<string, SaveVersion[] | 'loading' | 'error'>
  preview: PreviewState | null
  /** Works out what putting these saves back would do. Shows the preview; nothing is written until it is confirmed. */
  previewRestore: (label: string, targets: RestoreTarget[]) => void
  cancelPreview: () => void
  applying: boolean
  progress: BackupProgress | null
  result: { outcome: RestoreOutcome; at: number } | null
  /** Confirms the open preview. */
  apply: () => void
  announcement: string
}

/** An outcome for a put-back that wrote nothing. */
function failedOutcome(failure: 'changed-since-preview' | 'other'): RestoreOutcome {
  return { parts: [], failure, titles: [], skipped: [] }
}

/** Saves tab state. Held in the report, so switching tabs doesn't read the card again. */
export function useSaves(driveId: string, onChanged: () => Promise<void> | void): SavesState {
  const [view, setView] = useState<SavesLoad>({ status: 'loading' })
  const [keepOn, setKeepOnState] = useState<boolean | null>(null)
  const [keeping, setKeeping] = useState(false)
  const [openKey, setOpenKey] = useState<string | null>(null)
  const [versions, setVersions] = useState<SavesState['versions']>({})
  const [preview, setPreview] = useState<PreviewState | null>(null)
  const [applying, setApplying] = useState(false)
  const [progress, setProgress] = useState<BackupProgress | null>(null)
  const [result, setResult] = useState<SavesState['result']>(null)
  const [announcement, setAnnouncement] = useState('')
  const mounted = useRef(true)
  const latest = useRef(0)
  const onChangedRef = useRef(onChanged)
  onChangedRef.current = onChanged

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const reload = useCallback(async () => {
    const ticket = ++latest.current
    try {
      const next = await window.studio.savesView(driveId)
      if (!mounted.current || ticket !== latest.current) return
      setView(next ? { status: 'ready', view: next } : { status: 'error' })
    } catch {
      if (mounted.current && ticket === latest.current) setView({ status: 'error' })
    }
  }, [driveId])

  useEffect(() => {
    setView({ status: 'loading' })
    setPreview(null)
    setResult(null)
    setOpenKey(null)
    setVersions({})
    void reload()
  }, [reload])

  useEffect(() => {
    void window.studio.keepSavesOnPlug().then(
      (on) => {
        if (mounted.current) setKeepOnState(on)
      },
      () => {
        if (mounted.current) setKeepOnState(true)
      }
    )
  }, [])

  const keepNow = useCallback(async () => {
    setKeeping(true)
    try {
      const outcome = await window.studio.keepSaves(driveId)
      if (!mounted.current) return
      if (outcome && outcome.added > 0) {
        setAnnouncement(`Kept ${outcome.added} new ${outcome.added === 1 ? 'copy' : 'copies'} of saves on this computer.`)
      }
    } catch {
      /* A failed keep is not shown as an error here: the saves on the card are unchanged. */
    } finally {
      if (mounted.current) setKeeping(false)
      await reload()
    }
  }, [driveId, reload])

  const dismiss = useCallback(
    async (keys: string[] | 'all') => {
      await window.studio.dismissSaves(driveId, keys).catch(() => null)
      await reload()
    },
    [driveId, reload]
  )

  const setKeepOn = useCallback((on: boolean) => {
    setKeepOnState(on)
    void window.studio.setKeepSavesOnPlug(on).catch(() => {})
  }, [])

  const openSave = useCallback(
    (key: string | null) => {
      setOpenKey(key)
      if (key === null) return
      setVersions((current) => (current[key] ? current : { ...current, [key]: 'loading' }))
      void window.studio.saveVersions(driveId, key).then(
        (list) => {
          if (!mounted.current) return
          setVersions((current) => ({ ...current, [key]: list ?? 'error' }))
        },
        () => {
          if (mounted.current) setVersions((current) => ({ ...current, [key]: 'error' }))
        }
      )
    },
    [driveId]
  )

  const previewRestore = useCallback(
    (label: string, targets: RestoreTarget[]) => {
      setResult(null)
      setPreview({ status: 'loading', label })
      void window.studio.planSaves(driveId, targets).then(
        (next) => {
          if (!mounted.current) return
          setPreview(
            next
              ? { status: 'ready', label, preview: next, targets }
              : { status: 'error', label, message: "The card couldn't be read, so nothing was put back. Plug it back in and try again." }
          )
        },
        () => {
          if (mounted.current) setPreview({ status: 'error', label, message: "Something went wrong, so nothing was put back." })
        }
      )
    },
    [driveId]
  )

  const cancelPreview = useCallback(() => setPreview(null), [])

  const apply = useCallback(() => {
    if (!preview || preview.status !== 'ready' || applying) return
    const planId = preview.preview.planId
    setApplying(true)
    setProgress(null)
    const stop = window.studio.onSavesProgress((next) => {
      if (mounted.current) setProgress(next)
    })
    void window.studio
      .applySaves(driveId, planId)
      .then(async (outcome) => {
        if (!mounted.current) return
        if (outcome === null || 'status' in outcome) {
          setResult({ outcome: failedOutcome('other'), at: Date.now() })
        } else {
          setResult({ outcome, at: Date.now() })
          const finished = outcome.parts.length > 0 && outcome.parts.every((p) => p.outcome.status === 'done')
          setAnnouncement(finished ? 'Saves put back.' : 'Putting saves back did not finish.')
        }
        setPreview(null)
        await reload()
        await onChangedRef.current()
      })
      .catch(() => {
        if (mounted.current) setResult({ outcome: failedOutcome('other'), at: Date.now() })
      })
      .finally(() => {
        stop()
        if (mounted.current) {
          setApplying(false)
          setProgress(null)
        }
      })
  }, [applying, driveId, preview, reload])

  return {
    view,
    reload,
    keepOn,
    setKeepOn,
    keeping,
    keepNow,
    dismiss,
    openKey,
    openSave,
    versions,
    preview,
    previewRestore,
    cancelPreview,
    applying,
    progress,
    result,
    apply,
    announcement
  }
}
