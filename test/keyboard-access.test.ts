import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// Source-wide checks for keyboard and screen reader rules (#89).
// They read the renderer's .tsx files as text. They are not a full accessibility audit.

const ROOT = join(__dirname, '..', 'src', 'renderer', 'src')

function renderFiles(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) out.push(...renderFiles(path))
    else if (name.endsWith('.tsx')) out.push(path)
  }
  return out
}

/** Every opening tag that starts with `<name` at `index`, read up to its real closing `>`.
 *  Arrow functions (`=>`) inside attributes do not end the tag. */
function openingTag(src: string, index: number): string {
  let depth = 0
  for (let i = index; i < src.length; i++) {
    const ch = src[i]
    if (ch === '{') depth++
    else if (ch === '}') depth--
    else if (ch === '>' && depth === 0 && src[i - 1] !== '=') return src.slice(index, i + 1)
  }
  return src.slice(index)
}

const files = renderFiles(ROOT).map((path) => ({ path: path.slice(ROOT.length + 1), src: readFileSync(path, 'utf8') }))

describe('keyboard focus never lands on the button that does the action', () => {
  it('only Cancel, Back or Close may take focus on open', () => {
    const offenders: string[] = []
    for (const { path, src } of files) {
      let i = src.indexOf('<button')
      while (i !== -1) {
        const tag = openingTag(src, i)
        if (/\bautoFocus\b/.test(tag)) {
          const end = src.indexOf('</button>', i)
          const text = src.slice(i + tag.length, end === -1 ? i + tag.length + 80 : end)
          if (!/Cancel|Back|Close|Not now/.test(text)) offenders.push(`${path}: ${text.replace(/\s+/g, ' ').trim()}`)
        }
        i = src.indexOf('<button', i + 1)
      }
    }
    expect(offenders).toEqual([])
  })
})

describe('errors are announced, not only shown in colour', () => {
  it('every "callout problem" element has role="alert" or role="status"', () => {
    const missing: string[] = []
    for (const { path, src } of files) {
      let i = src.indexOf('callout problem')
      while (i !== -1) {
        const start = src.lastIndexOf('<', i)
        const tag = openingTag(src, start)
        if (!/role="(alert|status)"/.test(tag)) missing.push(`${path}: ${tag.replace(/\s+/g, ' ').slice(0, 120)}`)
        i = src.indexOf('callout problem', i + 1)
      }
    }
    expect(missing).toEqual([])
  })
})
