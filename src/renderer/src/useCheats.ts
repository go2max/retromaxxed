import { useCallback, useEffect, useRef, useState } from 'react'
import type { CheatCode, CheatSaveOutcome, GameCheats } from '../../core/types'
import type { CheatListResult } from '../../preload'
import { sameCodes } from './cheatDraft'

/** The game whose cheats are open. */
export interface CheatsTarget {
  gameId: string
  title: string
  consoleFolder: string
  consoleName: string
}

export type CheatsLoad = { status: 'loading' } | { status: 'missing' } | { status: 'error' } | { status: 'ready'; cheats: GameCheats }

export type ListLoad = { status: 'loading' } | { status: 'error' } | { status: 'ready'; result: CheatListResult }

/** What the last action said. Cleared when the codes change. */
export type CheatsNotice =
  | { kind: 'saved'; file: string }
  | { kind: 'cleared'; file: string }
  | { kind: 'changed' }
  | { kind: 'locked' }
  | { kind: 'reloaded' }
  | { kind: 'failed'; reason: 'card-full' | 'card-removed' | 'invalid' | 'card-file-list' | 'other' }

export interface CheatsView {
  /** Console folders that have cheat lists. Null until they are known. */
  folders: Set<string> | null
  supports: (consoleFolder: string) => boolean
  target: CheatsTarget | null
  load: CheatsLoad | null
  /** Codes as saved on the card, last read or last saved. */
  saved: CheatCode[]
  /** The codes being edited. Nothing is written until save. */
  draft: CheatCode[]
  dirty: boolean
  locked: boolean
  saving: boolean
  /** True once this app has saved a cheat file on this card, which hides the backup note. */
  savedOnce: boolean
  notice: CheatsNotice | null
  lists: Record<number, ListLoad | undefined>
  open: (target: CheatsTarget) => void
  /** Forgets the open game. Unsaved codes are dropped, so the caller asks first. */
  close: () => void
  /** Reads the card's file again. Keeps the unsaved codes, so they can be checked and saved again. */
  reload: () => void
  add: (code: CheatCode) => void
  replace: (index: number, code: CheatCode) => void
  remove: (index: number) => void
  setEnabled: (index: number, enabled: boolean) => void
  save: () => void
  loadList: (index: number) => void
}

/**
 * Cheats state for one card. It lives in Report, not in the Games tab, so unsaved codes survive switching tabs.
 * Report is keyed by card, so each card starts fresh. Results that arrive after the game was closed are dropped.
 */
export function useCheats(driveId: string): CheatsView {
  const [folderList, setFolderList] = useState<string[] | null>(null)
  const [target, setTarget] = useState<CheatsTarget | null>(null)
  const [load, setLoad] = useState<CheatsLoad | null>(null)
  const [saved, setSaved] = useState<CheatCode[]>([])
  const [draft, setDraft] = useState<CheatCode[]>([])
  const [version, setVersion] = useState<string | null>(null)
  const [locked, setLocked] = useState(false)
  const [notice, setNotice] = useState<CheatsNotice | null>(null)
  const [saving, setSaving] = useState(false)
  const [savedOnce, setSavedOnce] = useState(false)
  const [lists, setLists] = useState<Record<number, ListLoad | undefined>>({})
  const mounted = useRef(false)
  /** Counts each open, so results for an earlier game or a closed game are ignored. */
  const session = useRef(0)
  const draftRef = useRef<CheatCode[]>([])
  const savedRef = useRef<CheatCode[]>([])
  draftRef.current = draft
  savedRef.current = saved

  useEffect(() => {
    mounted.current = true
    void window.studio.cheatFolders().then(
      (found) => {
        if (mounted.current) setFolderList(found)
      },
      () => {
        if (mounted.current) setFolderList([])
      }
    )
    return () => {
      mounted.current = false
      session.current++
    }
  }, [])

  const live = (ticket: number) => mounted.current && session.current === ticket

  const folders = folderList === null ? null : new Set(folderList)
  const supports = useCallback((consoleFolder: string) => folders?.has(consoleFolder.toLowerCase()) === true, [folders])

  /** Reads the card's file for the open game. `keepDraft` leaves unsaved codes alone. */
  const readFile = useCallback(
    (gameId: string, ticket: number, keepDraft: boolean) => {
      window.studio.readCheats(driveId, gameId).then(
        (cheats) => {
          if (!live(ticket)) return
          if (!cheats) {
            setLoad({ status: 'missing' })
            return
          }
          const unsavedWork = !sameCodes(draftRef.current, savedRef.current)
          setSaved(cheats.codes)
          if (!(keepDraft && unsavedWork)) setDraft(cheats.codes)
          setVersion(cheats.version)
          setLocked(cheats.locked)
          setLoad({ status: 'ready', cheats })
        },
        () => {
          if (live(ticket)) setLoad({ status: 'error' })
        }
      )
    },
    [driveId]
  )

  const open = useCallback(
    (next: CheatsTarget) => {
      const ticket = ++session.current
      setTarget(next)
      setLoad({ status: 'loading' })
      setSaved([])
      setDraft([])
      setVersion(null)
      setLocked(false)
      setNotice(null)
      setLists({})
      readFile(next.gameId, ticket, false)
    },
    [readFile]
  )

  const close = useCallback(() => {
    session.current++
    setTarget(null)
    setLoad(null)
    setSaved([])
    setDraft([])
    setVersion(null)
    setLocked(false)
    setNotice(null)
    setSaving(false)
    setLists({})
  }, [])

  const reload = useCallback(() => {
    if (!target) return
    const ticket = session.current
    readFile(target.gameId, ticket, true)
    setNotice({ kind: 'reloaded' })
  }, [target, readFile])

  const edit = useCallback((next: CheatCode[]) => {
    setDraft(next)
    setNotice(null)
  }, [])

  const add = useCallback(
    (code: CheatCode) => {
      edit([...draftRef.current, code])
    },
    [edit]
  )

  const replace = useCallback(
    (index: number, code: CheatCode) => {
      edit(draftRef.current.map((c, i) => (i === index ? code : c)))
    },
    [edit]
  )

  const remove = useCallback(
    (index: number) => {
      edit(draftRef.current.filter((_, i) => i !== index))
    },
    [edit]
  )

  const setEnabled = useCallback(
    (index: number, enabled: boolean) => {
      edit(draftRef.current.map((c, i) => (i === index ? { ...c, enabled } : c)))
    },
    [edit]
  )

  const save = useCallback(() => {
    if (!target || saving || locked) return
    const ticket = session.current
    const gameId = target.gameId
    const codes = draftRef.current
    setSaving(true)
    setNotice(null)
    const finish = (outcome: CheatSaveOutcome) => {
      if (!live(ticket)) return
      setSaving(false)
      if (outcome.status === 'saved') {
        const { cheats } = outcome
        setSaved(cheats.codes)
        setDraft(cheats.codes)
        setVersion(cheats.version)
        setLocked(false)
        setSavedOnce(true)
        setLoad({ status: 'ready', cheats })
        setNotice(cheats.codes.length === 0 ? { kind: 'cleared', file: cheats.file } : { kind: 'saved', file: cheats.file })
      } else if (outcome.status === 'changed') {
        setNotice({ kind: 'changed' })
      } else if (outcome.status === 'locked') {
        setLocked(true)
        setNotice({ kind: 'locked' })
      } else {
        setNotice({ kind: 'failed', reason: outcome.reason })
      }
    }
    window.studio.saveCheats(driveId, gameId, codes, version).then(finish, () => finish({ status: 'failed', reason: 'other' }))
  }, [target, saving, locked, driveId, version])

  const loadList = useCallback(
    (index: number) => {
      if (!target) return
      const ticket = session.current
      const gameId = target.gameId
      setLists((current) => ({ ...current, [index]: { status: 'loading' } }))
      window.studio.cheatList(driveId, gameId, index).then(
        (result) => {
          if (live(ticket)) setLists((current) => ({ ...current, [index]: result ? { status: 'ready', result } : { status: 'error' } }))
        },
        () => {
          if (live(ticket)) setLists((current) => ({ ...current, [index]: { status: 'error' } }))
        }
      )
    },
    [target, driveId]
  )

  const dirty = !sameCodes(draft, saved)

  return {
    folders,
    supports,
    target,
    load,
    saved,
    draft,
    dirty,
    locked,
    saving,
    savedOnce,
    notice,
    lists,
    open,
    close,
    reload,
    add,
    replace,
    remove,
    setEnabled,
    save,
    loadList
  }
}
