import { mkdir, readFile, utimes } from 'node:fs/promises'
import { afterEach, describe, expect, it } from 'vitest'
import { listChanges, undoChange } from '../src/core/changes'
import { findSameTitles } from '../src/core/same-title-scan'
import { tool } from '../src/main/tools/why-no-save'
import type { ToolContext } from '../src/core/tool-types'
import { cleanup, makeCard, put, type CardFixture } from './saves-helpers'

// Two copies of one made-up game in one folder, each with its own save. Nothing real is read.

let f: CardFixture | null = null
afterEach(async () => {
  if (f) await cleanup(f.root)
  f = null
})

const gamelist = `<?xml version="1.0"?>
<gameList>
  <game>
    <path>./Marble Quest (Rev 1).cue</path>
    <name>Marble Quest</name>
  </game>
  <game>
    <path>./Marble Quest (Rev 2).cue</path>
    <name>Marble Quest</name>
  </game>
</gameList>
`

function contextFor(drive: CardFixture['drive'], vault: string): ToolContext {
  return {
    drive,
    vault,
    signal: new AbortController().signal,
    progress: () => {},
    change: async (task) => task(),
    record: async () => {},
    askSave: async () => null,
    askOpen: async () => []
  }
}

describe('the same game twice in one folder', () => {
  it('says which copy has the newer save, and hides the other copy in the menu, with Undo', async () => {
    f = await makeCard('same title card')
    await mkdir(`${f.games}/psx`, { recursive: true })
    await put(f.games, 'psx/Marble Quest (Rev 1).cue', 'FILE "a.bin" BINARY\r\n')
    await put(f.games, 'psx/Marble Quest (Rev 2).cue', 'FILE "b.bin" BINARY\r\n')
    const older = await put(f.games, 'psx/Marble Quest (Rev 1).srm', 'old save')
    const newer = await put(f.games, 'psx/Marble Quest (Rev 2).srm', 'new save')
    await utimes(older, new Date('2026-01-01T10:00:00Z'), new Date('2026-01-01T10:00:00Z'))
    await utimes(newer, new Date('2026-06-01T10:00:00Z'), new Date('2026-06-01T10:00:00Z'))
    await put(f.games, 'psx/gamelist.xml', gamelist)

    const groups = await findSameTitles(f.drive)
    expect(groups).toHaveLength(1)
    expect(groups[0]!.words.newest).toBe('Marble Quest (Rev 2).cue')
    expect(groups[0]!.words.outcome).toMatch(/Both copies have a save/)

    const rows = (await tool.actions.sameTitles!(contextFor(f.drive, f.vault), undefined)) as { console: string; members: { fileName: string; id: string }[] }[]
    const hide = rows[0]!.members.find((m) => m.fileName === 'Marble Quest (Rev 1).cue')!
    const applied = (await tool.actions.keepOne!(contextFor(f.drive, f.vault), { console: 'psx', hideId: hide.id })) as { status: string }
    expect(applied.status).toBe('done')
    const edited = await readFile(`${f.games}/psx/gamelist.xml`, 'utf8')
    expect(edited).toMatch(/Rev 1\)\.cue<\/path>[\s\S]*<hidden>true<\/hidden>/)
    expect(edited).not.toMatch(/Rev 2\)\.cue<\/path>[\s\S]*<hidden>true<\/hidden>/)
    // The saves are not touched.
    expect(await readFile(older, 'utf8')).toBe('old save')
    expect(await readFile(newer, 'utf8')).toBe('new save')

    const change = (await listChanges(f.drive)).find((c) => c.state === 'done')!
    expect((await undoChange(f.drive, change.id)).status).toBe('done')
    expect(await readFile(`${f.games}/psx/gamelist.xml`, 'utf8')).toBe(gamelist)
  })

  it('refuses to hide a copy that has no entry in gamelist.xml, and changes nothing', async () => {
    f = await makeCard('same title card 2')
    await mkdir(`${f.games}/psx`, { recursive: true })
    await put(f.games, 'psx/Marble Quest (Rev 1).cue', 'FILE "a.bin" BINARY\r\n')
    await put(f.games, 'psx/Marble Quest (Rev 2).cue', 'FILE "b.bin" BINARY\r\n')
    await put(f.games, 'psx/Marble Quest (Rev 1).srm', 'save')
    await put(f.games, 'psx/gamelist.xml', gamelist.replace(/<game>\s*<path>\.\/Marble Quest \(Rev 2\)[\s\S]*?<\/game>/, ''))
    const rows = (await tool.actions.sameTitles!(contextFor(f.drive, f.vault), undefined)) as { members: { fileName: string; id: string }[] }[]
    const hide = rows[0]!.members.find((m) => m.fileName === 'Marble Quest (Rev 2).cue')!
    const before = await readFile(`${f.games}/psx/gamelist.xml`, 'utf8')
    const result = (await tool.actions.keepOne!(contextFor(f.drive, f.vault), { console: 'psx', hideId: hide.id })) as { status: string }
    expect(result.status).toBe('refused')
    expect(await readFile(`${f.games}/psx/gamelist.xml`, 'utf8')).toBe(before)
  })

  it('finds nothing when the copies are different games', async () => {
    f = await makeCard('same title card 3')
    await mkdir(`${f.games}/psx`, { recursive: true })
    await put(f.games, 'psx/Marble Quest.cue', 'FILE "a.bin" BINARY\r\n')
    await put(f.games, 'psx/Sky Saga.cue', 'FILE "b.bin" BINARY\r\n')
    expect(await findSameTitles(f.drive)).toEqual([])
  })
})
