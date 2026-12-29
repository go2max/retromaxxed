import { describe, expect, it } from 'vitest'
import { planImport, type IncomingFile, type PlanInput } from '../src/core/game-import'

// A made-up mixed folder of 2,000 small files (made in memory, no real files). Every name is valid on Windows and FAT.
const file = (name: string, bytes = 1000, extra: Partial<IncomingFile> = {}): IncomingFile => ({ name, bytes, text: null, link: false, ...extra })
const base = (over: Partial<PlanInput> = {}): PlanInput => ({ files: [], choices: {}, existing: new Set(), freeBytes: 100_000_000_000, fat: false, ...over })

function bigFolder(): IncomingFile[] {
  const out: IncomingFile[] = []
  for (let i = 1; i <= 900; i++) out.push(file(`Game ${i}.gba`))
  for (let i = 1; i <= 500; i++) out.push(file(`Puzzle ${i}.zip`))
  for (let s = 1; s <= 100; s++) {
    out.push(file(`Set ${s}.cue`, 100, { text: `FILE "Set ${s} (Track 1).bin" BINARY\nFILE "Set ${s} (Track 2).bin" BINARY\n` }))
    out.push(file(`Set ${s} (Track 1).bin`))
    out.push(file(`Set ${s} (Track 2).bin`))
  }
  for (let i = 1; i <= 100; i++) out.push(file(`Notes ${i}.txt`))
  for (let i = 1; i <= 50; i++) out.push(file(`Notes ${i}.doc`))
  for (let i = 1; i <= 50; i++) out.push(file(`noext ${i}`))
  for (let i = 1; i <= 50; i++) out.push(file(`Broken ${i}.gba`, 1000, { unreadable: true }))
  for (let i = 1; i <= 50; i++) out.push(file(`Link ${i}.gba`, 0, { link: true }))
  // 900 + 500 + 300 + 100 + 50 + 50 + 50 + 50 = 2,000.
  return out
}

describe('a mixed folder of 2,000 files', () => {
  const files = bigFolder()

  it('is 2,000 files', () => {
    expect(files.length).toBe(2000)
  })

  it('is planned in under 20 seconds', () => {
    const started = Date.now()
    planImport(base({ files, choices: { '.cue': 'psx', '.bin': 'psx' } }))
    expect(Date.now() - started).toBeLessThan(20_000)
  })

  it('one Yes after choosing the zip console: every zip, set and game is ready, and what has no place says why', () => {
    const plan = planImport(base({ files, choices: { '.cue': 'psx', '.bin': 'psx', '.zip': 'amiga' } }))
    expect(plan.items.length).toBe(2000)
    const ready = plan.items.filter((i) => i.status === 'ready')
    expect(ready.filter((i) => i.name.endsWith('.gba')).every((i) => i.folder === 'gba' && i.folderFrom === 'one-console')).toBe(true)
    expect(ready.filter((i) => i.name.endsWith('.zip')).every((i) => i.folder === 'amiga' && i.folderFrom === 'your-choice')).toBe(true)
    expect(ready.filter((i) => i.name.startsWith('Set ')).length).toBe(300)
    // Everything not ready is listed, with a reason. Nothing without a place is given a console.
    const notReady = plan.items.filter((i) => i.status !== 'ready')
    expect(notReady.length).toBeGreaterThan(0)
    expect(notReady.every((i) => i.reason && i.reason.length > 0)).toBe(true)
    for (const item of plan.items.filter((i) => i.status === 'refused')) expect(item.folder).toBeNull()
    expect(plan.items.find((i) => i.name === 'Broken 1.gba')!.reason).toMatch(/could not be read/)
    expect(plan.items.find((i) => i.name === 'Link 1.gba')!.reason).toMatch(/link/)
    expect(plan.items.find((i) => i.name === 'noext 1')!.reason).toMatch(/no file type/)
  })

  it('without the zip choice, the zips are asked once, not guessed, and nothing else changes', () => {
    const plan = planImport(base({ files, choices: { '.cue': 'psx', '.bin': 'psx' } }))
    expect(plan.needChoice.find((n) => n.ext === '.zip')!.files).toBe(500)
    expect(plan.items.filter((i) => i.name.endsWith('.zip')).every((i) => i.status === 'needs-choice')).toBe(true)
  })
})
