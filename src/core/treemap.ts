/**
 * Pure layout for a treemap: rectangles whose areas are proportional to their values (squarified, Bruls et al.).
 * No drawing and no DOM, so it can be tested on its own.
 */

export interface TreeItem {
  id: string
  value: number
}

export interface Placed {
  id: string
  x: number
  y: number
  w: number
  h: number
}

/**
 * Lays items out inside a width × height box. Items with no value (or a negative or non-finite one) get no box.
 * The boxes fill the whole area, do not overlap, and sit inside it. Larger items come first.
 */
export function squarify(items: TreeItem[], width: number, height: number): Placed[] {
  if (!(width > 0) || !(height > 0)) return []
  const sorted = items
    .filter((item) => Number.isFinite(item.value) && item.value > 0)
    .sort((a, b) => b.value - a.value || a.id.localeCompare(b.id))
  const total = sorted.reduce((sum, item) => sum + item.value, 0)
  if (total <= 0) return []

  const scale = (width * height) / total
  const areas = sorted.map((item) => item.value * scale)
  const out: Placed[] = []
  let rect = { x: 0, y: 0, w: width, h: height }
  let i = 0

  while (i < areas.length) {
    const side = Math.min(rect.w, rect.h)
    let end = i + 1
    while (end < areas.length && worst(areas.slice(i, end + 1), side) <= worst(areas.slice(i, end), side)) end++
    const row = areas.slice(i, end)
    const rowArea = row.reduce((sum, a) => sum + a, 0)

    if (rect.w >= rect.h) {
      // A column down the left edge.
      const colW = rowArea / rect.h
      let y = rect.y
      row.forEach((area, k) => {
        const h = area / colW
        out.push({ id: sorted[i + k]!.id, x: rect.x, y, w: colW, h })
        y += h
      })
      rect = { x: rect.x + colW, y: rect.y, w: rect.w - colW, h: rect.h }
    } else {
      // A row across the top edge.
      const rowH = rowArea / rect.w
      let x = rect.x
      row.forEach((area, k) => {
        const w = area / rowH
        out.push({ id: sorted[i + k]!.id, x, y: rect.y, w, h: rowH })
        x += w
      })
      rect = { x: rect.x, y: rect.y + rowH, w: rect.w, h: rect.h - rowH }
    }
    i = end
  }
  return out
}

/** The worst aspect ratio in a row laid along a side of this length. Lower is squarer. */
function worst(row: number[], side: number): number {
  const sum = row.reduce((s, a) => s + a, 0)
  const max = Math.max(...row)
  const min = Math.min(...row)
  if (!(sum > 0) || !(min > 0) || !(side > 0)) return Infinity
  return Math.max((side * side * max) / (sum * sum), (sum * sum) / (side * side * min))
}

/**
 * Splits items into those worth a box of their own and the small ones. An item is small when it is under
 * `minShare` of the total (0.01 means under 1%). Input order is kept in both lists.
 */
export function groupSmall<T extends TreeItem>(items: T[], minShare: number): { kept: T[]; rest: T[] } {
  const total = items.reduce((sum, item) => sum + (item.value > 0 ? item.value : 0), 0)
  const kept: T[] = []
  const rest: T[] = []
  for (const item of items) {
    const share = total > 0 && item.value > 0 ? item.value / total : 0
    if (share >= minShare) kept.push(item)
    else rest.push(item)
  }
  return { kept, rest }
}
