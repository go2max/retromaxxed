import { readFile, readdir } from 'node:fs/promises'
import { afterEach, describe, expect, it } from 'vitest'
import { listChanges, undoChange } from '../src/core/changes'
import { makeEmptyCard, FRAME_BYTES } from '../src/core/ps1-card'
import { tool } from '../src/main/tools/ps1-cards'
import type { ToolContext } from '../src/core/tool-types'
import { cleanup, makeCard, put, type CardFixture } from './saves-helpers'
import { makeDisc } from './ps1-fixtures'
import { mkdir } from 'node:fs/promises'

// The tool's apply goes through the card's own change code: the old copy is kept and Undo gives back the same bytes.

let f: CardFixture | null = null
afterEach(async () => {
  if (f) await cleanup(f.root)
  f = null
})

function contextFor(drive: CardFixture['drive']): ToolContext {
  return {
    drive,
    vault: f!.vault,
    signal: new AbortController().signal,
    progress: () => {},
    change: async (task) => task(),
    record: async () => {},
    askSave: async () => null,
    askOpen: async () => []
  }
}

async function act(name: string, context: ToolContext, args: unknown) {
  return tool.actions[name]!(context, args)
}

describe('PS1 fixes through the tool, with Undo', () => {
  it('repairs a card, keeps every save byte, and Undo gives back the same file', async () => {
    f = await makeCard('tool card')
    await mkdir(`${f.games}/psx`, { recursive: true })
    const card = makeEmptyCard()
    card.fill(0x33, 8192, 8192 * 2)
    card.writeUInt8((card[FRAME_BYTES + 127] ?? 0) ^ 0x21, FRAME_BYTES + 127)
    await put(f.games, 'psx/Bad.mcr', card)
    const before = await readFile(`${f.games}/psx/Bad.mcr`)
    const context = contextFor(f.drive)
    const preview = (await act('preview', context, { key: 'card-repair:Bad.mcr' })) as { ok: boolean }
    expect(preview.ok).toBe(true)
    const applied = (await act('apply', context, { key: 'card-repair:Bad.mcr' })) as { status: string }
    expect(applied.status).toBe('done')
    const after = await readFile(`${f.games}/psx/Bad.mcr`)
    expect(after.length).toBe(before.length)
    const changed: number[] = []
    for (let i = 0; i < before.length; i++) if (after[i] !== before[i]) changed.push(i)
    expect(changed).toEqual([FRAME_BYTES + 127])
    const changes = await listChanges(f.drive)
    const change = changes.find((c) => c.state === 'done')
    expect(change).toBeDefined()
    const undone = await undoChange(f.drive, change!.id)
    expect(undone.status).toBe('done')
    expect((await readFile(`${f.games}/psx/Bad.mcr`)).equals(before)).toBe(true)
  })

  it('changes only the capitals of a card name through a temporary name, and Undo puts the old name back', async () => {
    f = await makeCard('tool card 2')
    await mkdir(`${f.games}/psx`, { recursive: true })
    await put(f.games, 'psx/Named.cue', 'FILE "Named.bin" BINARY\r\n')
    await put(f.games, 'psx/named.mcr', makeEmptyCard())
    const context = contextFor(f.drive)
    const applied = (await act('apply', context, { key: 'rename-card:named.mcr' })) as { status: string }
    expect(applied.status).toBe('done')
    const names = (await readdir(`${f.games}/psx`)).sort()
    expect(names).toEqual(['Named.cue', 'Named.mcr'])
    const changes = (await listChanges(f.drive)).filter((c) => c.state === 'done')
    expect(changes).toHaveLength(2)
    for (const c of changes) expect((await undoChange(f.drive, c.id)).status).toBe('done')
    expect((await readdir(`${f.games}/psx`)).sort()).toEqual(['Named.cue', 'named.mcr'])
  })

  it('fixes the capitals in a sheet, changes only the name, and Undo gives back the same sheet', async () => {
    f = await makeCard('tool card 3')
    await mkdir(`${f.games}/psx`, { recursive: true })
    const sheet = 'FILE "case.bin" BINARY\r\n  TRACK 01 MODE2/2352\r\n    INDEX 01 00:00:00\r\n'
    await put(f.games, 'psx/Case.cue', sheet)
    await put(f.games, 'psx/Case.Bin', makeDisc())
    const context = contextFor(f.drive)
    const applied = (await act('apply', context, { key: 'cue-names:Case.cue' })) as { status: string }
    expect(applied.status).toBe('done')
    expect((await readFile(`${f.games}/psx/Case.cue`, 'latin1'))).toBe(sheet.replace('case.bin', 'Case.Bin'))
    const change = (await listChanges(f.drive)).find((c) => c.state === 'done')!
    expect((await undoChange(f.drive, change.id)).status).toBe('done')
    expect((await readFile(`${f.games}/psx/Case.cue`, 'latin1'))).toBe(sheet)
  })

  it('refuses a key that the card no longer has, and a key that is not a fix key', async () => {
    f = await makeCard('tool card 4')
    await mkdir(`${f.games}/psx`, { recursive: true })
    const context = contextFor(f.drive)
    expect(((await act('apply', context, { key: 'card-repair:Gone.mcr' })) as { status: string }).status).toBe('refused')
    expect(((await act('apply', context, { key: '../../etc:passwd' })) as { status: string }).status).toBe('refused')
    expect(((await act('apply', context, { key: 42 })) as { status: string }).status).toBe('refused')
  })
})
