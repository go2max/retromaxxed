import { useCallback, useEffect, useRef, useState } from 'react'
import type { FilterSpec, OptionCount } from '../../core/game-filter'
import type { Library } from '../../core/types'
import type { Loaded } from './useBackup'

/*
 * The advanced Games filters (issue #168). The window keeps the choices and the lists of values from the card. The
 * main process reads the details once (`read`) and answers `match` with ids. A match is only asked for after a read
 * has answered, because the tool runs one action at a time: starting one cancels the other.
 */

export const TOOL = 'game-filter'

export interface Summary {
  total: number
  damaged: { folder: string; name: string }[]
  tagsKnown: boolean
  tags: { id: string; name: string; count: number }[]
  consoles: { folder: string; name: string; games: number }[]
  genres: { options: OptionCount[]; total: number }
  developers: { options: OptionCount[]; total: number }
  publishers: { options: OptionCount[]; total: number }
  regions: OptionCount[]
  fileTypes: OptionCount[]
  /** Whether the header inside each file was read for this summary. */
  inside: boolean
  inner: { read: number; noTitle: number; unreadable: number; notLooked: number; reasons: Record<string, number> } | null
}

export interface MatchResult {
  ids: Set<string>
  hint: { key: string; label: string; count: number } | null
  /** The filter the result is for. A result for older choices is not shown. */
  forSpec: FilterSpec
}

export type ReadState =
  | { status: 'idle' }
  | { status: 'reading'; done: number; total: number }
  | { status: 'ready' }
  | { status: 'failed' }
  | { status: 'cancelled' }

export interface GameFilters {
  spec: FilterSpec
  /** True when any advanced choice is on. */
  active: boolean
  setSpec: (next: FilterSpec) => void
  clearAdvanced: () => void
  summary: Summary | null
  read: ReadState
  /** Whether to read the header inside each game file. Off by default; takes longer. */
  inside: boolean
  setInside: (on: boolean) => void
  /** Starts reading the details, if not already read or reading. */
  ensureRead: () => void
  /** Reads again after a failed or stopped read. */
  retryRead: () => void
  cancelRead: () => void
  /** Ids matching the current choices, once read. Null while reading or when no advanced choice is on. */
  result: MatchResult | null
  matchError: string | null
  /** Set when a read is needed for a list that changed. Used to say why the list is being read again. */
  reReading: boolean
}

function isActive(spec: FilterSpec): boolean {
  return Object.values(spec).some((v) => v !== undefined && (!Array.isArray(v) || v.length > 0) && v !== '')
}

interface ToolReply {
  ok: boolean
  value?: unknown
  reason?: string
}

function unwrapReply(reply: ToolReply | undefined | null): Record<string, unknown> | null {
  if (!reply || !reply.ok || typeof reply.value !== 'object' || reply.value === null) return null
  return reply.value as Record<string, unknown>
}

export function useGameFilters(driveId: string, library: Loaded<Library> | null): GameFilters {
  const [spec, setSpecState] = useState<FilterSpec>({})
  const [summary, setSummary] = useState<Summary | null>(null)
  const [read, setRead] = useState<ReadState>({ status: 'idle' })
  const [result, setResult] = useState<MatchResult | null>(null)
  const [matchError, setMatchError] = useState<string | null>(null)
  const [wanted, setWanted] = useState(false)
  const [reReading, setReReading] = useState(false)
  const [retry, setRetry] = useState(0)
  const [inside, setInsideState] = useState(false)
  // The switch the summary was read with.
  const readInside = useRef(false)
  // Each read and match has a number. Only the newest may change the screen.
  const seq = useRef(0)
  const busy = useRef(false)
  const mounted = useRef(true)
  const libraryValue = library?.status === 'ready' ? library.value : null
  // The list the summary was read for, and the list there is now. A list that changed while reading is read again.
  const readFor = useRef<Library | null>(null)
  const libraryNow = useRef<Library | null>(libraryValue)
  libraryNow.current = libraryValue
  const insideWanted = useRef(false)
  insideWanted.current = inside

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const doRead = useCallback(
    (forLibrary: Library, insideNow: boolean) => {
      if (busy.current) return
      busy.current = true
      const mine = ++seq.current
      setRead({ status: 'reading', done: 0, total: 0 })
      setResult(null)
      const stop = window.studio.onToolProgress((id, value, forDrive) => {
        if (id === TOOL && forDrive === driveId && mine === seq.current) setRead({ status: 'reading', done: value.done, total: value.total })
      })
      window.studio
        .runTool(driveId, TOOL, 'read', { inside: insideNow })
        .then((reply) => {
          if (!mounted.current || mine !== seq.current) return
          const value = unwrapReply(reply as ToolReply)
          if (!value) {
            setRead({ status: 'failed' })
            return
          }
          if (value.status === 'cancelled') {
            setRead({ status: 'cancelled' })
            return
          }
          readFor.current = forLibrary
          readInside.current = insideNow
          setSummary(value as unknown as Summary)
          setRead({ status: 'ready' })
          setReReading(libraryNow.current !== forLibrary || insideWanted.current !== insideNow)
        })
        .catch(() => {
          if (mounted.current && mine === seq.current) setRead({ status: 'failed' })
        })
        .finally(() => {
          stop()
          busy.current = false
        })
    },
    [driveId]
  )

  // Read once the details are wanted (the panel is open or a choice is on), and again when the list changed.
  useEffect(() => {
    if (!libraryValue) return
    if (!wanted && !isActive(spec)) return
    if (busy.current) return
    if (summary && readFor.current === libraryValue && readInside.current === inside && !reReading) return
    doRead(libraryValue, inside)
    // Keyed on the list and the choices, not on the read state, so a failed read does not start again by itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [libraryValue, wanted, spec, reReading, retry, inside])

  // Match once the read is ready and some choice is on. A stale reading starts a new read.
  useEffect(() => {
    if (read.status !== 'ready' || !summary) return
    if (!isActive(spec)) {
      setResult(null)
      setMatchError(null)
      return
    }
    // A read is running: the tool would cancel it. The read's end changes read.status and this runs again.
    if (busy.current) return
    const mine = ++seq.current
    const asked = spec
    window.studio
      .runTool(driveId, TOOL, 'match', { spec: asked })
      .then((reply) => {
        if (!mounted.current || mine !== seq.current) return
        const value = unwrapReply(reply as ToolReply)
        if (!value) {
          setMatchError("The filters couldn't be applied. Try again.")
          return
        }
        if (value.status === 'ready') {
          setMatchError(null)
          setResult({
            ids: new Set(value.ids as string[]),
            hint: (value.hint as MatchResult['hint']) ?? null,
            forSpec: asked
          })
        } else if (value.status === 'refused') {
          setMatchError(String(value.reason ?? 'That choice does not work.'))
        } else {
          // The card or a gamelist.xml changed, or the reading was dropped. Read it again.
          setSummary(null)
          setRead({ status: 'idle' })
          setReReading(true)
        }
      })
      .catch(() => {
        if (mounted.current && mine === seq.current) setMatchError("The filters couldn't be applied. Try again.")
      })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spec, read.status, summary, driveId])

  const setSpec = useCallback((next: FilterSpec) => setSpecState(next), [])
  const setInside = useCallback((on: boolean) => setInsideState(on), [])
  const clearAdvanced = useCallback(() => setSpecState({}), [])
  const ensureRead = useCallback(() => setWanted(true), [])
  const retryRead = useCallback(() => setRetry((n) => n + 1), [])
  const cancelRead = useCallback(() => {
    void window.studio.cancelTool(driveId, TOOL)
  }, [driveId])

  return {
    spec,
    inside,
    setInside,
    active: isActive(spec),
    setSpec,
    clearAdvanced,
    summary,
    read,
    ensureRead,
    retryRead,
    cancelRead,
    result: isActive(spec) && result && result.forSpec === spec ? result : null,
    matchError,
    reReading
  }
}
