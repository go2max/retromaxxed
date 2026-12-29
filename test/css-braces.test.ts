import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = join(__dirname, '..', 'src', 'renderer', 'src')
const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.css'))

/** The line of the first rule that is opened inside another rule, or that never ends. A missing "}" silently switches off every rule after it. */
function firstUnclosed(css: string): number | null {
  const open: { line: number; group: boolean }[] = []
  let line = 1
  let head = ''
  const text = css.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' ')).replace(/"[^"\n]*"|'[^'\n]*'/g, '""')
  for (const c of text) {
    if (c === '\n') line++
    if (c === '{') {
      const outer = open.find((o) => !o.group)
      if (outer) return outer.line
      open.push({ line, group: /@(media|supports|keyframes|container|layer)\b/.test(head) })
      head = ''
    } else if (c === '}') {
      if (open.pop() === undefined) return line
      head = ''
    } else if (c === ';') head = ''
    else head += c
  }
  return open[0]?.line ?? null
}

describe('every CSS rule is closed', () => {
  it('finds a missing bracket', () => {
    expect(firstUnclosed('.a { color: red; }\n@media (x) { .b { top: 0 } }')).toBeNull()
    expect(firstUnclosed('.a {\n color: red;\n.b { top: 0 }')).toBe(1)
  })
  it.each(files)('%s', (file) => {
    expect(firstUnclosed(readFileSync(join(root, file), 'utf8'))).toBeNull()
  })
})
