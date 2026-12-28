import type { LedgerItem } from '../core/ledger'

/*
 * How a card path is written in the repair ledger. The ledger hides anything that looks like a computer path, which
 * means any token with two slashes, so the slashes are spaced: "snes/images/x.png" becomes "snes / images / x.png".
 * Names stay readable and card-relative, and nothing is hidden.
 */

export function cardName(path: string): string {
  return path.split('/').join(' / ')
}

/** Ledger items with their card paths written with cardName: name, from and to. */
export function cardItems(items: LedgerItem[]): LedgerItem[] {
  return items.map((item) => ({
    ...item,
    name: cardName(item.name),
    ...(item.from !== undefined ? { from: cardName(item.from) } : {}),
    ...(item.to !== undefined ? { to: cardName(item.to) } : {})
  }))
}
