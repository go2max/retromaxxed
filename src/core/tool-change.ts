/**
 * The one way a tool's change to a card runs. Every change goes through runCardChange, so none can skip the gate:
 * the gate is asked first (before any claim is taken, so a check that reads the card doesn't hold it),
 * then the claim (write on the card, and on each card a picked folder lies on, and on the vault), then the change.
 * The window gets the gate's sentence, or the sentence that names the job in the way, never a path.
 */
import { ToolBusyError } from './tool-types'
import type { CardLocks } from './card-locks'
import type { WriteGate } from './write-gate'

export class CardBlockedError extends Error {
  constructor(readonly sentence: string) {
    super(sentence)
    this.name = 'CardBlockedError'
  }
}

export interface ChangeDeps {
  gate(): Promise<WriteGate>
  /** Takes the claims at once. On a clash, returns the sentence that names the job in the way (for the window). */
  claim(): { ok: true; release: () => void } | { ok: false; sentence: string; cardId?: string }
  assertNoFlash(): void
  /** Runs after the change, before the claim is released. Must not throw. */
  afterChange?(): Promise<unknown>
}

export async function runCardChange<T>(task: () => Promise<T>, deps: ChangeDeps): Promise<T> {
  const gate = await deps.gate()
  if (!gate.ok) throw new CardBlockedError(gate.sentence)
  const taken = deps.claim()
  if (!taken.ok) throw new CardBusyError(taken.sentence, taken.cardId)
  try {
    deps.assertNoFlash()
    return await task()
  } finally {
    await deps.afterChange?.()
    taken.release()
  }
}

/** Another job holds the card, its vault or a folder on it. The sentence names that job. */
export class CardBusyError extends ToolBusyError {
  /** The card that is in the way, when the lock named one. The window offers to open it. */
  constructor(readonly sentence: string, readonly cardId?: string) {
    super()
    this.name = 'CardBusyError'
  }
}

/**
 * The claim a change takes (see ChangeDeps.claim): write on the card, read on each other card a picked folder lies on,
 * and the card's mount paths as shared things (two drives can show one volume folder). The backup folder is not
 * claimed: each card's ledger and history are written to a folder of their own, and those writes are queued.
 * A clash names the job in the way.
 */
export function claimForChange(
  locks: CardLocks,
  job: string,
  cardId: string,
  others: readonly string[],
  mounts: readonly string[]
): { ok: true; release: () => void } | { ok: false; sentence: string; cardId?: string } {
  const got = locks.claim({
    job,
    cards: [{ cardId, mode: 'write' }, ...others.map((other) => ({ cardId: other, mode: 'read' as const }))],
    shared: mounts.map((mount) => `mount:${mount}`)
  })
  if (got.ok) return { ok: true, release: got.release }
  const first = got.blockedBy[0]
  if (!first) return { ok: false, sentence: 'Another job is running. Wait for it to finish, then try again.' }
  const onThis = first.cards.some((use) => use.cardId === cardId)
  const where = onThis ? 'is using this card' : 'is using a card that is needed here'
  // The card in the way: this card when the other job uses it, otherwise the first card that job uses.
  const blocking = onThis ? cardId : first.cards[0]?.cardId
  return { ok: false, sentence: `${first.job} ${where}. Wait for it to finish, then try again.`, cardId: blocking }
}
