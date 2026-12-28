import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// Reads the colour pairs straight from styles.css, so a change to the page's colours is checked without copying them here.
// Each colour is written as light-dark(light, dark). Both themes are checked.

const CSS = readFileSync(join(__dirname, '..', 'src', 'renderer', 'src', 'styles.css'), 'utf8')

const TEXT = 4.5
const CONTROL = 3
const NON_TEXT = 3

type Theme = 'light' | 'dark'

/** Every colour in styles.css that is written as light-dark(#hex, #hex). Anything else is a test failure, not a skip. */
function readPairs(css: string): Map<string, { light: string; dark: string }> {
  const pairs = new Map<string, { light: string; dark: string }>()
  for (const match of css.matchAll(/--([a-z0-9-]+):\s*light-dark\(\s*(#[0-9a-fA-F]{6})\s*,\s*(#[0-9a-fA-F]{6})\s*\)/g)) {
    pairs.set(match[1]!, { light: match[2]!, dark: match[3]! })
  }
  return pairs
}

function channel(value: number): number {
  const c = value / 255
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
}

/** WCAG relative luminance of a #rrggbb colour. */
function luminance(hex: string): number {
  const n = parseInt(hex.slice(1), 16)
  const r = channel((n >> 16) & 255)
  const g = channel((n >> 8) & 255)
  const b = channel(n & 255)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** WCAG contrast ratio, from 1 to 21. */
export function contrast(a: string, b: string): number {
  const x = luminance(a)
  const y = luminance(b)
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

const pairs = readPairs(CSS)

function colourOf(name: string, theme: Theme): string {
  const pair = pairs.get(name)
  if (!pair) throw new Error(`styles.css has no light-dark() colour called --${name}`)
  return pair[theme]
}

/** The checks. Text: 4.5:1. Control borders and focus rings: 3:1 (WCAG 1.4.11). */
const CHECKS: { text: string; on: string; needs: number; why: string }[] = [
  { text: 'text', on: 'bg', needs: TEXT, why: 'body text on the page' },
  { text: 'text', on: 'sidebar', needs: TEXT, why: 'body text in the sidebar' },
  { text: 'text', on: 'hover', needs: TEXT, why: 'the selected sidebar item and segment' },
  { text: 'muted', on: 'bg', needs: TEXT, why: 'muted notes on the page' },
  { text: 'muted', on: 'sidebar', needs: TEXT, why: 'muted notes in the sidebar' },
  { text: 'accent', on: 'bg', needs: TEXT, why: 'accent text and the focus ring on the page' },
  { text: 'accent', on: 'sidebar', needs: TEXT, why: 'accent text in the sidebar' },
  { text: 'amber', on: 'bg', needs: TEXT, why: 'warning text' },
  { text: 'red', on: 'bg', needs: TEXT, why: 'error text' },
  { text: 'on-accent', on: 'accent', needs: TEXT, why: 'text on the filled primary button' },
  { text: 'control-line', on: 'bg', needs: CONTROL, why: 'border of an outline button and the select box, on the page' },
  { text: 'control-line', on: 'sidebar', needs: CONTROL, why: 'border of a control in the sidebar' },
  { text: 'accent', on: 'bg', needs: NON_TEXT, why: 'focus ring on the page' },
  { text: 'accent', on: 'sidebar', needs: NON_TEXT, why: 'focus ring in the sidebar' }
]

describe('colour contrast in styles.css', () => {
  it('finds every colour the checks need, in both themes', () => {
    for (const check of CHECKS) {
      expect(pairs.has(check.text), `--${check.text}`).toBe(true)
      expect(pairs.has(check.on), `--${check.on}`).toBe(true)
    }
  })

  for (const theme of ['light', 'dark'] as const) {
    describe(`${theme} theme`, () => {
      for (const check of CHECKS) {
        it(`--${check.text} on --${check.on} reaches ${check.needs}:1 (${check.why})`, () => {
          const ratio = contrast(colourOf(check.text, theme), colourOf(check.on, theme))
          expect(ratio, `${colourOf(check.text, theme)} on ${colourOf(check.on, theme)} = ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(
            check.needs
          )
        })
      }
    })
  }

  it('reads the hex values it checks (no silent skips)', () => {
    expect(readPairs('--x: light-dark(#000000, #ffffff);').get('x')).toEqual({ light: '#000000', dark: '#ffffff' })
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 1)
  })
})
