import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// src/main/tools.ts and the window take every file in these folders as a tool, without a list. One that isn't a tool
// keeps the whole app from opening, and no other test starts the app.
const src = join(__dirname, '..', 'src')

describe('the tools folders hold only tools', () => {
  it('every file in src/main/tools is one tool with its own id', () => {
    const dir = join(src, 'main', 'tools')
    const files = readdirSync(dir).filter((f) => f.endsWith('.ts'))
    expect(files.length).toBeGreaterThan(30)
    expect(files.filter((f) => !/^export const tool\b/m.test(readFileSync(join(dir, f), 'utf8')))).toEqual([])
  })
  it('every folder with a tool.tsx in the window exports one', () => {
    const dir = join(src, 'renderer', 'src', 'tools')
    const files = readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => join(dir, e.name, 'tool.tsx'))
    const bad = files.filter((f) => {
      try {
        return !/^export const tool\b/m.test(readFileSync(f, 'utf8'))
      } catch {
        return false
      }
    })
    expect(bad).toEqual([])
  })
})
