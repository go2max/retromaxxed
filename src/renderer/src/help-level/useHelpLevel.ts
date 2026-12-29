import { useCallback, useSyncExternalStore } from 'react'
import type { HelpLevel } from '../../../core/help-level'

/**
 * The answer to "How much should the app do for you?", shared by every screen. `loaded` is false until the main process
 * has answered. `level` is null when the person has not answered yet (or the saved answer can't be read).
 */
export interface HelpLevelState {
  loaded: boolean
  level: HelpLevel | null
  /** Saves the answer. Resolves false, and keeps the old answer, if saving failed. */
  choose: (next: HelpLevel) => Promise<boolean>
  /** Set when the last save failed. Null otherwise. */
  problem: string | null
}

interface Store {
  loaded: boolean
  level: HelpLevel | null
  problem: string | null
}

let store: Store = { loaded: false, level: null, problem: null }
const listeners = new Set<() => void>()
let started = false

function setStore(next: Partial<Store>): void {
  store = { ...store, ...next }
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  if (!started) {
    started = true
    window.studio.helpLevel
      .get()
      .then((level) => setStore({ loaded: true, level }))
      .catch(() => setStore({ loaded: true, level: null }))
  }
  return () => {
    listeners.delete(listener)
  }
}

function snapshot(): Store {
  return store
}

/** Reads and changes the answer. Every screen that uses it updates at once. */
export function useHelpLevel(): HelpLevelState {
  const current = useSyncExternalStore(subscribe, snapshot, snapshot)
  const choose = useCallback(async (next: HelpLevel): Promise<boolean> => {
    setStore({ problem: null })
    try {
      // Saved first: the main process refuses card work until then, so no page may open before it.
      await window.studio.helpLevel.set(next)
      setStore({ level: next })
      return true
    } catch {
      setStore({ problem: "Couldn't save your choice. It stays as it was." })
      return false
    }
  }, [])
  return { loaded: current.loaded, level: current.level, choose, problem: current.problem }
}
