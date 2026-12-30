import { NOT_THIS_CARD } from '../../../core/card-messages'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { GameFix } from '../../../core/handheld-types'
import type { BackupProgress, UndoOutcome } from '../../../core/types'
import type { ProblemRow, ProblemsFix, ProblemsReport } from '../../../preload/handheld-api'
import { BUSY_TEXT, CHECK_FAILED_TEXT, FAILED_CHANGE_TEXT, REMOVED_TEXT, isBusy } from './text'

/** The result of one fix on one game, shown under that game until the person leaves the screen. */
export interface FixResult {
  label: string
  /** Set when the change can be put back. */
  undoId: string | null
  state: 'done' | 'putting-back' | 'put-back' | 'failed'
  message: string | null
}

export interface ProblemsState {
  report: ProblemsReport | null
  checking: boolean
  progress: BackupProgress | null
  stopped: boolean
  message: string | null
  deep: boolean
  setDeep: (deep: boolean) => void
  /** Runs the first check the first time the screen opens for this card. Later opens keep the list. */
  ensureChecked: () => void
  check: () => void
  cancel: () => void
  /** The fix waiting for a yes or no, as "gameId" and "fix id" joined by a line break. */
  asking: string | null
  ask: (gameId: string, fixId: string) => void
  cancelAsk: () => void
  /** The game whose fix is being applied right now. */
  fixing: string | null
  results: Record<string, FixResult>
  apply: (problem: ProblemRow, fix: GameFix) => void
  putBack: (gameId: string) => void
}

const WRITE_PROTECTED = 'This card is write-protected, so nothing was changed. Check for a small lock switch on the card adapter.'

function resultOf(outcome: ProblemsFix | null, label: string): FixResult {
  if (outcome === null || outcome.status === 'failed' && outcome.reason === 'card-removed') {
    return { label, undoId: null, state: 'failed', message: REMOVED_TEXT }
  }
  if (isBusy(outcome)) return { label, undoId: null, state: 'failed', message: BUSY_TEXT }
  if (outcome.status === 'done') return { label, undoId: outcome.undoId, state: 'done', message: null }
  if (outcome.status === 'changed') {
    return { label, undoId: null, state: 'failed', message: 'This game has changed since the check, so nothing was done. Check again to see it as it is now.' }
  }
  if (outcome.reason === 'not-supported') return { label, undoId: null, state: 'failed', message: WRITE_PROTECTED }
  return { label, undoId: null, state: 'failed', message: FAILED_CHANGE_TEXT }
}

const UNDO_WORDS: Record<Extract<UndoOutcome, { status: 'failed' }>['reason'], string> = {
  'changed-since-preview': 'Something on the card changed since, so nothing was put back.',
  'other-card': NOT_THIS_CARD,
  'card-file-list': 'Nothing was written. This card\'s file list is damaged. Back up this card first.',
  'read-only': WRITE_PROTECTED,
  'card-removed': REMOVED_TEXT,
  'no-room': 'The card is full, so nothing was put back.',
  freed: 'These files were deleted to free space, so they can\'t be put back.',
  freeing: 'Freeing this space stopped part way, so it can\'t be put back.',
  'not-confirmed': 'Nothing was put back.',
  'not-freeable': 'Nothing was put back.',
  other: FAILED_CHANGE_TEXT
}

/** Problems on the Games tab: the check, its progress and stop, and each fix with its confirmation and undo. */
export function useProblems(driveId: string, reloadGames: () => void): ProblemsState {
  const [report, setReport] = useState<ProblemsReport | null>(null)
  const [checking, setChecking] = useState(false)
  const [progress, setProgress] = useState<BackupProgress | null>(null)
  const [stopped, setStopped] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [deep, setDeepState] = useState(false)
  const [asking, setAsking] = useState<string | null>(null)
  const [fixing, setFixing] = useState<string | null>(null)
  const [results, setResults] = useState<Record<string, FixResult>>({})
  const mounted = useRef(true)
  const started = useRef(false)
  const checkingRef = useRef(false)
  const fixingRef = useRef(false)
  const deepRef = useRef(false)
  const reloadRef = useRef(reloadGames)
  reloadRef.current = reloadGames

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const setDeep = useCallback((value: boolean) => {
    deepRef.current = value
    setDeepState(value)
  }, [])

  const check = useCallback(() => {
    if (checkingRef.current) return
    checkingRef.current = true
    setChecking(true)
    setMessage(null)
    setProgress(null)
    const stopListening = window.studio.onProblemsProgress((next) => {
      if (mounted.current) setProgress(next)
    })
    void (async () => {
      try {
        const result = await window.studio.checkProblems(driveId, deepRef.current)
        if (!mounted.current) return
        if (result === null || result.status === 'card-removed') setMessage(REMOVED_TEXT)
        else if (result.status === 'busy') setMessage(BUSY_TEXT)
        else if (result.status === 'failed') setMessage(CHECK_FAILED_TEXT)
        else {
          setReport(result.report)
          setStopped(result.stopped)
          setResults({})
        }
      } catch {
        if (mounted.current) setMessage(FAILED_CHANGE_TEXT)
      } finally {
        stopListening()
        checkingRef.current = false
        if (mounted.current) {
          setChecking(false)
          setProgress(null)
        }
      }
    })()
  }, [driveId])

  const ensureChecked = useCallback(() => {
    if (started.current) return
    started.current = true
    check()
  }, [check])

  const cancel = useCallback(() => {
    void window.studio.cancelProblems()
  }, [])

  const apply = useCallback(
    (problem: ProblemRow, fix: GameFix) => {
      if (fixingRef.current) return
      fixingRef.current = true
      setAsking(null)
      setFixing(problem.gameId)
      void (async () => {
        let next: FixResult
        try {
          const outcome = await window.studio.applyProblemFix(driveId, problem.gameId, fix, deepRef.current)
          next = resultOf(outcome, fix.label)
        } catch {
          next = resultOf(null, fix.label)
        }
        if (!mounted.current) return
        setResults((current) => ({ ...current, [problem.gameId]: next }))
        setFixing(null)
        fixingRef.current = false
        if (next.state === 'done') reloadRef.current()
      })()
    },
    [driveId]
  )

  const putBack = useCallback(
    (gameId: string) => {
      const current = results[gameId]
      if (!current?.undoId) return
      const undoId = current.undoId
      setResults((all) => ({ ...all, [gameId]: { ...current, state: 'putting-back', message: null } }))
      void (async () => {
        let next: FixResult
        try {
          const outcome = await window.studio.putBack(driveId, undoId)
          if (outcome === null) next = { ...current, state: 'failed', undoId, message: REMOVED_TEXT }
          else if (isBusy(outcome)) next = { ...current, state: 'done', undoId, message: BUSY_TEXT }
          else if (outcome.status === 'done') next = { ...current, state: 'put-back', undoId: null, message: null }
          else if (outcome.status === 'partial') {
            next = { ...current, state: 'failed', undoId, message: `${outcome.files} put back. ${outcome.left.length} couldn't be put back.` }
          } else next = { ...current, state: 'done', undoId, message: UNDO_WORDS[outcome.reason] }
        } catch {
          next = { ...current, state: 'done', undoId, message: FAILED_CHANGE_TEXT }
        }
        if (!mounted.current) return
        setResults((all) => ({ ...all, [gameId]: next }))
        if (next.state === 'put-back') reloadRef.current()
      })()
    },
    [driveId, results]
  )

  return {
    report,
    checking,
    progress,
    stopped,
    message,
    deep,
    setDeep,
    ensureChecked,
    check,
    cancel,
    asking,
    ask: (gameId, fixId) => setAsking(`${gameId}\n${fixId}`),
    cancelAsk: () => setAsking(null),
    fixing,
    results,
    apply,
    putBack
  }
}
