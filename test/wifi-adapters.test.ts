import { describe, expect, it } from 'vitest'
import rawData from '../data/wifi-adapters.json'
import { checkAdapterData, lookupAdapters, parseUsbId } from '../src/core/wifi-adapters'

/** A small, sound data file for the checks below. Each test changes one thing. */
function sound(): Record<string, unknown> {
  return {
    format: 1,
    checked: '2026-12-27',
    sources: {
      'test-source': {
        kind: 'system',
        system: 'Test system',
        firmware: 'Test build 1',
        title: 'A driver table',
        url: 'https://example.com/table',
        date: '2026-11-14',
        claim: 'The driver lists these IDs.'
      }
    },
    adapters: [{ id: '0bda:8179', name: '', chipset: 'RTL8188E', driver: '8188eu', source: 'test-source', result: 'listed' }]
  }
}

/** The one source in the test file, so a test can change it. */
function testSource(data: Record<string, unknown>): Record<string, unknown> {
  return (data.sources as Record<string, Record<string, unknown>>)['test-source'] as Record<string, unknown>
}

function withAdapter(change: Record<string, unknown>): unknown {
  const data = sound()
  const [first] = data.adapters as object[]
  data.adapters = [{ ...first, ...change }]
  return data
}

describe('the bundled data file (the format check)', () => {
  it('has no mistakes', () => {
    expect(checkAdapterData(rawData)).toEqual([])
  })

  it('names a source for every entry', () => {
    const data = rawData as { adapters: { source: string }[]; sources: Record<string, unknown> }
    for (const entry of data.adapters) expect(Object.keys(data.sources)).toContain(entry.source)
  })
})

describe('checkAdapterData', () => {
  it('accepts a sound file', () => {
    expect(checkAdapterData(sound())).toEqual([])
  })

  it('rejects a file that is not an object', () => {
    expect(checkAdapterData([])).not.toEqual([])
    expect(checkAdapterData(null)).not.toEqual([])
  })

  it('rejects an unknown field, so a typo cannot pass silently', () => {
    expect(checkAdapterData({ ...sound(), chipsett: 'x' })[0]).toContain('chipsett')
    expect(checkAdapterData(withAdapter({ chipest: 'RTL8188E' }))[0]).toContain('chipest')
  })

  it('rejects a USB ID that is not four hex digits each side in lower case', () => {
    for (const id of ['0BDA:8179', '0bda8179', '0bda:817', '0bda:81799', 'zzzz:8179', '0bda-8179']) {
      expect(checkAdapterData(withAdapter({ id }))).not.toEqual([])
    }
  })

  it('rejects an entry whose source is not listed', () => {
    expect(checkAdapterData(withAdapter({ source: 'missing' }))[0]).toContain('"source"')
  })

  it('rejects a result other than listed or not-found', () => {
    expect(checkAdapterData(withAdapter({ result: 'reported working' }))[0]).toContain('"result"')
    expect(checkAdapterData(withAdapter({ result: 'not supported' }))).not.toEqual([])
  })

  it('accepts a not-found result', () => {
    expect(checkAdapterData(withAdapter({ result: 'not-found' }))).toEqual([])
  })

  it('rejects two entries for the same ID from the same source', () => {
    const data = sound()
    const [first] = data.adapters as object[]
    data.adapters = [first, first]
    expect(checkAdapterData(data).join(' ')).toContain('already has an entry')
  })

  it('rejects a source link that is not https', () => {
    const data = sound()
    testSource(data).url = 'http://example.com'
    expect(checkAdapterData(data).join(' ')).toContain('https')
  })

  it('rejects dates that are not real days', () => {
    for (const date of ['2026-02-30', '26-11-14', 'yesterday', '']) {
      const data = sound()
      testSource(data).date = date
      expect(checkAdapterData(data).join(' ')).toContain('"date"')
    }
  })

  it('rejects a name with spaces at the edges or that is too long', () => {
    expect(checkAdapterData(withAdapter({ name: ' Padded' }))).not.toEqual([])
    expect(checkAdapterData(withAdapter({ name: 'x'.repeat(121) }))).not.toEqual([])
  })
})

describe('parseUsbId', () => {
  it.each([
    ['0bda:8179', '0bda:8179'],
    ['0BDA:8179', '0bda:8179'],
    ['  0x0bda:0x8179  ', '0bda:8179'],
    ['0bda 8179', '0bda:8179'],
    ['0x0BDA 0x8179', '0bda:8179'],
    ['USB\\VID_0BDA&PID_8179\\5&2A4B', '0bda:8179'],
    ['Vendor ID: 0x0BDA  (Realtek)\n Product ID: 0x8179', '0bda:8179'],
    ['Bus 001 Device 003: ID 0bda:8179 Realtek Semiconductor Corp.', '0bda:8179']
  ])('reads %j as %s', (text, id) => {
    expect(parseUsbId(text)).toBe(id)
  })

  it.each(['', 'rtl8188eu', 'TP-Link Archer T2U Nano', '8188', 'not an id at all'])('does not read %j as an ID', (text) => {
    expect(parseUsbId(text)).toBeNull()
  })
})

describe('lookupAdapters', () => {
  it('finds an ID in the driver table, with its source and firmware', () => {
    const result = lookupAdapters('0bda:8179')
    expect(result.usbId).toBe('0bda:8179')
    const row = result.rows.find((r) => r.system.startsWith('dArkOSen'))
    expect(row).toBeDefined()
    expect(row?.result).toBe('listed')
    expect(row?.chipset).toBe('RTL8188E')
    expect(row?.driver).toBe('8188eu')
    expect(row?.firmware).toContain('dArkOSen-R36')
    expect(row?.sourceUrl.startsWith('https://')).toBe(true)
    expect(row?.sourceDate).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })

  it('gives the same answer for the same ID typed in another form', () => {
    expect(lookupAdapters('0BDA:8179').rows).toEqual(lookupAdapters('0bda:8179').rows)
    expect(lookupAdapters('VID_0BDA&PID_8179').rows).toEqual(lookupAdapters('0bda:8179').rows)
  })

  it('answers unknown, with no rows, for an ID that is not in the list', () => {
    const result = lookupAdapters('dead:beef')
    expect(result.usbId).toBe('dead:beef')
    expect(result.rows).toEqual([])
  })

  it('finds names and chip names, not only IDs', () => {
    const byChip = lookupAdapters('rtl8821')
    expect(byChip.rows.length).toBeGreaterThan(0)
    expect(byChip.rows.every((r) => `${r.id} ${r.name} ${r.chipset} ${r.driver}`.toLowerCase().includes('rtl8821'))).toBe(true)
    const byName = lookupAdapters('T2U Nano')
    expect(byName.rows.some((r) => r.id === '2357:011e')).toBe(true)
  })

  it('finds nothing for a name it does not know, rather than guessing', () => {
    expect(lookupAdapters('Nonexistent Wifi Stick 9000').rows).toEqual([])
  })

  it('does not search on one letter, which would match almost everything', () => {
    expect(lookupAdapters('a').rows).toEqual([])
  })

  it('treats missing or wrong input as nothing found', () => {
    expect(lookupAdapters(undefined).rows).toEqual([])
    expect(lookupAdapters(42).rows).toEqual([])
    expect(lookupAdapters('   ').rows).toEqual([])
  })

  it('caps long input and long result lists', () => {
    expect(() => lookupAdapters('x'.repeat(10_000))).not.toThrow()
    const many = lookupAdapters('rtl')
    expect(many.rows.length).toBeLessThanOrEqual(50)
  })

  it('searches the whole list quickly', () => {
    const started = Date.now()
    for (let i = 0; i < 200; i += 1) lookupAdapters('rtl8')
    expect(Date.now() - started).toBeLessThan(5000)
  })
})

describe('where a claim comes from', () => {
  it('never presents a general driver list as a handheld system, and names the system that uses the driver', () => {
    const row = lookupAdapters('148f:7601').rows[0]
    expect(row).toMatchObject({ kind: 'driver', driver: 'mt7601u' })
    expect(row?.namedBy?.system).toMatch(/dArkOS-RE/)
    expect(lookupAdapters('0bda:8179').rows.some((r) => r.kind === 'system')).toBe(true)
  })
})
