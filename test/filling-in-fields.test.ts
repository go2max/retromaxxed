import { readdirSync, readFileSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// Every control on a page (input, select, textarea in src/renderer/src) must have a row in the field list in
// docs/maintainers/filling-in.md, and every row must name a file that has a control. Paths use "/" on every system.
const ROOT = fileURLToPath(new URL('../', import.meta.url))
const RENDERER = `${ROOT}src/renderer/src/`
const DOC = `${ROOT}docs/maintainers/filling-in.md`
const CONTROL = /<(input|select|textarea)\b/

function tsxFiles(dir: string, prefix = ''): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir).sort()) {
    const full = `${dir}${entry}`
    if (statSync(full).isDirectory()) out.push(...tsxFiles(`${full}/`, `${prefix}${entry}/`))
    else if (entry.endsWith('.tsx')) out.push(`${prefix}${entry}`)
  }
  return out
}

/** The paths in the first column of the field list: rows like | `tools/x/tool.tsx` | screen | ... |. */
function documentedFiles(): string[] {
  const text = readFileSync(DOC, 'utf8')
  return [...text.matchAll(/^\| `([^`]+\.tsx)` \|/gm)].map((m) => m[1] ?? '')
}

describe('filling-in field list', () => {
  const withControls = tsxFiles(RENDERER).filter((file) => CONTROL.test(readFileSync(`${RENDERER}${file}`, 'utf8')))
  const listed = documentedFiles()

  it('every page with a control has a row in docs/maintainers/filling-in.md', () => {
    const missing = withControls.filter((file) => !listed.includes(file))
    expect(missing).toEqual([])
  })

  it('every row names a file that exists and still has a control (no stale rows)', () => {
    const stale = listed.filter((file) => !withControls.includes(file))
    expect(stale).toEqual([])
  })

  it('no file is listed twice', () => {
    expect(listed.length).toBe(new Set(listed).size)
  })
})
