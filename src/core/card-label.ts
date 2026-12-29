/*
 * The name a card is shown under: the friendly name the person chose, else a plain suggestion made from what the card
 * holds ("Games card, 125 GB"). When two cards would show the same words, they are told apart by size, then by the day
 * they were remembered, then by a number. Pure text: no paths, no disk names.
 *
 * The disk name (/dev/disk4, a reader's name) is never used here: with one reader every card has the same one.
 */
import type { CardLayout } from './types'

export interface NamedCard {
  id: string
  /** The name the person chose, or null when there is none. */
  name: string | null
  /** What the card holds, from the scan. Null when not read yet. */
  layout: CardLayout | null
  sizeBytes: number | null
  /** Day the card was first remembered (YYYY-MM-DD), or null when it isn't remembered. */
  since: string | null
}

const LAYOUT_WORDS: Record<CardLayout, string> = {
  'system-and-games': 'System and games card',
  'system-only': 'System card',
  'games-only': 'Games card',
  unknown: 'Card'
}

/** A card size in plain words, decimal as card makers print it: "125 GB", "512 MB". Null when unknown. */
export function sizeWords(bytes: number | null): string | null {
  if (bytes === null || !Number.isFinite(bytes) || bytes <= 0) return null
  if (bytes >= 1e9) return `${Math.round(bytes / 1e9)} GB`
  return `${Math.max(1, Math.round(bytes / 1e6))} MB`
}

/** "Games card, 125 GB". Without a size, just the kind. */
export function suggestName(layout: CardLayout | null, sizeBytes: number | null): string {
  const words = LAYOUT_WORDS[layout ?? 'unknown']
  const size = sizeWords(sizeBytes)
  return size ? `${words}, ${size}` : words
}

/** The text a card is listed under, before any telling-apart. */
export function baseLabel(card: Pick<NamedCard, 'name' | 'layout' | 'sizeBytes'>): string {
  return card.name ?? suggestName(card.layout, card.sizeBytes)
}

/**
 * One label per card id. Cards whose labels would be identical get, in turn: their size (when the sizes differ), the day
 * they were remembered (when those differ), then a number. Every id gets exactly one label.
 */
export function labelsFor(cards: NamedCard[]): Map<string, string> {
  const out = new Map<string, string>()
  const labels = new Map(cards.map((c) => [c.id, baseLabel(c)]))
  const clashing = (): Map<string, string[]> => {
    const groups = new Map<string, string[]>()
    for (const [id, label] of labels) groups.set(label, [...(groups.get(label) ?? []), id])
    return new Map([...groups].filter(([, ids]) => ids.length > 1))
  }
  const byId = new Map(cards.map((c) => [c.id, c]))

  // Step 1: size, when it tells the group apart and the label does not already say it.
  for (const [, ids] of clashing()) {
    const sizes = new Set(ids.map((id) => byId.get(id)!.sizeBytes))
    if (sizes.size < 2) continue
    for (const id of ids) {
      const size = sizeWords(byId.get(id)!.sizeBytes)
      if (size && !(labels.get(id) ?? '').includes(size)) labels.set(id, `${labels.get(id)} · ${size}`)
    }
  }
  // Step 2: the day remembered.
  for (const [, ids] of clashing()) {
    const days = new Set(ids.map((id) => byId.get(id)!.since))
    if (days.size < 2) continue
    for (const id of ids) {
      const since = byId.get(id)!.since
      if (since) labels.set(id, `${labels.get(id)} · added ${since}`)
    }
  }
  // Step 3: a number, in list order, for whatever is still the same.
  const seen = new Map<string, number>()
  const stillSame = clashing()
  for (const c of cards) {
    const label = labels.get(c.id)!
    if (!stillSame.has(label)) {
      out.set(c.id, label)
      continue
    }
    const n = (seen.get(label) ?? 0) + 1
    seen.set(label, n)
    out.set(c.id, `${label} (${n})`)
  }
  return out
}
