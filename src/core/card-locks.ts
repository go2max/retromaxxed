/**
 * Who may work on which card right now. A job claims everything it uses at once, or nothing:
 *   - each card it uses, by drive id, as 'read' or 'write'
 *   - named shared things of the app that it changes (for example the backup place, or one card's vault)
 *   - or 'whole app', which conflicts with every other claim (the same as the old single busy flag)
 *
 * Rules: several readers of one card are fine; a writer is alone on its card; shared things are alone.
 * Two claims on different cards never conflict. Nothing waits: a claim that clashes is refused at once
 * and names the jobs in its way, so no two jobs can wait for each other (no deadlock).
 *
 * This file has no Electron, file or timer code. Card ids come from the drive id only; the caller decides
 * which card a job uses (see the notes in docs/maintainers/work-log/370-several-readers.md).
 */

export type CardMode = 'read' | 'write'

export interface CardUse {
  cardId: string
  mode: CardMode
}

export interface ClaimRequest {
  /** The job in plain words, shown to the person: "Fill the travel card". */
  job: string
  /** Cards the job uses. The same card twice is merged; 'write' wins over 'read'. */
  cards?: CardUse[]
  /** Named shared things of the app the job changes, e.g. 'backup-place' or 'vault:<cardId>'. */
  shared?: string[]
  /** Claims everything. Used where the job's reach isn't known yet. */
  wholeApp?: boolean
}

export interface Claim {
  readonly id: number
  readonly job: string
  readonly cards: readonly CardUse[]
  readonly shared: readonly string[]
  readonly wholeApp: boolean
}

export type ClaimResult =
  | { ok: true; claim: Claim; release: () => void }
  | { ok: false; blockedBy: readonly Claim[] }

export class CardLocks {
  private nextId = 1
  private readonly held = new Map<number, Claim>()

  /** onChange runs whenever a claim is taken or given back: anything that caches what the cards look like can drop it. */
  constructor(private readonly onChange: () => void = () => undefined) {}

  /** Takes every part of the request at once, or none. Returns at once; never waits. */
  claim(request: ClaimRequest): ClaimResult {
    const wanted = normalise(request)
    const blockedBy = [...this.held.values()].filter((other) => clashes(wanted, other))
    if (blockedBy.length > 0) return { ok: false, blockedBy }
    const claim: Claim = { id: this.nextId++, ...wanted }
    this.held.set(claim.id, claim)
    this.onChange()
    let released = false
    return {
      ok: true,
      claim,
      release: () => {
        if (released) return
        released = true
        this.held.delete(claim.id)
        this.onChange()
      }
    }
  }

  /** The claims that would refuse this request right now. Nothing is taken. */
  blockersFor(request: ClaimRequest): Claim[] {
    const wanted = normalise(request)
    return [...this.held.values()].filter((other) => clashes(wanted, other))
  }

  /** Every claim held now, oldest first. Quitting names these. */
  all(): Claim[] {
    return [...this.held.values()].sort((a, b) => a.id - b.id)
  }

  /** The claims that use this card (read or write), oldest first. The window shows "<job> is running on this card". */
  onCard(cardId: string): Claim[] {
    return this.all().filter((claim) => claim.wholeApp || claim.cards.some((use) => use.cardId === cardId))
  }

  /** True when any claim is held. */
  busy(): boolean {
    return this.held.size > 0
  }
}

function normalise(request: ClaimRequest): Omit<Claim, 'id'> {
  const job = request.job.trim()
  if (job === '') throw new Error('A claim needs the job name in plain words')
  const wholeApp = request.wholeApp === true
  const byCard = new Map<string, CardMode>()
  for (const use of request.cards ?? []) {
    if (use.cardId === '') throw new Error('A card claim needs a card id')
    if (use.mode !== 'read' && use.mode !== 'write') throw new Error('A card claim is read or write')
    const before = byCard.get(use.cardId)
    byCard.set(use.cardId, before === 'write' || use.mode === 'write' ? 'write' : 'read')
  }
  const shared = [...new Set(request.shared ?? [])]
  for (const name of shared) if (name.trim() === '') throw new Error('A shared claim needs a name')
  if (!wholeApp && byCard.size === 0 && shared.length === 0) throw new Error('A claim must name a card, a shared thing or the whole app')
  const cards = [...byCard].map(([cardId, mode]) => ({ cardId, mode })).sort((a, b) => (a.cardId < b.cardId ? -1 : a.cardId > b.cardId ? 1 : 0))
  return { job, cards, shared: shared.sort(), wholeApp }
}

/** Two claims clash when they can't both be held. */
function clashes(a: Omit<Claim, 'id'>, b: Claim): boolean {
  if (a.wholeApp || b.wholeApp) return true
  if (a.shared.some((name) => b.shared.includes(name))) return true
  return a.cards.some((use) =>
    b.cards.some((other) => other.cardId === use.cardId && (use.mode === 'write' || other.mode === 'write'))
  )
}
