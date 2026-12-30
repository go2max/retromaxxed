import { extrasOf } from '../../core/duplicates'
import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  ApplyOutcome,
  BackupProgress,
  ChangePlan,
  ChangeRecord,
  DuplicateGroup,
  FreeOutcome,
  FreePreviewOutcome,
  UndoOutcome
} from '../../core/types'
import { fileCount } from './format'
import type { Loaded } from './useBackup'

export type ChangesScreen = 'duplicates' | 'preview'

export type PreviewState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  /** backedUp is null when the list of earlier backups couldn't be read. Then nothing is said about backups. */
  | { status: 'ready'; plan: ChangePlan; backedUp: boolean | null }

export interface Notice {
  text: string
  changeId: string
}

export interface ChangesView {
  /** Reloads the change list, for a change made from another tab (such as putting saves back). */
  refreshHistory: () => Promise<void>
  /** Game ids ticked on the Duplicates view. */
  selected: ReadonlySet<string>
  /** Ticks or unticks one copy to be set aside. The kept copy of its group can't be ticked; nothing is ticked without one. */
  toggle: (gameId: string, keptId: string | null) => void
  /** Unticks copies, such as a copy the person has just chosen to keep. */
  unselect: (gameIds: string[]) => void
  /** Ticks every extra (not the kept copy, no save) in the groups given, each against its kept copy. */
  selectExtras: (groups: { group: DuplicateGroup; keptId: string | null }[]) => void
  clearSelection: () => void
  screen: ChangesScreen
  preview: PreviewState | null
  applying: boolean
  progress: BackupProgress | null
  /** Why the last move didn't finish, shown on the preview. */
  outcome: ApplyOutcome | null
  /** Shown on the Duplicates view after a move that finished. */
  notice: Notice | null
  history: Loaded<ChangeRecord[]> | null
  /** The row asking "Put files back?", if any. */
  confirming: string | null
  setConfirming: (changeId: string | null) => void
  undoing: string | null
  undoProgress: BackupProgress | null
  undoResult: { changeId: string; outcome: UndoOutcome } | null
  /** A row the History tab should focus when it opens, set by a link from another tab. */
  focusChangeId: string | null
  setFocusChangeId: (changeId: string | null) => void
  announcement: string
  openPreview: () => void
  /** Opens the same set-aside preview for the games given, without changing the selection. Used by the Play tab. */
  previewGames: (gameIds: readonly string[]) => void
  backToDuplicates: () => void
  apply: () => void
  ensureHistory: () => void
  undo: (changeId: string, anyway?: boolean) => void
  /** Puts back a whole group (one History entry). The key of its running undo is `group:<id>`. */
  undoGroup: (groupId: string, title: string, anyway?: boolean) => void
  /** Freeing space: the change whose delete is running, if any, and the last result. */
  freeing: string | null
  freeResult: { changeId: string; outcome: FreeOutcome } | null
  /** What freeing would delete and keep. Reads only. */
  previewFree: (changeId: string) => Promise<FreePreviewOutcome>
  free: (changeId: string, typed: 'DELETE' | { word: 'DELETE'; confirmed: string[] }) => Promise<void>
}

/** Setting games aside: selection, preview, moving, and the change history. Held in Report, so it survives tab switches. */
export function useChanges(driveId: string, reloadLibrary: () => void): ChangesView {
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set())
  const [screen, setScreen] = useState<ChangesScreen>('duplicates')
  const [preview, setPreview] = useState<PreviewState | null>(null)
  const [applying, setApplying] = useState(false)
  const [progress, setProgress] = useState<BackupProgress | null>(null)
  const [outcome, setOutcome] = useState<ApplyOutcome | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [history, setHistory] = useState<Loaded<ChangeRecord[]> | null>(null)
  const [confirming, setConfirming] = useState<string | null>(null)
  const [undoing, setUndoing] = useState<string | null>(null)
  const [undoProgress, setUndoProgress] = useState<BackupProgress | null>(null)
  const [undoResult, setUndoResult] = useState<{ changeId: string; outcome: UndoOutcome } | null>(null)
  const [freeing, setFreeing] = useState<string | null>(null)
  const [freeResult, setFreeResult] = useState<{ changeId: string; outcome: FreeOutcome } | null>(null)
  const [focusChangeId, setFocusChangeId] = useState<string | null>(null)
  const [announcement, setAnnouncement] = useState('')
  const mounted = useRef(false)
  const historyRequested = useRef(false)
  const busy = useRef(false)
  // Only the newest preview may update the screen.
  const previewRun = useRef(0)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const refreshHistory = useCallback(async () => {
    try {
      const list = await window.studio.listChanges(driveId)
      if (!mounted.current) return
      setHistory(list ? { status: 'ready', value: [...list].sort((a, b) => b.created.localeCompare(a.created)) } : { status: 'error' })
    } catch {
      if (mounted.current) setHistory({ status: 'error' })
    }
  }, [driveId])

  // The card is read again each time History opens, keeping the list already shown until the new one is in. Other tabs
  // change the card too (putting start-up files back from a backup), and a list read once would miss those.
  const ensureHistory = useCallback(() => {
    if (!historyRequested.current) {
      historyRequested.current = true
      setHistory({ status: 'loading' })
    }
    void refreshHistory()
  }, [refreshHistory])

  const toggle = useCallback((gameId: string, keptId: string | null) => {
    setSelected((current) => {
      if (current.has(gameId)) {
        const next = new Set(current)
        next.delete(gameId)
        return next
      }
      // The kept copy stays, so it is never ticked; no copy is ticked until a copy is kept.
      if (keptId === null || keptId === gameId) return current
      return new Set(current).add(gameId)
    })
  }, [])

  const unselect = useCallback((gameIds: string[]) => {
    setSelected((current) => {
      if (!gameIds.some((id) => current.has(id))) return current
      const next = new Set(current)
      for (const id of gameIds) next.delete(id)
      return next
    })
  }, [])

  const selectExtras = useCallback((groups: { group: DuplicateGroup; keptId: string | null }[]) => {
    setSelected((current) => {
      const next = new Set(current)
      for (const { group, keptId } of groups) {
        if (keptId === null) continue
        next.delete(keptId)
        for (const c of extrasOf(group, keptId)) next.add(c.game.id)
      }
      return next
    })
  }, [])

  const clearSelection = useCallback(() => setSelected(new Set()), [])

  const previewGames = useCallback((ids: readonly string[]) => {
    if (ids.length === 0) return
    const run = ++previewRun.current
    setScreen('preview')
    setPreview({ status: 'loading' })
    setOutcome(null)
    setNotice(null)
    setAnnouncement('Making a preview.')
    void (async () => {
      try {
        const [plan, backups] = await Promise.all([
          window.studio.planArchive(driveId, [...ids]),
          window.studio.listBackups(driveId).catch(() => null)
        ])
        if (!mounted.current || run !== previewRun.current) return
        setPreview(
          plan
            ? { status: 'ready', plan, backedUp: backups ? backups.some((b) => b.complete) : null }
            : { status: 'error', message: 'That card is no longer connected. Plug it back in to try again.' }
        )
      } catch {
        if (!mounted.current || run !== previewRun.current) return
        setPreview({ status: 'error', message: "Couldn't make a preview. Nothing was changed." })
      }
    })()
  }, [driveId])

  const openPreview = useCallback(() => previewGames([...selected]), [previewGames, selected])

  const backToDuplicates = useCallback(() => {
    previewRun.current++
    setScreen('duplicates')
    setPreview(null)
    setOutcome(null)
  }, [])

  const apply = useCallback(() => {
    if (preview?.status !== 'ready' || busy.current) return
    const { plan } = preview
    busy.current = true
    setApplying(true)
    setProgress(null)
    setOutcome(null)
    setAnnouncement('Setting files aside.')
    void (async () => {
      const stop = window.studio.onChangeProgress((next) => {
        if (mounted.current) setProgress(next)
      })
      let result: ApplyOutcome
      try {
        // A null answer means the card has gone.
        result = (await window.studio.applyPlan(driveId, plan.id)) ?? { status: 'failed', reason: 'card-removed' }
      } catch {
        result = { status: 'failed', reason: 'other' }
      } finally {
        stop()
        busy.current = false
      }
      if (!mounted.current) return
      setApplying(false)
      setProgress(null)
      // Files may have moved either way, so the library and history are read again.
      reloadLibrary()
      void refreshHistory()
      if (result.status === 'done') {
        setSelected(new Set())
        setScreen('duplicates')
        setPreview(null)
        setNotice({ text: `${fileCount(result.files)} set aside.`, changeId: result.changeId })
        setAnnouncement(`${fileCount(result.files)} set aside.`)
        return
      }
      setOutcome(result)
      if (result.status === 'interrupted') setSelected(new Set())
      setAnnouncement(result.status === 'interrupted' ? 'The move was interrupted.' : 'Nothing was moved.')
    })()
  }, [driveId, preview, refreshHistory, reloadLibrary])

  // One runner for a single change and for a group: the same busy flag, progress and result.
  const runUndo = useCallback(
    (key: string, call: () => Promise<UndoOutcome | null>) => {
      if (busy.current) return
      busy.current = true
      setConfirming(null)
      setUndoing(key)
      setUndoProgress(null)
      setUndoResult(null)
      setAnnouncement('Putting files back.')
      void (async () => {
        const stop = window.studio.onChangeProgress((next) => {
          if (mounted.current) setUndoProgress(next)
        })
        let result: UndoOutcome
        try {
          result = (await call()) ?? { status: 'failed', reason: 'card-removed' }
        } catch {
          result = { status: 'failed', reason: 'other' }
        } finally {
          stop()
          busy.current = false
        }
        if (!mounted.current) return
        setUndoing(null)
        setUndoProgress(null)
        setUndoResult({ changeId: key, outcome: result })
        reloadLibrary()
        void refreshHistory()
        setAnnouncement(
          result.status === 'done'
            ? `${fileCount(result.files)} put back.`
            : result.status === 'partial'
              ? 'Some files could not be put back.'
              : 'Nothing was put back.'
        )
      })()
    },
    [driveId, refreshHistory, reloadLibrary]
  )

  const undo = useCallback(
    (changeId: string, anyway = false) => runUndo(changeId, () => window.studio.undoChange(driveId, changeId, anyway)),
    [driveId, runUndo]
  )

  const undoGroup = useCallback(
    (groupId: string, title: string, anyway = false) => runUndo(`group:${groupId}`, () => window.studio.undoGroup(driveId, groupId, title, anyway)),
    [driveId, runUndo]
  )

  const previewFree = useCallback(
    async (changeId: string): Promise<FreePreviewOutcome> => {
      try {
        return (await window.studio.freePreview(driveId, changeId)) ?? { status: 'failed', reason: 'card-removed' }
      } catch {
        return { status: 'failed', reason: 'other' }
      }
    },
    [driveId]
  )

  const free = useCallback(
    async (changeId: string, typed: 'DELETE' | { word: 'DELETE'; confirmed: string[] }) => {
      if (busy.current) return
      busy.current = true
      setFreeing(changeId)
      setFreeResult(null)
      setAnnouncement('Freeing space.')
      let result: FreeOutcome
      try {
        result = (await window.studio.freeChange(driveId, changeId, typed)) ?? { status: 'failed', reason: 'card-removed' }
      } catch {
        result = { status: 'failed', reason: 'other' }
      } finally {
        busy.current = false
      }
      if (!mounted.current) return
      setFreeing(null)
      setFreeResult({ changeId, outcome: result })
      reloadLibrary()
      void refreshHistory()
      setAnnouncement(
        result.status === 'done'
          ? `${fileCount(result.removed.length)} removed.`
          : result.status === 'interrupted'
            ? 'Freeing space stopped part way.'
            : 'Nothing was removed.'
      )
    },
    [driveId, refreshHistory, reloadLibrary]
  )

  return {
    refreshHistory,
    freeing,
    freeResult,
    previewFree,
    free,
    selected,
    toggle,
    selectExtras,
    unselect,
    clearSelection,
    screen,
    preview,
    applying,
    progress,
    outcome,
    notice,
    history,
    confirming,
    setConfirming,
    undoing,
    undoProgress,
    undoResult,
    focusChangeId,
    setFocusChangeId,
    announcement,
    openPreview,
    previewGames,
    backToDuplicates,
    apply,
    ensureHistory,
    undo,
    undoGroup
  }
}
