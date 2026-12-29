/** The one card that can take the image, when there is exactly one. Null otherwise: the person chooses. */
export function onlyUsableCardId(cards: { id: string; isOld: boolean; verdict: { ok: boolean } | null }[]): string | null {
  const usable = cards.filter((c) => c.verdict?.ok === true && !c.isOld)
  return usable.length === 1 ? usable[0]!.id : null
}
