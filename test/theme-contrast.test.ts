import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { LOOK_VARIABLES, LOOKS, type Look } from '../src/core/looks'

// Every colour the page uses is checked here, in System's light and dark, and in every "More looks" theme (#371).
// The light and dark colours are read straight from styles.css (written as light-dark(light, dark)); the looks come from
// src/core/looks.ts. Nothing is copied into this file, so a change to a colour is checked where it is made.

const RENDERER = join(__dirname, '..', 'src', 'renderer', 'src')
const STYLES = join(RENDERER, 'styles.css')
const CSS = readFileSync(STYLES, 'utf8')

const TEXT = 4.5
const NON_TEXT = 3

type Theme = { name: string; colour: (name: string) => string }

/** Every colour in styles.css written as light-dark(#hex, #hex). Anything else is read as an error, not skipped. */
function readPairs(css: string): Map<string, { light: string; dark: string }> {
  const pairs = new Map<string, { light: string; dark: string }>()
  for (const match of css.matchAll(/--([a-z0-9-]+):\s*light-dark\(\s*(#[0-9a-fA-F]{6})\s*,\s*(#[0-9a-fA-F]{6})\s*\)/g)) {
    pairs.set(match[1]!, { light: match[2]!, dark: match[3]! })
  }
  return pairs
}

/** The focus ring is a translucent colour in System, Light and Dark: it is laid over the page colour first. */
function readRgbaRing(css: string): { r: number; g: number; b: number; a: number } | null {
  const m = css.match(/--focus-ring:\s*light-dark\(rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)/)
  return m ? { r: +m[1]!, g: +m[2]!, b: +m[3]!, a: +m[4]! } : null
}

function channel(value: number): number {
  const c = value / 255
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
}

/** WCAG relative luminance of a #rrggbb colour. */
export function luminance(hex: string): number {
  const n = parseInt(hex.slice(1), 16)
  return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255)
}

/** WCAG contrast ratio, from 1 to 21. */
export function contrast(a: string, b: string): number {
  const x = luminance(a)
  const y = luminance(b)
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

function hexOf(r: number, g: number, b: number): string {
  return '#' + [r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')
}

const pairs = readPairs(CSS)
const ring = readRgbaRing(CSS)

function systemTheme(theme: 'light' | 'dark'): Theme {
  return {
    name: `System ${theme}`,
    colour: (name) => {
      if (name === 'focus-ring') {
        // Laid over the page colour, as the browser draws it.
        if (!ring) throw new Error('styles.css has no rgba --focus-ring')
        const bg = pairs.get('bg')![theme]
        const bgN = parseInt(bg.slice(1), 16)
        const mix = (c: number, under: number) => c * ring.a + under * (1 - ring.a)
        return hexOf(mix(ring.r, (bgN >> 16) & 255), mix(ring.g, (bgN >> 8) & 255), mix(ring.b, bgN & 255))
      }
      const pair = pairs.get(name)
      if (!pair) throw new Error(`styles.css has no light-dark() colour called --${name}`)
      return pair[theme]
    }
  }
}

function lookTheme(look: Look): Theme {
  return {
    name: `look ${look.id}`,
    colour: (name) => {
      const value = (look.colours as Record<string, string>)[name]
      if (value === undefined) throw new Error(`look ${look.id} sets no --${name}`)
      return value
    }
  }
}

const THEMES: Theme[] = [systemTheme('light'), systemTheme('dark'), ...LOOKS.map(lookTheme)]

/** The pairs the page uses. Text: 4.5:1 (3:1 for large text). Controls, graphics and focus: 3:1 (WCAG 1.4.11). */
export const CHECKS: { text: string; on: string; needs: number; why: string }[] = [
  { text: 'text', on: 'bg', needs: TEXT, why: 'body text on the page' },
  { text: 'text', on: 'sidebar', needs: TEXT, why: 'body text in the sidebar' },
  { text: 'text', on: 'hover', needs: TEXT, why: 'the selected sidebar item, segment and look row' },
  { text: 'text', on: 'focus-ring', needs: TEXT, why: 'a search word highlighted on the page' },
  { text: 'muted', on: 'bg', needs: TEXT, why: 'muted notes on the page' },
  { text: 'muted', on: 'sidebar', needs: TEXT, why: 'muted notes in the sidebar' },
  { text: 'muted', on: 'hover', needs: TEXT, why: 'muted words in a selected row' },
  { text: 'accent', on: 'bg', needs: TEXT, why: 'accent text on the page (selected tab, links)' },
  { text: 'accent', on: 'sidebar', needs: TEXT, why: 'accent text in the sidebar' },
  { text: 'accent', on: 'hover', needs: TEXT, why: 'accent text in a selected row' },
  { text: 'amber', on: 'bg', needs: TEXT, why: 'warning text' },
  { text: 'amber', on: 'sidebar', needs: TEXT, why: 'warning text in the sidebar' },
  { text: 'red', on: 'bg', needs: TEXT, why: 'error text and the erase button' },
  { text: 'red', on: 'sidebar', needs: TEXT, why: 'error text in the sidebar' },
  { text: 'on-accent', on: 'accent', needs: TEXT, why: 'text on the filled primary button' },
  { text: 'control-line', on: 'bg', needs: NON_TEXT, why: 'border of an outline button and the select box, on the page' },
  { text: 'control-line', on: 'sidebar', needs: NON_TEXT, why: 'border of a control in the sidebar' },
  { text: 'control-line', on: 'hover', needs: NON_TEXT, why: 'border of a control in a selected row' },
  { text: 'accent', on: 'bg', needs: NON_TEXT, why: 'focus ring on the page (the browser draws it in accent)' },
  { text: 'accent', on: 'sidebar', needs: NON_TEXT, why: 'focus ring in the sidebar' },
  { text: 'tag-red', on: 'bg', needs: NON_TEXT, why: 'tag swatch on the page' },
  { text: 'tag-orange', on: 'bg', needs: NON_TEXT, why: 'tag swatch on the page' },
  { text: 'tag-green', on: 'bg', needs: NON_TEXT, why: 'tag swatch on the page' },
  { text: 'tag-teal', on: 'bg', needs: NON_TEXT, why: 'tag swatch on the page' },
  { text: 'tag-blue', on: 'bg', needs: NON_TEXT, why: 'tag swatch on the page' },
  { text: 'tag-purple', on: 'bg', needs: NON_TEXT, why: 'tag swatch on the page' },
  { text: 'tag-pink', on: 'bg', needs: NON_TEXT, why: 'tag swatch on the page' },
  { text: 'tag-grey', on: 'bg', needs: NON_TEXT, why: 'tag swatch on the page' }
]

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry)
    if (statSync(p).isDirectory()) walk(p, out)
    else if (/\.(css|tsx?)$/.test(entry)) out.push(p)
  }
  return out
}

/** Every var(--name) the renderer's CSS reads, and every --name it sets itself, with comments removed. */
function variableNames(): { read: Set<string>; set: Set<string> } {
  const read = new Set<string>()
  const set = new Set<string>()
  for (const file of walk(RENDERER).filter((f) => f.endsWith('.css'))) {
    const css = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    for (const m of css.matchAll(/var\(--([a-z0-9-]+)/g)) read.add(m[1]!)
    for (const m of css.matchAll(/(?:^|[\s;{])--([a-z0-9-]+)\s*:/g)) set.add(m[1]!)
  }
  return { read, set }
}

describe('colour names', () => {
  it('every colour the page reads is set by styles.css or by every look', () => {
    const { read, set } = variableNames()
    const known = new Set<string>([...pairs.keys(), ...LOOK_VARIABLES, ...set])
    for (const name of read) expect(known.has(name), `--${name} is read by the page, but no theme sets it`).toBe(true)
  })

  it('every light-dark() colour in styles.css has a value in each look', () => {
    for (const name of pairs.keys()) expect((LOOK_VARIABLES as readonly string[]).includes(name), `--${name} missing from the looks`).toBe(true)
    for (const look of LOOKS) {
      for (const name of LOOK_VARIABLES) expect(look.colours[name], `${look.id} --${name}`).toMatch(/^#[0-9a-fA-F]{6}$/)
    }
  })

  it('has no colour written into the renderer outside the theme definitions', () => {
    const offenders: string[] = []
    for (const file of walk(RENDERER).filter((f) => f.endsWith('.css'))) {
      const css = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
      css.split('\n').forEach((line, i) => {
        if (file === STYLES && /^\s*--/.test(line)) return
        if (/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/.test(line)) offenders.push(`${relative(RENDERER, file)}:${i + 1}`)
      })
    }
    expect(offenders).toEqual([])
  })
})

// Red and green are the colours people with red-green colour blindness mix up. Each look's error red, warning amber and
// selected-tab accent must still look different to them. Simulated with the Machado et al. (2009) matrices at full
// strength, then compared in CIE L*a*b* (ΔE76). 10 is a clear difference; the words on screen carry the meaning too.
const MACHADO: Record<'deuteranopia' | 'protanopia', number[][]> = {
  deuteranopia: [
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.01182, 0.04294, 0.968881]
  ],
  protanopia: [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998]
  ]
}

function linear(v: number): number {
  const c = v / 255
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
}

function gamma(v: number): number {
  const c = Math.min(1, Math.max(0, v))
  return 255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055)
}

function rgbOf(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

/** How a colour looks to someone with the given kind of colour blindness, as sRGB. */
export function simulate(hex: string, kind: keyof typeof MACHADO): [number, number, number] {
  const [r, g, b] = rgbOf(hex).map(linear) as [number, number, number]
  const m = MACHADO[kind]!
  return [0, 1, 2].map((i) => gamma(m[i]![0]! * r + m[i]![1]! * g + m[i]![2]! * b)) as [number, number, number]
}

function lab(rgb: [number, number, number]): [number, number, number] {
  const [r, g, b] = rgb.map(linear) as [number, number, number]
  const x = (0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047
  const y = 0.2126 * r + 0.7152 * g + 0.0722 * b
  const z = (0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116)
  return [116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))]
}

/** The colour difference (CIE76) between two colours, both seen the same way. */
export function difference(a: [number, number, number], b: [number, number, number]): number {
  const p = lab(a)
  const q = lab(b)
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])
}

describe('colour contrast in every theme', () => {
  it('finds every colour the checks need, in System and in every look', () => {
    for (const theme of THEMES) {
      for (const check of CHECKS) {
        expect(() => theme.colour(check.text), `${theme.name} --${check.text}`).not.toThrow()
        expect(() => theme.colour(check.on), `${theme.name} --${check.on}`).not.toThrow()
      }
    }
  })

  for (const theme of THEMES) {
    describe(theme.name, () => {
      for (const check of CHECKS) {
        it(`--${check.text} on --${check.on} reaches ${check.needs}:1 (${check.why})`, () => {
          const fore = theme.colour(check.text)
          const back = theme.colour(check.on)
          const ratio = contrast(fore, back)
          expect(ratio, `${fore} on ${back} = ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(check.needs)
        })
      }
    })
  }

  for (const look of LOOKS) {
    for (const kind of ['deuteranopia', 'protanopia'] as const) {
      it(`${look.id}: error red, warning amber and selected accent stay apart for ${kind}`, () => {
        const seen = (name: string) => simulate(look.colours[name as keyof typeof look.colours], kind)
        for (const [a, b] of [
          ['red', 'accent'],
          ['red', 'amber'],
          ['amber', 'accent']
        ] as const) {
          const gap = difference(seen(a), seen(b))
          expect(gap, `${a} ${look.colours[a]} and ${b} ${look.colours[b]} look ${gap.toFixed(1)} apart`).toBeGreaterThanOrEqual(10)
        }
      })
    }
  }

  it('reads the values it checks (no silent skips)', () => {
    expect(readPairs('--x: light-dark(#000000, #ffffff);').get('x')).toEqual({ light: '#000000', dark: '#ffffff' })
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 1)
    expect(readRgbaRing('--focus-ring: light-dark(rgba(18, 115, 79, 0.28), rgba(76, 195, 138, 0.32));')).toEqual({
      r: 18,
      g: 115,
      b: 79,
      a: 0.28
    })
  })
})
