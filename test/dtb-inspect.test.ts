import { describe, expect, it } from 'vitest'
import { compareInspections, describeValue, inspect, reportText, stringsOf, summarize, whyNotDtb } from '../src/core/dtb-inspect'
import { cstring, encodeDtb, makeDtb, SAMPLE_PANEL_INIT, type DtbItem } from '../src/core/sample'

const word = (n: number) => {
  const b = Buffer.alloc(4)
  b.writeUInt32BE(n)
  return b
}
const prop = (name: string, value: Buffer): DtbItem => ({ prop: name, value })
const strings = (...names: string[]) => Buffer.concat(names.map((n) => cstring(n)))

/** A small board: a model, hardware names, a screen, sound, keys, a battery and a light. */
function board(options: { model?: string; pinNumber?: number; screenWidth?: number; keyLabel?: string } = {}): Buffer {
  const pin = options.pinNumber ?? 3
  const items: DtbItem[] = [
    prop('model', cstring(options.model ?? 'Test Handheld')),
    prop('compatible', strings('rockchip,rk3326')),
    {
      node: 'dsi@ff450000',
      items: [
        prop('compatible', strings('rockchip,rk3326-mipi-dsi')),
        {
          node: 'panel@0',
          items: [
            prop('compatible', strings('sitronix,st7703')),
            prop('panel-init-sequence', SAMPLE_PANEL_INIT),
            { node: 'display-timings/60Hz', items: [prop('hactive', word(options.screenWidth ?? 640)), prop('vactive', word(480))] }
          ]
        }
      ]
    },
    { node: 'rk817-sound', items: [prop('compatible', strings('rockchip,rk817-sound')), prop('simple-audio-card,name', cstring('RK817'))] },
    {
      node: 'gpio-keys',
      items: [
        prop('compatible', strings('gpio-keys')),
        { node: 'button@0', items: [prop('label', cstring(options.keyLabel ?? 'A')), prop('linux,code', word(304))] },
        { node: 'button@1', items: [prop('label', cstring('B')), prop('linux,code', word(305))] }
      ]
    },
    { node: 'battery', items: [prop('compatible', strings('rockchip,rk817-battery')), prop('design_capacity', word(3000))] },
    { node: 'gpio-leds', items: [prop('compatible', strings('gpio-leds')), { node: 'power', items: [prop('label', cstring('power'))] }] },
    { node: 'pinctrl', items: [{ node: 'gpio-pins', items: [prop('phandle', word(pin)), prop('pins', word(1))] }] },
    { node: 'consumer', items: [prop('gpios', Buffer.concat([word(pin), word(7)]))] }
  ]
  return encodeDtb({ node: '', items })
}

/** A small board whose one pin entry is named `nodeName` and numbered `to`. Only the numbering changes between files. */
function numbered(nodeName: string, to: number): Buffer {
  return encodeDtb({
    node: '',
    items: [
      prop('model', cstring('Test Handheld')),
      prop('compatible', strings('rockchip,rk3326')),
      { node: 'pinctrl', items: [{ node: nodeName, items: [prop('phandle', word(to)), prop('pins', word(1))] }] },
      { node: 'consumer', items: [prop('gpios', Buffer.concat([word(to), word(7)]))] }
    ]
  })
}

const load = (bytes: Buffer, label = 'file.dtb') => {
  const file = inspect(bytes, label)
  if (!file) throw new Error('not read as a DTB')
  return file
}

describe('inspect', () => {
  it('lists every entry with its node path, name and readable value', () => {
    const file = load(board())
    expect(file.complete).toBe(true)
    const model = file.entries.find((e) => e.path === '/' && e.name === 'model')
    expect(model?.text).toBe('"Test Handheld"')
    expect(file.entries.find((e) => e.name === 'hactive')?.text).toBe('640 (0x00000280)')
    expect(file.entries.some((e) => e.path === '/dsi@ff450000/panel@0' && e.name === 'compatible')).toBe(true)
  })

  it('returns null for bytes that are not a device tree', () => {
    expect(inspect(Buffer.from('hello, not a device tree at all, just text here'), 'x')).toBeNull()
  })

  it('says a cut-off file is cut off, and does not read it', () => {
    const good = board()
    const cut = good.subarray(0, good.length - 40)
    expect(inspect(cut, 'cut.dtb')).toBeNull()
    expect(whyNotDtb(cut)).toBe('cut-off')
    expect(whyNotDtb(Buffer.from('plain text file, nothing like a device tree'))).toBe('not-a-device-tree')
  })

  it('marks a file whose tree ends early as incomplete, and keeps what it read', () => {
    const good = board()
    // Break the closing token of the top node so the walk runs out before the end.
    const broken = Buffer.from(good)
    const structStart = broken.readUInt32BE(8)
    let at = structStart
    let lastEnd = -1
    while (at + 4 <= broken.length) {
      const token = broken.readUInt32BE(at)
      if (token === 2) lastEnd = at
      if (token === 9) break
      at += token === 1 ? 4 + Math.ceil((broken.indexOf(0, at + 4) - at - 4 + 1) / 4) * 4 : 4
    }
    broken.writeUInt32BE(4, lastEnd)
    const file = inspect(broken, 'broken.dtb')
    expect(file).not.toBeNull()
    expect(file!.complete).toBe(false)
    expect(file!.entries.length).toBeGreaterThan(0)
  })

  it('never throws on damage at any byte', () => {
    const good = makeDtb('Test', ['rockchip,rk3326'], { panelInit: SAMPLE_PANEL_INIT })
    for (let i = 0; i < good.length; i++) {
      const damaged = Buffer.from(good)
      damaged[i] = 0xff
      expect(() => inspect(damaged, 'damaged.dtb')).not.toThrow()
    }
  })

  it('shows values that are neither text nor numbers as bytes, with their length', () => {
    expect(describeValue(SAMPLE_PANEL_INIT)).toBe('"sample-panel-init-v1"')
    const raw = Buffer.from([0x00, 0x01, 0x80, 0xff, 0x10])
    expect(describeValue(raw)).toBe('5 bytes: 00 01 80 ff 10')
    expect(describeValue(new Uint8Array([1, 2, 3, 4, 5]))).toMatch(/^5 bytes: 01 02 03 04 05$/)
    expect(describeValue(new Uint8Array(0))).toMatch(/^empty/)
    expect(stringsOf(Buffer.from('a\0b\0'))).toEqual(['a', 'b'])
    expect(stringsOf(Buffer.from('\0\0\0\x01'))).toBeNull()
  })
})

describe('summarize', () => {
  it('names the model and hardware, and finds each part', () => {
    const summary = summarize(load(board()))
    expect(summary.model).toBe('Test Handheld')
    expect(summary.compatible).toEqual(['rockchip,rk3326'])
    const group = (id: string) => summary.groups.find((g) => g.id === id)!
    expect(group('screen').found).toBe(true)
    expect(group('screen').lines.join('\n')).toMatch(/Picture size: 640 × 480 pixels/)
    expect(group('screen').lines.join('\n')).toMatch(/Panel start-up data: \d+ bytes/)
    expect(group('sound').lines.join('\n')).toMatch(/rk817-sound/)
    expect(group('buttons').lines.join('\n')).toMatch(/2 named inputs \(A, B\)/)
    expect(group('battery').lines.join('\n')).toMatch(/Design capacity: 3000/)
    expect(group('lights').found).toBe(true)
  })

  it('reports a part that is not in the file as unrecognised', () => {
    const bare = load(encodeDtb({ node: '', items: [prop('model', cstring('Bare')), prop('compatible', strings('x,y'))] }))
    const summary = summarize(bare)
    for (const group of summary.groups) {
      expect(group.found).toBe(false)
      expect(group.lines).toEqual([])
    }
  })
})

describe('compareInspections', () => {
  it('shows no differences between a file and itself', () => {
    const file = load(board())
    const same = compareInspections(file, load(board()))
    expect(same.differences).toEqual([])
    expect(same.same).toBe(file.entries.length)
  })

  it('shows the one value that differs', () => {
    const comparison = compareInspections(load(board()), load(board({ screenWidth: 720 })))
    expect(comparison.differences).toHaveLength(1)
    const [d] = comparison.differences
    expect(d).toMatchObject({ name: 'hactive', kind: 'changed', first: '640 (0x00000280)', second: '720 (0x000002d0)', internalOnly: false })
  })

  it('reports entries that only one file has', () => {
    const plain = encodeDtb({ node: '', items: [prop('model', cstring('Test Handheld')), prop('compatible', strings('rockchip,rk3326'))] })
    const comparison = compareInspections(load(plain), load(board()))
    expect(comparison.differences.every((d) => d.kind === 'added')).toBe(true)
    expect(comparison.differences.length).toBeGreaterThan(0)
    const back = compareInspections(load(board()), load(plain))
    expect(back.differences.every((d) => d.kind === 'removed')).toBe(true)
  })

  it('hides a numbering-only difference when both numbers name the same entry', () => {
    const first = load(numbered('gpio-pins', 3))
    const second = load(numbered('gpio-pins', 90))
    const comparison = compareInspections(first, second)
    expect(comparison.differences.length).toBeGreaterThan(0)
    expect(comparison.differences.every((d) => d.internalOnly)).toBe(true)
  })

  it('does not hide a number that names a different entry in the other file', () => {
    const first = load(numbered('gpio-pins', 3))
    const second = load(numbered('other-pins', 3))
    const comparison = compareInspections(first, second)
    expect(comparison.differences.some((d) => !d.internalOnly)).toBe(true)
  })

  it('does not hide a change when a number is not a known entry on one side', () => {
    const first = load(board({ pinNumber: 3 }))
    // Point the "gpios" number at a value that is no entry in the second file.
    const changed = encodeDtb({
      node: '',
      items: [
        prop('model', cstring('Test Handheld')),
        prop('compatible', strings('rockchip,rk3326')),
        { node: 'pinctrl', items: [{ node: 'gpio-pins', items: [prop('phandle', word(3)), prop('pins', word(1))] }] },
        { node: 'consumer', items: [prop('gpios', Buffer.concat([word(999), word(7)]))] }
      ]
    })
    const comparison = compareInspections(first, load(changed))
    expect(comparison.differences.some((d) => d.name === 'gpios' && !d.internalOnly)).toBe(true)
  })

  it('stays quick with ten thousand entries', () => {
    const items: DtbItem[] = [prop('model', cstring('Big')), prop('compatible', strings('x,y'))]
    for (let i = 0; i < 10_000; i++) items.push(prop(`item-${i}`, word(i)))
    const big = load(encodeDtb({ node: '', items }))
    expect(big.entries.length).toBe(10_002)
    const comparison = compareInspections(big, load(encodeDtb({ node: '', items })))
    expect(comparison.differences).toEqual([])
  })
})

describe('reportText', () => {
  it('writes the summary and the entries, with no computer paths', () => {
    const file = load(board(), 'rk3326-test.dtb')
    const text = reportText({ made: '2026-12-27', files: [file], comparison: null })
    expect(text).toContain('FILE 1: rk3326-test.dtb')
    expect(text).toContain('Model: Test Handheld')
    expect(text).toContain('ALL ENTRIES, FILE 1')
    expect(text).not.toMatch(/[A-Za-z]:\\|\/home\/|\/Users\/|Documents/)
  })

  it('lists the real differences in a comparison', () => {
    const a = load(board(), 'a.dtb')
    const b = load(board({ screenWidth: 720 }), 'b.dtb')
    const text = reportText({ made: '2026-12-27', files: [a, b], comparison: compareInspections(a, b) })
    expect(text).toContain('Entries that differ: 1')
    expect(text).toContain('Changed:')
    expect(text).toContain('720')
  })
})
