/**
 * The app's one whole-app claim, held by any job that isn't yet split per card (see card-locks.ts). A job takes it
 * before its first await and releases it in a finally. Only one whole-app job runs at a time, and card jobs
 * wait for it, exactly as the old single busy flag did.
 */
import { CardLocks } from '../core/card-locks'

const locksChanged = new Set<() => void>()

/** Asks to be told whenever a card claim is taken or given back. The shared card lookup drops its list then. */
export function onCardLocksChanged(listener: () => void): void {
  locksChanged.add(listener)
}

/** The one lock for the whole app: card jobs (tools, saves, handheld) and whole-app jobs all claim here. */
export const appLocks = new CardLocks(() => {
  for (const listener of locksChanged) listener()
})
const locks = appLocks
let release: (() => void) | null = null

/** True while a whole-app job holds the claim. */
export function appBusy(): boolean {
  return locks.busy()
}

/** Takes the whole-app claim at once. False when another job holds it. */
export function claimApp(job = 'Another job'): boolean {
  const got = locks.claim({ job, wholeApp: true })
  if (!got.ok) return false
  release = got.release
  return true
}

/** Gives the whole-app claim back. Safe to call when nothing is held. */
export function releaseApp(): void {
  release?.()
  release = null
}
