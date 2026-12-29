import { describe, expect, it } from 'vitest'
import { pagesToKeep } from '../src/renderer/src/tools/card-hold'

const none = () => false
const all = () => true

describe('kept card pages', () => {
  it('a page with a tool open or a job running stays; the others are dropped as before', () => {
    const busy = (id: string) => id === 'a'
    expect(pagesToKeep({ prev: ['a', 'b'], shown: 'c', busy, running: none, max: 6 })).toEqual(['a', 'c'])
  })

  it('the shown page is last, and a page shown again moves to the end', () => {
    expect(pagesToKeep({ prev: ['a', 'b'], shown: 'a', busy: all, running: none, max: 6 })).toEqual(['b', 'a'])
  })

  it('at most six pages: the oldest without a running job goes first', () => {
    const prev = ['a', 'b', 'c', 'd', 'e', 'f', 'g']
    const busy = all
    const running = (id: string) => id === 'a'
    // Seven busy pages and one shown: the oldest not running (b) goes, then c, until six remain.
    const kept = pagesToKeep({ prev, shown: 'h', busy, running, max: 6 })
    expect(kept).toHaveLength(6)
    expect(kept).toContain('a')
    expect(kept.at(-1)).toBe('h')
    expect(kept).not.toContain('b')
  })

  it('a running page is never dropped to make room', () => {
    const prev = ['a', 'b', 'c']
    const kept = pagesToKeep({ prev, shown: 'd', busy: all, running: all, max: 2 })
    expect(kept).toEqual(['a', 'b', 'c', 'd'])
  })

  it('nothing shown: only the busy pages stay', () => {
    expect(pagesToKeep({ prev: ['a', 'b'], shown: null, busy: (id) => id === 'b', running: none, max: 6 })).toEqual(['b'])
  })
})
