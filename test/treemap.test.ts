import { describe, expect, it } from 'vitest'
import { groupSmall, squarify } from '../src/core/treemap'

const W = 640
const H = 320

function overlaps(a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }) {
  const e = 1e-6
  return a.x < b.x + b.w - e && b.x < a.x + a.w - e && a.y < b.y + b.h - e && b.y < a.y + a.h - e
}

describe('squarify', () => {
  const items = [
    { id: 'gba', value: 50 },
    { id: 'psx', value: 30 },
    { id: 'snes', value: 15 },
    { id: 'videos', value: 4 },
    { id: 'empty', value: 0 },
    { id: 'bad', value: Number.NaN }
  ]
  const placed = squarify(items, W, H)

  it('gives a box to every item with a value, and none to the others', () => {
    expect(placed.map((p) => p.id).sort()).toEqual(['gba', 'psx', 'snes', 'videos'])
  })

  it('makes areas proportional to values and fills the whole space', () => {
    const total = placed.reduce((s, p) => s + p.w * p.h, 0)
    expect(total).toBeCloseTo(W * H, 3)
    for (const p of placed) {
      const value = items.find((i) => i.id === p.id)!.value
      expect((p.w * p.h) / (W * H)).toBeCloseTo(value / 99, 6)
    }
  })

  it('keeps every box inside the space and never overlaps two boxes', () => {
    for (const p of placed) {
      expect(p.x).toBeGreaterThanOrEqual(-1e-9)
      expect(p.y).toBeGreaterThanOrEqual(-1e-9)
      expect(p.x + p.w).toBeLessThanOrEqual(W + 1e-6)
      expect(p.y + p.h).toBeLessThanOrEqual(H + 1e-6)
    }
    for (let i = 0; i < placed.length; i++) {
      for (let j = i + 1; j < placed.length; j++) expect(overlaps(placed[i]!, placed[j]!)).toBe(false)
    }
  })

  it('keeps boxes reasonably square', () => {
    for (const p of placed) {
      const ratio = Math.max(p.w / p.h, p.h / p.w)
      expect(ratio).toBeLessThan(6)
    }
  })

  it('is deterministic and handles empty or degenerate input', () => {
    expect(squarify(items, W, H)).toEqual(placed)
    expect(squarify([], W, H)).toEqual([])
    expect(squarify(items, 0, H)).toEqual([])
    expect(squarify([{ id: 'only', value: 1 }], 10, 10)).toEqual([{ id: 'only', x: 0, y: 0, w: 10, h: 10 }])
  })
})

describe('groupSmall', () => {
  it('moves items under the share into the rest, keeping order', () => {
    const items = [
      { id: 'a', value: 900 },
      { id: 'b', value: 60 },
      { id: 'c', value: 30 },
      { id: 'd', value: 10 }
    ]
    const { kept, rest } = groupSmall(items, 0.05)
    expect(kept.map((i) => i.id)).toEqual(['a', 'b'])
    expect(rest.map((i) => i.id)).toEqual(['c', 'd'])
  })

  it('keeps everything when nothing is small, and nothing when there is no total', () => {
    expect(groupSmall([{ id: 'a', value: 1 }, { id: 'b', value: 1 }], 0.01).rest).toEqual([])
    expect(groupSmall([{ id: 'a', value: 0 }], 0.01)).toEqual({ kept: [], rest: [{ id: 'a', value: 0 }] })
  })
})
