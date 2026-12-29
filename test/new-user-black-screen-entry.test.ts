import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// The Overview's black screen button asks the Tools tab for the tool by its id. Check the id is the one the tool has.
const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8')

describe('the Overview black screen button', () => {
  it('asks for a tool id that exists', () => {
    expect(read('../src/renderer/src/tools/black-screen/tool.tsx')).toMatch(/id: 'black-screen'/)
    expect(read('../src/renderer/src/Report.tsx')).toContain("setToolRequest({ id: 'black-screen' })")
  })
  it('the Tools tab opens only a tool it knows, and a leaving tab clears the request', () => {
    const tools = read('../src/renderer/src/tools/index.tsx')
    expect(tools).toContain('tools.some((tool) => tool.id === request.id)')
    expect(read('../src/renderer/src/Report.tsx')).toContain("if (tab !== 'tools') setToolRequest(null)")
  })
})
