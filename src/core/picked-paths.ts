import { isDifferentCard } from './different-card'
import type { Drive } from './types'

/**
 * What the person picked for one tool on one card. Picking and copying are two calls, so it is kept between them: a
 * folder on another card stays protected while it is copied. Another card in the same reader starts empty.
 */
export class PickedPaths {
  private readonly kept = new Map<string, { card: Drive; paths: string[] }>()
  of(key: string, card: Drive): { add: (paths: readonly string[]) => void; all: () => string[] } {
    const before = this.kept.get(key)
    const entry = before && !isDifferentCard(before.card, card) ? before : { card, paths: [] as string[] }
    this.kept.set(key, entry)
    return {
      // The newest picks are enough: a tool works with what was picked last. Bounded, so a long session can't grow it.
      add: (paths) => { entry.paths = [...entry.paths, ...paths].slice(-50) },
      all: () => [...entry.paths]
    }
  }
}
/** The card ids that hold a picked file or folder, other than the card itself. A picked folder may lie on another card. */
export function cardsHolding(paths: readonly string[], drive: Drive, cards: readonly Drive[]): string[] {
  const ids = new Set<string>()
  for (const other of cards) {
    if (other.id === drive.id) continue
    if (paths.some((path) => liesOn(other, path))) ids.add(other.id)
  }
  return [...ids]
}

/** True when the path is the card's own mount folder (a fill can read the whole card) or inside one of its partitions. */
function liesOn(card: Drive, path: string): boolean {
  return card.partitions.some((p) => {
    const mount = p.mountPath?.replace(/[\\/]+$/, '')
    if (!mount) return false
    return path === mount || path.startsWith(mount + '/') || path.startsWith(mount + '\\')
  })
}
