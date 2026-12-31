import { useEffect, useState } from 'react'
import type { UpdateView } from '../../main/app-update'

/**
 * One listener to the main process for this window, shared by every component that shows the update state. It is
 * added when the first component mounts and removed when the last one unmounts. No polling.
 */
let latest: UpdateView | null = null
let readFailed = false
const subscribers = new Set<() => void>()
let removeListener: (() => void) | null = null

function announce(): void {
  for (const tell of subscribers) tell()
}

function start(): void {
  if (removeListener) return
  removeListener = window.studio.update.onChanged((next) => {
    latest = next
    readFailed = false
    announce()
  })
  window.studio.update
    .get()
    .then((next) => {
      latest = next
      readFailed = false
      announce()
    })
    .catch(() => {
      readFailed = true
      announce()
    })
}

function stopIfUnused(): void {
  if (subscribers.size > 0 || !removeListener) return
  removeListener()
  removeListener = null
}

/** The latest state from the main process, and whether reading it failed. Null until the first answer arrives. */
export function useUpdateView(): { view: UpdateView | null; readFailed: boolean } {
  const [, setTick] = useState(0)
  useEffect(() => {
    const tell = () => setTick((n) => n + 1)
    subscribers.add(tell)
    start()
    return () => {
      subscribers.delete(tell)
      stopIfUnused()
    }
  }, [])
  return { view: latest, readFailed }
}
