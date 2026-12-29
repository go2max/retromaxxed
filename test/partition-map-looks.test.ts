import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { LOOK_VARIABLES, LOOKS, type LookColours } from '../src/core/looks'
import type { PartitionMap } from '../src/core/partition-map'
import { MapView } from '../src/renderer/src/tools/partition-map/tool'

// The map's own stylesheet must use only the colour variables that the five "More looks" set (src/core/looks.ts).
const CSS = readFileSync(join(__dirname, '..', 'src', 'renderer', 'src', 'tools', 'partition-map', 'tool.css'), 'utf8')
const TEXT = 4.5
const NON_TEXT = 3

function luminance(hex: string): number {
  const channel = (i: number) => {
    const c = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(0) + 0.7152 * channel(1) + 0.0722 * channel(2)
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi! + 0.05) / (lo! + 0.05)
}

const usedVariables = [...new Set([...CSS.matchAll(/var\(--([a-z0-9-]+)\)/g)].map((m) => m[1]!))]

describe('the map uses only the look variables', () => {
  it('uses only names that every look sets (so no colour leaks in from the defaults)', () => {
    for (const name of usedVariables) expect(LOOK_VARIABLES as readonly string[]).toContain(name)
  })

  it('uses no colour written into the stylesheet', () => {
    expect(CSS).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/)
  })

  it('has every look in LOOKS checked, and there are five', () => {
    expect(LOOKS.length).toBe(5)
  })

  for (const look of LOOKS) {
    it(`${look.name}: text, the bar and its blocks reach the contrast they need`, () => {
      const c: LookColours = look.colours
      expect(contrast(c.muted, c.bg), 'muted text on the page').toBeGreaterThanOrEqual(TEXT)
      expect(contrast(c.text, c.bg), 'text on the page').toBeGreaterThanOrEqual(TEXT)
      expect(contrast(c['control-line'], c.bg), 'bar outline on the page').toBeGreaterThanOrEqual(NON_TEXT)
      for (const block of ['tag-blue', 'tag-grey', 'accent', 'tag-orange'] as const) {
        expect(contrast(c[block], c.sidebar), `${block} block on the bar`).toBeGreaterThanOrEqual(NON_TEXT)
      }
    })
  }
})

describe('the map on screen', () => {
  const map: PartitionMap = {
    status: 'map',
    source: 'card-copy',
    cardBytes: 64 * 1024 * 1024,
    offsetsKnown: true,
    notes: ['GPT table.'],
    items: [
      { kind: 'gap', name: 'Before the first part', sizeBytes: 4 * 1024 * 1024, startByte: 0, note: 'Start-up code area.' },
      { kind: 'part', name: 'Part 1', label: 'BOOT', format: 'EFI System', sizeBytes: 32 * 1024 * 1024, startByte: 4 * 1024 * 1024, role: 'start-up', roleText: 'Start-up part.' },
      { kind: 'part', name: 'Part 2', label: '', format: 'Linux file system', sizeBytes: 512, startByte: 36 * 1024 * 1024, role: 'system', roleText: 'System.' },
      { kind: 'gap', name: 'Unused space at the end', sizeBytes: 27.5 * 1024 * 1024, startByte: 36.5 * 1024 * 1024, note: 'dArkOS uses this.' }
    ]
  }
  const html = renderToStaticMarkup(createElement(MapView, { map }))

  it('hides the drawing from screen readers and gives the same facts as a table with headers', () => {
    expect(html).toMatch(/<div class="pmap-bar" aria-hidden="true">/)
    expect(html).toMatch(/<table class="pmap-table">/)
    expect(html).toMatch(/<caption[^>]*>/)
    expect((html.match(/scope="col"/g) ?? []).length).toBe(6)
    expect(html).toContain('dArkOS uses this.')
  })

  it('gives a tiny part a visible minimum width in the drawing, and the table keeps its exact size', () => {
    expect(html).toMatch(/min-width:6px/)
    expect(html).toContain('512 B')
  })

  it('names the unnamed part as "No name", not blank', () => {
    expect(html).toContain('No name')
  })
})
