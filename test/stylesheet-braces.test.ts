import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// A stylesheet with one missing "}" makes the browser drop every rule after it: the bundled app then shows with no
// styles at all (found by a walk-through, 30 December). Each .css file under the renderer must open and close its
// blocks the same number of times, with comments and strings left out. Looked at as text, so it fails on a real file.

const RENDERER = join(__dirname, '..', 'src', 'renderer', 'src')

function cssFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return cssFiles(path)
    return name.endsWith('.css') ? [path] : []
  })
}

/** Where the blocks stop balancing: the line of the first "}" with no "{" before it, or the last open "{". */
function unbalanced(css: string): string | null {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/g, '""')
  let depth = 0
  let line = 1
  let openLine = 0
  for (const ch of text) {
    if (ch === '\n') line++
    if (ch === '{') {
      if (depth === 0) openLine = line
      depth++
    }
    if (ch === '}') {
      depth--
      if (depth < 0) return `line ${line}: a "}" with nothing open`
    }
  }
  return depth === 0 ? null : `line ${openLine}: a "{" never closed`
}

describe('renderer stylesheets', () => {
  const files = cssFiles(RENDERER)

  it('finds the stylesheets', () => {
    expect(files.length).toBeGreaterThan(5)
  })

  for (const file of files) {
    it(`balances the braces in ${file.slice(RENDERER.length + 1)}`, () => {
      expect(unbalanced(readFileSync(file, 'utf8'))).toBeNull()
    })
  }
})
