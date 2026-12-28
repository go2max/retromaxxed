/**
 * What kind of card each one is, and how two cards go together. Electron-free, so the tests can load it.
 *
 * A card's kind comes from scan.ts (its layout). A person can correct it; the correction is remembered per card,
 * keyed by the card's fingerprint (the same one the Saves vault uses: size and partition sizes, never a name or path).
 * A damaged corrections file means no corrections, never a crash.
 */
import type { CardLayout, Partition } from './types'

export const KIND_CHOICES: readonly CardLayout[] = ['system-and-games', 'system-only', 'games-only', 'unknown']

/** The name the dArkOSRE guide suggests for a second card. The app shows this name; it uses EASYROMS inside. */
export const SECOND_CARD_NAME = 'ROMS2'

export const KIND_WORDS: Record<CardLayout, string> = {
  'system-and-games': 'System and games',
  'system-only': 'System only',
  'games-only': 'Games only',
  unknown: 'Unknown'
}

/** The name a person sees for a partition: the card's own name when the app used another inside, else the label. Text only. */
export function shownPartitionName(p: Pick<Partition, 'label' | 'realLabel'>): string {
  return p.realLabel ?? p.label ?? 'No name'
}

export function isKindChoice(value: unknown): value is CardLayout {
  return typeof value === 'string' && (KIND_CHOICES as readonly string[]).includes(value)
}

/** Fingerprint -> the kind the person chose for that card. */
export type KindCorrections = Record<string, CardLayout>

const CORRECTIONS_FORMAT = 1
const FINGERPRINT = /^[0-9a-f]{12}$/

/** Reads the corrections file's text. Anything damaged, unknown or from another format gives no corrections. */
export function parseCorrections(text: string | null): KindCorrections {
  if (text === null) return {}
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return {}
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {}
  const record = raw as { format?: unknown; cards?: unknown }
  if (record.format !== CORRECTIONS_FORMAT || typeof record.cards !== 'object' || record.cards === null) return {}
  const out: KindCorrections = {}
  for (const [fingerprint, kind] of Object.entries(record.cards as Record<string, unknown>)) {
    if (FINGERPRINT.test(fingerprint) && isKindChoice(kind)) out[fingerprint] = kind
  }
  return out
}

export function serialiseCorrections(corrections: KindCorrections): string {
  return JSON.stringify({ format: CORRECTIONS_FORMAT, cards: corrections }, null, 2)
}

/** The kind a card has now: the person's choice when there is one, else what the scan found. */
export function effectiveKind(detected: CardLayout, fingerprint: string | null, corrections: KindCorrections): CardLayout {
  return fingerprint !== null && corrections[fingerprint] !== undefined ? corrections[fingerprint]! : detected
}

export interface KindedCard {
  id: string
  name: string
  kind: CardLayout
}

/**
 * How each card goes with the others. Two cards: one with a system and one with only games are paired.
 * Two cards of the same kind (such as an old and a new system card) don't go together, so nothing is said.
 * Three or more cards: nothing is guessed, and every card that could hold a system or games is marked "choose".
 */
export type Pairing =
  | { status: 'goes-with'; partnerId: string; partnerName: string }
  | { status: 'choose' }
  | { status: 'none' }

export function pairCards(cards: KindedCard[]): Map<string, Pairing> {
  const out = new Map<string, Pairing>()
  const isSystem = (c: KindedCard) => c.kind === 'system-and-games' || c.kind === 'system-only'
  const isGames = (c: KindedCard) => c.kind === 'games-only'
  const candidates = cards.filter((c) => isSystem(c) || isGames(c))
  for (const card of cards) out.set(card.id, { status: 'none' })

  if (cards.length >= 3) {
    for (const card of candidates) out.set(card.id, { status: 'choose' })
    return out
  }
  if (candidates.length === 2) {
    const [a, b] = candidates as [KindedCard, KindedCard]
    const paired = (isSystem(a) && isGames(b)) || (isGames(a) && isSystem(b))
    if (paired) {
      out.set(a.id, { status: 'goes-with', partnerId: b.id, partnerName: b.name })
      out.set(b.id, { status: 'goes-with', partnerId: a.id, partnerName: a.name })
    }
  }
  return out
}

/** The one-line text for a pairing, or null when there is nothing to say. */
export function pairingLine(pairing: Pairing | undefined): string | null {
  if (!pairing) return null
  if (pairing.status === 'goes-with') return `Goes with ${pairing.partnerName}`
  return null
}
