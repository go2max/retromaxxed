import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { tool } from '../src/main/tools/fill-from-folder'

const source = readFileSync(join(__dirname, '..', 'src', 'main', 'tools', 'fill-from-folder.ts'), 'utf8')

describe('fill-from-folder tool', () => {
  it('has the four actions the page uses', () => {
    expect(tool.id).toBe('fill-from-folder')
    expect(Object.keys(tool.actions).sort()).toEqual(['again', 'check', 'pick', 'run'])
  })

  it('changes the card only inside context.change (write gate and busy flag)', () => {
    // run and again are the only actions that write; each must take the change path.
    const runBody = source.slice(source.indexOf('const run: ToolAction'), source.indexOf('const check: ToolAction'))
    const againBody = source.slice(source.indexOf('const again: ToolAction'), source.indexOf('export const tool'))
    expect(runBody).toMatch(/context\.change\(/)
    expect(againBody).toMatch(/context\.change\(/)
    // check reads only: it must not take the busy flag during long reading.
    const checkBody = source.slice(source.indexOf('const check: ToolAction'), source.indexOf('const again: ToolAction'))
    expect(checkBody).not.toMatch(/context\.change\(/)
  })

  it('never sends a folder or card path to the window', () => {
    const viewBody = source.slice(source.indexOf('function viewOf'), source.indexOf('const MESSAGES'))
    expect(viewBody).not.toMatch(/sourceRoot|targetRoot|mountPath/)
    expect(source).not.toMatch(/return \{[^}]*sourceRoot/)
  })

  it('checks the arguments the window sends', () => {
    expect(source).toMatch(/Preview again first/)
    expect(source).toMatch(/Bad choice/)
    expect(source).toMatch(/Number\.isInteger/)
  })
})
