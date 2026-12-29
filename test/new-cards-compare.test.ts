import { describe, expect, it } from 'vitest'
import { compareView } from '../src/core/new-cards-compare'
import type { SpeedResult } from '../src/core/speed-results'

const r = (over: Partial<SpeedResult>): SpeedResult => ({
  id: 'a1',
  label: 'Card',
  cardBytes: 32 * 1024 * 1024 * 1024,
  date: '2026-12-29T10:00:00Z',
  bigWriteMBps: 9.6,
  bigReadMBps: 20,
  smallPerSecond: 150,
  ...over
})

describe('new cards compare', () => {
  it('no result on one side gives no comparison, never a guess', () => {
    expect(compareView(null, r({}))).toBeNull()
    expect(compareView(r({}), null)).toBeNull()
  })

  it('one sentence per card, with the numbers as text', () => {
    const v = compareView(r({ bigWriteMBps: 9.6 }), r({ bigWriteMBps: 48 }))!
    expect(v.cardSentences[0]).toMatch(/^The old card: writes big files at 9\.6 MB\/s/)
    expect(v.cardSentences[1]).toMatch(/^The new card: writes big files at 48\.0 MB\/s/)
  })

  it('the bars are relative to the larger value, and each has its number as text', () => {
    const v = compareView(r({ bigWriteMBps: 10, bigReadMBps: 20 }), r({ bigWriteMBps: 40, bigReadMBps: 20 }))!
    const write = v.bars[0]!
    expect(write.newWidth).toBe(100)
    expect(write.oldWidth).toBe(25)
    expect(write.oldText).toBe('10.0 MB/s')
    expect(write.newText).toBe('40.0 MB/s')
  })

  it('no read bar when either side could not skip its cache', () => {
    const v = compareView(r({ bigReadMBps: null }), r({}))!
    expect(v.bars.map((b) => b.label)).toEqual(['Writes big files'])
  })

  it('the comparison sentence is the one speed-results gives', () => {
    const v = compareView(r({ bigWriteMBps: 9.6 }), r({ bigWriteMBps: 48 }))!
    expect(v.sentences.join(' ')).toMatch(/The new card writes big files 5 times as fast as the old card\./)
  })

  it('a zero measure does not divide by zero', () => {
    const v = compareView(r({ bigWriteMBps: 0 }), r({ bigWriteMBps: 0 }))!
    expect(v.bars[0]!.oldWidth).toBe(0)
    expect(Number.isFinite(v.bars[0]!.newWidth)).toBe(true)
  })
})
