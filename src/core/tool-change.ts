/**
 * The one way a tool's change to a card runs. Every change goes through runCardChange, so none can skip the gate:
 * the gate is asked first (before the busy flag is taken, so a check that reads the card doesn't hold the flag),
 * then the busy flag, then the change. The window gets the gate's sentence, never a path.
 */
import { ToolBusyError } from './tool-types'
import type { WriteGate } from './write-gate'

export class CardBlockedError extends Error {
  constructor(readonly sentence: string) {
    super(sentence)
    this.name = 'CardBlockedError'
  }
}

export interface ChangeDeps {
  gate(): Promise<WriteGate>
  claimBusy(): boolean
  releaseBusy(): void
  assertNoFlash(): void
  /** Runs after the change, before the busy flag is released. Must not throw. */
  afterChange?(): Promise<unknown>
}

export async function runCardChange<T>(task: () => Promise<T>, deps: ChangeDeps): Promise<T> {
  const gate = await deps.gate()
  if (!gate.ok) throw new CardBlockedError(gate.sentence)
  if (!deps.claimBusy()) throw new ToolBusyError()
  try {
    deps.assertNoFlash()
    return await task()
  } finally {
    await deps.afterChange?.()
    deps.releaseBusy()
  }
}
