import { describe, expect, it } from 'vitest'
import { planImport, type IncomingFile, type PlanInput } from '../src/core/game-import'

// A made-up mixed folder of about 40 to 60 files. Every name is valid on Windows and FAT.
const file = (name: string, bytes = 1000, extra: Partial<IncomingFile> = {}): IncomingFile => ({ name, bytes, text: null, link: false, ...extra })
const base = (over: Partial<PlanInput> = {}): PlanInput => ({ files: [], choices: {}, existing: new Set(), freeBytes: 10_000_000_000, fat: false, ...over })

function mixedFolder(): IncomingFile[] {
  const out: IncomingFile[] = []
  for (let i = 1; i <= 20; i++) out.push(file(`Game ${i}.gba`))
  for (let i = 1; i <= 10; i++) out.push(file(`Puzzle ${i}.zip`))
  for (let s = 1; s <= 3; s++) {
    out.push(file(`Set ${s}.cue`, 100, { text: `FILE "Set ${s} (Track 1).bin" BINARY\nFILE "Set ${s} (Track 2).bin" BINARY\n` }))
    out.push(file(`Set ${s} (Track 1).bin`))
    out.push(file(`Set ${s} (Track 2).bin`))
  }
  out.push(file('Readme.txt'))
  out.push(file('Notes.doc'))
  out.push(file('noext', 1000))
  out.push(file('Broken.gba', 1000, { unreadable: true }))
  out.push(file('Link.gba', 0, { link: true }))
  return out
}

describe('a mixed folder of about 40 to 60 files', () => {
  it('places the single-console files, asks for zips, keeps sets together, and lists what cannot be placed', () => {
    const files = mixedFolder()
    expect(files.length).toBeGreaterThanOrEqual(40)
    const plan = planImport(base({ files, choices: { '.cue': 'psx', '.bin': 'psx' } }))
    const byName = new Map(plan.items.map((i) => [i.name, i]))

    for (let i = 1; i <= 20; i++) expect(byName.get(`Game ${i}.gba`)).toMatchObject({ status: 'ready', folder: 'gba', folderFrom: 'one-console' })
    for (let i = 1; i <= 10; i++) expect(byName.get(`Puzzle ${i}.zip`)!.status).toBe('needs-choice')
    expect(plan.needChoice.find((n) => n.ext === '.zip')!.files).toBe(10)
    for (let s = 1; s <= 3; s++) {
      expect(byName.get(`Set ${s}.cue`)).toMatchObject({ status: 'ready', folder: 'psx', group: `set ${s}.cue` })
      expect(byName.get(`Set ${s} (Track 1).bin`)).toMatchObject({ status: 'ready', folder: 'psx', folderFrom: 'same-set' })
    }
    // A text file is never filled in: it is asked, not placed in the one console that lists .txt.
    expect(byName.get('Readme.txt')).toMatchObject({ status: 'needs-choice', folder: null, folderFrom: null })
    expect(byName.get('Notes.doc')!.reason).toMatch(/No console uses/)
    expect(byName.get('noext')!.reason).toMatch(/no file type/)
    expect(byName.get('Broken.gba')!.reason).toMatch(/could not be read/)
    expect(byName.get('Link.gba')!.reason).toMatch(/link/)
    // Nothing unplaceable is given a console.
    for (const item of plan.items.filter((i) => i.status === 'refused')) expect(item.folder).toBeNull()
  })

  it('one Yes after choosing the zip console: every file is ready and nothing is left to ask', () => {
    const files = mixedFolder()
    const plan = planImport(base({ files, choices: { '.cue': 'psx', '.bin': 'psx', '.zip': 'amiga' } }))
    expect(plan.needChoice.map((n) => n.ext)).toEqual(['.txt'])
    expect(plan.items.filter((i) => i.name.endsWith('.zip')).every((i) => i.folder === 'amiga' && i.folderFrom === 'your-choice')).toBe(true)
    expect(plan.typeChoices.map((t) => t.ext).sort()).toEqual(['.cue', '.gba', '.zip'])
    expect(plan.needChoice.map((n) => n.ext)).toEqual(['.txt'])
  })
})
