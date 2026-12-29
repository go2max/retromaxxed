import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { LogFile, LogReport } from '../../core/types'
import type { OpenLogResult } from '../../preload'
import { combineLogs, LINE_STEP, mergeFindings, visibleLines, type MergedFinding } from './logView'
import type { Loaded } from './useBackup'

export type LogsMode = 'one' | 'all'
export type ShareState = 'idle' | 'copied' | 'failed'

/** The line the last link asked for. The seq changes on every link, so the same line can be asked for again. */
export interface LogsJump {
  logId: string
  n: number
  seq: number
}

export interface LogsView {
  report: Loaded<LogReport> | null
  /** Every log in view, newest first: the card's logs and any opened from the computer. */
  logs: LogFile[]
  findings: MergedFinding[]
  notes: string[]
  mode: LogsMode
  setMode: (mode: LogsMode) => void
  /** The log shown in One at a time. The newest one until another is chosen. */
  selected: LogFile | null
  select: (logId: string) => void
  onlyProblems: boolean
  setOnlyProblems: (on: boolean) => void
  query: string
  setQuery: (query: string) => void
  /** Lines shown per log, when it is more than the first step. */
  shown: Record<string, number>
  showMore: (logId: string) => void
  jump: LogsJump | null
  jumpTo: (logId: string, n: number) => void
  checking: boolean
  check: () => void
  openProblem: boolean
  openFile: () => void
  share: ShareState
  copyForSharing: () => void
  ensureLoaded: () => void
}

/**
 * Logs tab state for one card. Held in Report, so the choices, the search and the opened logs survive switching tabs.
 * Report is keyed by card, so each card starts fresh.
 */
export function useLogs(driveId: string): LogsView {
  const [report, setReport] = useState<Loaded<LogReport> | null>(null)
  const [opened, setOpened] = useState<LogFile[]>([])
  const [mode, setMode] = useState<LogsMode>('one')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [onlyProblems, setOnlyProblems] = useState(false)
  const [query, setQuery] = useState('')
  const [shown, setShown] = useState<Record<string, number>>({})
  const [jump, setJump] = useState<LogsJump | null>(null)
  const [checking, setChecking] = useState(false)
  const [openProblem, setOpenProblem] = useState(false)
  const [share, setShare] = useState<ShareState>('idle')
  const requested = useRef(false)
  const mounted = useRef(false)
  const ticket = useRef(0)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const logs = useMemo(() => combineLogs(report?.status === 'ready' ? report.value : null, opened), [report, opened])
  const findings = useMemo(() => mergeFindings(logs), [logs])
  const selected = logs.find((log) => log.id === selectedId) ?? logs[0] ?? null

  const check = useCallback(() => {
    const current = ++ticket.current
    setChecking(true)
    window.studio
      .readLogs(driveId)
      .then(
        (value) => {
          if (mounted.current && current === ticket.current) setReport(value ? { status: 'ready', value } : { status: 'error' })
        },
        () => {
          if (mounted.current && current === ticket.current) setReport({ status: 'error' })
        }
      )
      .finally(() => {
        if (mounted.current && current === ticket.current) setChecking(false)
      })
  }, [driveId])

  const ensureLoaded = useCallback(() => {
    if (requested.current) return
    requested.current = true
    check()
  }, [check])

  const openFile = useCallback(() => {
    window.studio.openLog().then(
      (result: OpenLogResult) => {
        if (!mounted.current || result === null) return
        if ('problem' in result) {
          setOpenProblem(true)
          return
        }
        setOpenProblem(false)
        setOpened((current) => [...current.filter((log) => log.id !== result.id), result])
        setSelectedId(result.id)
      },
      () => {
        if (mounted.current) setOpenProblem(true)
      }
    )
  }, [])

  const select = useCallback((logId: string) => setSelectedId(logId), [])

  const showMore = useCallback((logId: string) => {
    setShown((current) => ({ ...current, [logId]: (current[logId] ?? LINE_STEP) + LINE_STEP }))
  }, [])

  const jumpTo = useCallback(
    (logId: string, n: number) => {
      const log = logs.find((item) => item.id === logId)
      if (!log) return
      // A line hidden by the filters is shown by clearing them first.
      let visible = visibleLines(log, onlyProblems, query)
      if (!visible.some((line) => line.n === n)) {
        setOnlyProblems(false)
        setQuery('')
        visible = log.lines
      }
      const index = visible.findIndex((line) => line.n === n)
      if (index < 0) return
      setSelectedId(logId)
      // Makes sure the line is rendered: the step that holds it is shown.
      setShown((current) => {
        const needed = Math.ceil((index + 1) / LINE_STEP) * LINE_STEP
        return needed > (current[logId] ?? LINE_STEP) ? { ...current, [logId]: needed } : current
      })
      setJump((current) => ({ logId, n, seq: (current?.seq ?? 0) + 1 }))
    },
    [logs, onlyProblems, query]
  )

  const copyForSharing = useCallback(() => {
    const ids = mode === 'one' ? (selected ? [selected.id] : []) : logs.map((log) => log.id)
    if (ids.length === 0) return
    window.studio.copyLogs(driveId, ids).then(
      (ok) => {
        if (mounted.current) setShare(ok ? 'copied' : 'failed')
      },
      () => {
        if (mounted.current) setShare('failed')
      }
    )
  }, [driveId, mode, selected, logs])

  return {
    report,
    logs,
    findings,
    notes: report?.status === 'ready' ? report.value.notes : [],
    mode,
    setMode,
    selected,
    select,
    onlyProblems,
    setOnlyProblems,
    query,
    setQuery,
    shown,
    showMore,
    jump,
    jumpTo,
    checking,
    check,
    openProblem,
    openFile,
    share,
    copyForSharing,
    ensureLoaded
  }
}
