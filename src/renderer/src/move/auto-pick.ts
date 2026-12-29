interface Card {
  id: string
  isOld: boolean
  verdict: { ok: boolean } | null
  partitions: { files: number | null }[]
}

/**
 * The one card that can take the image, when there is exactly one and it is seen to be empty. Null otherwise: writing
 * erases the card, so a card that holds files, or that can't be read, is always chosen by the person.
 */
export function onlyUsableCardId(cards: Card[]): string | null {
  const usable = cards.filter((c) => c.verdict?.ok === true && !c.isOld)
  if (usable.length !== 1) return null
  const only = usable[0]!
  return only.partitions.every((p) => p.files === 0) ? only.id : null
}
