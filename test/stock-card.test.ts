import { describe, expect, it } from 'vitest'
import {
  MAX_REMEMBERED,
  cardKey,
  readChoices,
  stockReasons,
  withChoice,
  type StockSignature
} from '../src/core/stock-card'
import type { DtbFile, Drive, Partition } from '../src/core/types'

const GB = 1e9

function part(label: string, size: number | null, mountPath: string | null = null): Partition {
  return { label, filesystem: null, size, mountPath }
}

function card(over: Partial<Drive> = {}, parts?: Partition[]): Drive {
  return {
    id: '/dev/sdb',
    name: 'Reader A',
    size: 16 * GB,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: parts ?? [part('BOOT', 256e6), part('EASYROMS', 15.7 * GB)],
    ...over
  }
}

function dtb(sha256: string, readable = true): DtbFile {
  return {
    name: 'rk3326-test.dtb', size: 100, sha256, compatible: [], model: null, screenKey: null, active: true, readable
  }
}

const SIG: StockSignature = { id: 'test', reason: 'The start-up file matches one we have seen on a stock card.', source: 'Test fixture', dtbSha256: ['abc'] }
const SIZE_SIG: StockSignature = {
  id: 'sizes',
  reason: 'The partition sizes match a stock card.',
  source: 'Test fixture',
  partitionSizes: [256e6, 15.7 * GB]
}

describe('cardKey', () => {
  it('uses size and partition sizes, not id, reader name or label', () => {
    const a = card({ id: '/dev/sdb', name: 'Reader A' }, [part('BOOT', 256e6), part('EASYROMS', 15.7 * GB)])
    const b = card({ id: '\\\\.\\PHYSICALDRIVE9', name: 'Other reader' }, [part('boot', 256e6), part('games', 15.7 * GB)])
    expect(cardKey(a)).toBe(cardKey(b))
  })

  it('sorts partition sizes, so order does not change the key', () => {
    const a = card({}, [part('BOOT', 256e6), part('EASYROMS', 15.7 * GB)])
    const b = card({}, [part('EASYROMS', 15.7 * GB), part('BOOT', 256e6)])
    expect(cardKey(a)).toBe(cardKey(b))
  })

  it('differs when the sizes differ', () => {
    expect(cardKey(card({ size: 32 * GB }))).not.toBe(cardKey(card()))
  })

  it('is null when a size is unknown, so nothing is remembered or claimed', () => {
    expect(cardKey(card({ size: null }))).toBeNull()
    expect(cardKey(card({}, [part('BOOT', null)]))).toBeNull()
    expect(cardKey(card({}, []))).toBeNull()
  })
})

describe('stockReasons', () => {
  it('finds nothing with the built-in table, which is empty until a signature has a real source', () => {
    expect(stockReasons(card(), [dtb('abc')])).toEqual([])
  })

  it('matches a readable start-up file by its hash', () => {
    expect(stockReasons(card(), [dtb('abc')], [SIG])).toEqual([SIG.reason])
  })

  it('does not match when the start-up files could not be read', () => {
    expect(stockReasons(card(), null, [SIG])).toEqual([])
  })

  it('does not match a file that is marked unreadable, even with the same hash', () => {
    expect(stockReasons(card(), [dtb('abc', false)], [SIG])).toEqual([])
  })

  it('does not match a different start-up file', () => {
    expect(stockReasons(card(), [dtb('zzz')], [SIG])).toEqual([])
  })

  it('matches the exact partition sizes, sorted', () => {
    expect(stockReasons(card(), null, [SIZE_SIG])).toEqual([SIZE_SIG.reason])
    const swapped = card({}, [part('EASYROMS', 15.7 * GB), part('BOOT', 256e6)])
    expect(stockReasons(swapped, null, [SIZE_SIG])).toEqual([SIZE_SIG.reason])
  })

  it('does not match partition sizes when one size is unknown', () => {
    expect(stockReasons(card({}, [part('BOOT', null), part('EASYROMS', 15.7 * GB)]), null, [SIZE_SIG])).toEqual([])
  })

  it('ignores a signature without a source or without a criterion', () => {
    expect(stockReasons(card(), [dtb('abc')], [{ ...SIG, source: '' }])).toEqual([])
    expect(stockReasons(card(), [dtb('abc')], [{ id: 'empty', reason: 'x', source: 'y' }])).toEqual([])
  })

  it('needs every criterion a signature names', () => {
    const both: StockSignature = { ...SIG, partitionSizes: [1, 2] }
    expect(stockReasons(card(), [dtb('abc')], [both])).toEqual([])
  })

  it('does not change the card it looks at', () => {
    const drive = card()
    const before = JSON.stringify(drive)
    stockReasons(drive, [dtb('abc')], [SIG, SIZE_SIG])
    expect(JSON.stringify(drive)).toBe(before)
  })
})

describe('choices', () => {
  it('reads nothing from a damaged file', () => {
    expect(readChoices('not json')).toEqual({})
    expect(readChoices('[]')).toEqual({})
    expect(readChoices('null')).toEqual({})
  })

  it('keeps only valid choices', () => {
    expect(readChoices(JSON.stringify({ a: 'mine', b: 'rubbish', c: 5, d: 'dismissed' }))).toEqual({ a: 'mine', d: 'dismissed' })
  })

  it('sets and replaces one card without touching others', () => {
    const one = withChoice({ a: 'mine' }, 'b', 'dismissed')
    expect(one).toEqual({ a: 'mine', b: 'dismissed' })
    expect(withChoice(one, 'b', 'not-mine')).toEqual({ a: 'mine', b: 'not-mine' })
  })

  it('drops the oldest choices past the limit', () => {
    let store: Record<string, 'mine'> = {}
    for (let i = 0; i < MAX_REMEMBERED + 5; i++) store = withChoice(store, `k${i}`, 'mine') as Record<string, 'mine'>
    expect(Object.keys(store)).toHaveLength(MAX_REMEMBERED)
    expect(store.k0).toBeUndefined()
    expect(store[`k${MAX_REMEMBERED + 4}`]).toBe('mine')
  })

  it('keeps a choice after the card is reinserted with a different id and label', () => {
    const first = card({ id: '/dev/sdb' }, [part('BOOT', 256e6), part('EASYROMS', 15.7 * GB)])
    const again = card({ id: '/dev/sdc', name: 'Other reader' }, [part('games', 15.7 * GB), part('boot', 256e6)])
    const store = withChoice({}, cardKey(first)!, 'dismissed')
    expect(store[cardKey(again)!]).toBe('dismissed')
  })
})
