import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// The window has no DOM tests here; the whole way (add, look, undo, look) is tried in the running app before a release.
const read = (path: string) => readFileSync(join(process.cwd(), 'src', 'renderer', 'src', path), 'utf8')

describe('what a tool changed is shown on the other pages', () => {
  it('a tool action that ran marks the lists as old, and leaving Tools reads them again', () => {
    expect(read('tools/index.tsx')).toContain('if (result.ok) onRanRef.current?.()')
    const report = read('Report.tsx')
    expect(report).toContain('onRan={() => void (toolRan.current = true)}')
    expect(report).toMatch(/if \(tab === 'tools' \|\| !toolRan\.current\) return\s+toolRan\.current = false\s+reloadGames\?\.\(\)\s+void changes\.refreshHistory\(\)/)
  })
})

describe('"Tools" pressed while a tool is open', () => {
  it('goes back to the list only when the tool is on screen, never while it works', () => {
    // Tried in the running app as well: from Games or Settings the open tool stays, a second press shows the list.
    expect(read('Report.tsx')).toMatch(/id === 'tools' && tab === 'tools' && toolsShown/)
    expect(read('tools/index.tsx')).toMatch(/detail === driveId && running\.current === 0\) leaveTool\(\)/)
  })
})
