import { describe, expect, it } from 'vitest'
import { planImport, type IncomingFile } from '../src/core/game-import'

// The importer refuses a file its completeness check calls incomplete, before anything is copied.
// Made-up names and sizes only.

function file(name: string, complete: IncomingFile['complete']): IncomingFile {
  return { name, bytes: 1000, text: null, link: false, complete }
}

const base = { choices: { '.nes': 'nes' }, existing: new Set<string>(), freeBytes: 10 ** 12, fat: false }

describe('importer and the completeness check', () => {
  it('refuses an incomplete file, with the reason, and copies nothing for it', () => {
    const plan = planImport({
      ...base,
      files: [file('made-up-one.nes', { verdict: 'incomplete', reason: 'The file is 500 bytes, but the header says it should be 1000.' })]
    })
    const item = plan.items[0]!
    expect(item.status).toBe('refused')
    expect(item.reason).toMatch(/is not whole, so it isn't copied\. The file is 500 bytes/)
    expect(plan.blocked ?? null).toBeNull()
  })

  it('copies a file that is cannot-tell, as before', () => {
    const plan = planImport({ ...base, files: [file('made-up-two.nes', { verdict: 'cannot-tell', reason: 'No header.' })] })
    expect(plan.items[0]!.status).toBe('ready')
  })

  it('copies a file that looks damaged (only incomplete is refused)', () => {
    const plan = planImport({ ...base, files: [file('made-up-three.nes', { verdict: 'looks-damaged', reason: 'Bad checksum.' })] })
    expect(plan.items[0]!.status).toBe('ready')
  })

  it('a file with no check result (null) is copied as before', () => {
    const plan = planImport({ ...base, files: [file('made-up-four.nes', null)] })
    expect(plan.items[0]!.status).toBe('ready')
  })
})
