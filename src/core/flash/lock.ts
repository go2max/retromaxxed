/** One write at a time, and no other card action while it runs. Held by the app's main process. */

export class FlashBusyError extends Error {
  constructor() {
    super('A card is being written. Wait for it to finish before doing anything else with cards.')
    this.name = 'FlashBusyError'
  }
}

let held = false

/** Returns a release function, or null when a write is already running. */
export function tryAcquireFlashLock(): (() => void) | null {
  if (held) return null
  held = true
  let released = false
  return () => {
    if (!released) {
      released = true
      held = false
    }
  }
}

export function isFlashRunning(): boolean {
  return held
}

/** Call before any other card action (eject, backup, move, copy). Throws while a write is running. */
export function assertNoFlash(): void {
  if (held) throw new FlashBusyError()
}
