import { describe, expect, it } from 'vitest'
import { buildSheetHtml, choiceView, escapeHtml, findSheet, readSheets, SHEETS, type ButtonSheet } from '../src/core/hotkey-sheet'

const source = { id: 's1', title: 'Test page', url: 'example.org/page', checked: '2026-12-27' }
function good(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'test-one',
    firmware: 'Test firmware',
    forHandhelds: 'Test handhelds.',
    hotkey: 'Hotkey = Select.',
    tested: false,
    sources: [source],
    shortcuts: [{ group: 'In game', action: 'Save state', keys: 'Select + B', source: 's1' }],
    notes: [],
    ...overrides
  }
}

describe('shipped shortcut sheets', () => {
  it('ships the three firmware sheets, none marked tested', () => {
    expect(SHEETS.map((s) => s.id).sort()).toEqual(['arkos4clone', 'darkosen-r36s', 'darkosre'])
    expect(SHEETS.every((s) => s.tested === false)).toBe(true)
  })

  it('gives every shortcut a source that is listed on its sheet, with a date', () => {
    for (const sheet of SHEETS) {
      expect(sheet.sources.length).toBeGreaterThan(0)
      const ids = new Set(sheet.sources.map((s) => s.id))
      for (const shortcut of sheet.shortcuts) {
        expect(ids.has(shortcut.source)).toBe(true)
      }
      for (const src of sheet.sources) expect(src.checked).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    }
  })

  it('says which firmware each sheet is for', () => {
    expect(findSheet('darkosre')?.firmware).toMatch(/dArkOSRE/)
    expect(findSheet('arkos4clone')?.firmware).toMatch(/ArkOS/)
  })
})

describe('reading sheets', () => {
  it('reads a well-formed sheet', () => {
    expect(readSheets([good()])).toHaveLength(1)
  })

  it('skips damaged entries without failing the rest', () => {
    const sheets = readSheets([
      null,
      'text',
      42,
      good({ id: '../../etc' }),
      good({ id: 'bad-source', shortcuts: [{ group: 'In game', action: 'x', keys: 'y', source: 'missing' }] }),
      good({ id: 'bad-group', shortcuts: [{ group: 'Nope', action: 'x', keys: 'y', source: 's1' }] }),
      good({ id: 'control', firmware: 'Bad\u0007name' }),
      good({ id: 'long', forHandhelds: 'x'.repeat(5000) }),
      good({ id: 'no-date', sources: [{ ...source, checked: 'yesterday' }] }),
      good({ id: 'test-one' }),
      good({ id: 'kept' })
    ])
    expect(sheets.map((s) => s.id)).toEqual(['test-one', 'kept'])
  })

  it('keeps only the shortcuts that are well formed', () => {
    const [sheet] = readSheets([
      good({
        shortcuts: [
          { group: 'Speed', action: 'Fast forward', keys: 'Select + D-pad Right', source: 's1' },
          { group: 'Speed', action: 'Broken' }
        ]
      })
    ])
    expect(sheet!.shortcuts.map((s) => s.action)).toEqual(['Fast forward'])
  })

  it('caps very large input and stays quick', () => {
    const many = Array.from({ length: 10_000 }, (_, i) => ({ group: 'Speed', action: `Action ${i}`, keys: 'Select + A', source: 's1' }))
    const started = Date.now()
    const [sheet] = readSheets([good({ shortcuts: many })]) as [ButtonSheet]
    expect(sheet!.shortcuts.length).toBeLessThanOrEqual(60)
    expect(Date.now() - started).toBeLessThan(5000)
  })
})

describe('finding a sheet', () => {
  it('matches only an exact id from the list', () => {
    expect(findSheet('darkosre')).not.toBeNull()
    for (const bad of ['../darkosre', '/some/other/place', 'DARKOSRE', '', undefined, null, 3, { id: 'darkosre' }]) {
      expect(findSheet(bad)).toBeNull()
    }
  })
})

describe('the web page', () => {
  const sheet = readSheets([
    good({
      firmware: 'Name <script>alert(1)</script>',
      shortcuts: [
        { group: 'In game', action: 'Save & load', keys: 'Select + B', keysWithoutFunction: 'Select + Y', source: 's1' },
        { group: 'System', action: 'Volume', keys: 'Hotkey + R1', source: 's1' }
      ],
      notes: ['Note "quoted"']
    })
  ])[0]!

  it('escapes names so they show as text', () => {
    const html = buildSheetHtml(sheet, 'print')
    expect(html).not.toContain('<script>alert')
    expect(html).toContain('&lt;script&gt;')
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;')
  })

  it('has no link to anything outside the file', () => {
    for (const format of ['print', 'phone'] as const) {
      const html = buildSheetHtml(sheet, format)
      expect(html).not.toMatch(/https?:\/\//)
      expect(html).not.toMatch(/<link\b/i)
      expect(html).not.toMatch(/<img\b/i)
      expect(html).not.toMatch(/<script\b/i)
    }
  })

  it('sets a one-page print layout only for print, and a viewport only for phone', () => {
    const print = buildSheetHtml(sheet, 'print')
    const phone = buildSheetHtml(sheet, 'phone')
    expect(print).toContain('@page')
    expect(phone).not.toContain('@page')
    expect(phone).toContain('name="viewport"')
    expect(print).not.toContain('name="viewport"')
  })

  it('names the firmware and says when it is not tested', () => {
    const html = buildSheetHtml(sheet, 'print')
    expect(html).toContain('Not tested on a handheld yet')
    expect(html).toContain('changed your shortcuts')
  })

  it('shows both key columns only when some keys differ without a Function button', () => {
    expect(buildSheetHtml(sheet, 'print')).toContain('Without a Function button')
    const plain = readSheets([good()])[0]!
    expect(buildSheetHtml(plain, 'print')).not.toContain('Without a Function button')
  })
})

describe('firmware choice on the screen', () => {
  const arkos = findSheet('arkos4clone')!
  const darkosre = findSheet('darkosre')!

  it('nothing is shown or saved until a firmware is chosen', () => {
    expect(choiceView(null, null)).toEqual({ preview: null, canSave: false })
    // Even a loaded sheet is not shown while no firmware is chosen.
    expect(choiceView(null, arkos)).toEqual({ preview: null, canSave: false })
  })

  it('a chosen firmware shows its own sheet and allows saving', () => {
    expect(choiceView('darkosre', darkosre)).toEqual({ preview: darkosre, canSave: true })
  })

  it('a sheet loaded for an earlier choice is never shown or saved for the new one', () => {
    expect(choiceView('darkosre', arkos)).toEqual({ preview: null, canSave: false })
    expect(choiceView('darkosre', null)).toEqual({ preview: null, canSave: false })
  })

  it('an unknown or empty choice shows no hotkeys and offers no save', () => {
    for (const chosen of ['unknown-firmware', '', 'ArkOS']) {
      expect(choiceView(chosen, arkos)).toEqual({ preview: null, canSave: false })
    }
  })
})
