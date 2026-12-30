import { readdir, readFile, mkdir, utimes } from 'node:fs/promises'
import { sweepCard } from '../src/core/card-sweep'
import { afterEach, describe, expect, it, vi } from 'vitest'

// Injected failures at the change boundary: the rename calls numbered in `failRename` fail, and `failUndo` makes the way back fail.
const inject = vi.hoisted(() => ({ calls: 0, failRename: new Set<number>(), failUndo: false }))
vi.mock('../src/core/changes', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/core/changes')>()
  return {
    ...real,
    applyRename: (...args: Parameters<typeof real.applyRename>) => {
      inject.calls += 1
      if (inject.failRename.has(inject.calls)) return Promise.resolve({ status: 'failed' as const, reason: 'other' as const })
      return real.applyRename(...args)
    },
    undoChange: (...args: Parameters<typeof real.undoChange>) =>
      inject.failUndo ? Promise.resolve({ status: 'failed' as const, reason: 'other' as const }) : real.undoChange(...args)
  }
})

import { listChanges, undoChange } from '../src/core/changes'
import { makeEmptyCard } from '../src/core/ps1-card'
import { scanPs1 } from '../src/core/ps1-cards'
import { readSaves } from '../src/core/save-list'
import { tool } from '../src/main/tools/ps1-cards'
import type { ToolContext } from '../src/core/tool-types'
import { cleanup, makeCard, put, type CardFixture } from './saves-helpers'

let f: CardFixture | null = null
afterEach(async () => {
  if (f) await cleanup(f.root)
  f = null
  inject.calls = 0
  inject.failRename = new Set()
  inject.failUndo = false
})

async function card(): Promise<CardFixture> {
  f = await makeCard('half card')
  await mkdir(`${f.games}/psx`, { recursive: true })
  return f
}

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

const act = (name: string, context: ToolContext, args: unknown) => tool.actions[name]!(context, args) as Promise<Record<string, unknown>>

describe('a memory card left half renamed', () => {
  it('is named first with Put it back, and back to its real name with Undo', async () => {
    const c = await card()
    const bytes = makeEmptyCard()
    await put(c.games, 'psx/Bad.mcr.rk3326-tmp', bytes)
    const context = contextFor(c.drive)

    const look = await act('scan', context, {})
    const half = look.halfRenamed as { from: string; to: string; taken: boolean; label: string }[]
    expect(half).toHaveLength(1)
    expect(half[0]).toMatchObject({ from: 'Bad.mcr.rk3326-tmp', to: 'Bad.mcr', taken: false })
    expect(half[0]!.label).toMatch(/^A memory card was left half renamed: Bad\.mcr\.rk3326-tmp\./)
    // Not a card in the list, and not a fix with another name.
    expect((look.cards as unknown[])).toHaveLength(0)
    expect((look.fixes as { key: string }[]).map((x) => x.key)).toContain('put-back:Bad.mcr.rk3326-tmp')

    const applied = await act('apply', context, { key: 'put-back:Bad.mcr.rk3326-tmp' })
    expect(applied.status).toBe('done')
    expect((await readdir(`${c.games}/psx`)).sort()).toEqual(['Bad.mcr'])
    expect((await readFile(`${c.games}/psx/Bad.mcr`)).equals(bytes)).toBe(true)

    const change = (await listChanges(c.drive)).find((x) => x.state === 'done')
    expect((await undoChange(c.drive, change!.id)).status).toBe('done')
    expect((await readdir(`${c.games}/psx`)).sort()).toEqual(['Bad.mcr.rk3326-tmp'])
  })

  it('when the real name is taken, both are shown and nothing is changed', async () => {
    const c = await card()
    await put(c.games, 'psx/Bad.mcr.rk3326-tmp', makeEmptyCard())
    await put(c.games, 'psx/Bad.mcr', makeEmptyCard())
    const context = contextFor(c.drive)
    const look = await act('scan', context, {})
    const half = look.halfRenamed as { taken: boolean; label: string }[]
    expect(half[0]!.taken).toBe(true)
    expect(half[0]!.label).toMatch(/The name Bad\.mcr is taken, so nothing was changed/)
    expect((look.fixes as { key: string }[]).some((x) => x.key.startsWith('put-back:'))).toBe(false)
    const applied = await act('apply', context, { key: 'put-back:Bad.mcr.rk3326-tmp' })
    expect(applied.status).toBe('refused')
    expect((await readdir(`${c.games}/psx`)).sort()).toEqual(['Bad.mcr', 'Bad.mcr.rk3326-tmp'])
  })

  it('a failed put-back says so in a sentence and changes nothing', async () => {
    const c = await card()
    const bytes = makeEmptyCard()
    await put(c.games, 'psx/Bad.mcr.rk3326-tmp', bytes)
    inject.failRename.add(inject.calls + 1)
    const applied = await act('apply', contextFor(c.drive), { key: 'put-back:Bad.mcr.rk3326-tmp' })
    expect(applied).toMatchObject({ status: 'failed' })
    expect(String(applied.reason)).toBe('The memory card was not put back to Bad.mcr. Nothing was changed.')
    expect((await readFile(`${c.games}/psx/Bad.mcr.rk3326-tmp`)).equals(bytes)).toBe(true)
  })

  it('a rename whose second step fails, and whose way back also fails, leaves the leftover named with Put it back', async () => {
    const c = await card()
    await put(c.games, 'psx/Named.cue', 'FILE "Named.bin" BINARY\r\n')
    await put(c.games, 'psx/named.mcr', makeEmptyCard())
    const context = contextFor(c.drive)
    // Step one (the call after the next one) succeeds; step two fails; the undo fails too.
    inject.failRename.add(inject.calls + 2)
    inject.failUndo = true
    const applied = await act('apply', context, { key: 'rename-card:named.mcr' })
    expect(applied.status).toBe('failed')
    expect(String(applied.reason)).toMatch(/^A memory card was left half renamed: named\.mcr\.rk3326-tmp\. Its real name is named\.mcr\./)
    expect((await readdir(`${c.games}/psx`)).sort()).toEqual(['Named.cue', 'named.mcr.rk3326-tmp'])

    // The next look names it, and Put it back is offered.
    inject.failUndo = false
    const look = await act('scan', context, {})
    expect((look.halfRenamed as { from: string }[]).map((h) => h.from)).toEqual(['named.mcr.rk3326-tmp'])
    expect((look.fixes as { key: string }[]).map((x) => x.key)).toContain('put-back:named.mcr.rk3326-tmp')
  })

  it('a rename whose second step fails and whose way back works says the card was not renamed', async () => {
    const c = await card()
    await put(c.games, 'psx/Named.cue', 'FILE "Named.bin" BINARY\r\n')
    await put(c.games, 'psx/named.mcr', makeEmptyCard())
    inject.failRename.add(inject.calls + 2)
    const applied = await act('apply', contextFor(c.drive), { key: 'rename-card:named.mcr' })
    expect(applied.reason).toBe('The memory card was not renamed. Nothing was changed.')
    expect((await readdir(`${c.games}/psx`)).sort()).toEqual(['Named.cue', 'named.mcr'])
  })

  it('is not counted as a save and is kept by the save list', async () => {
    const c = await card()
    await put(c.games, 'psx/Bad.mcr.rk3326-tmp', makeEmptyCard())
    const listing = await readSaves(c.drive)
    expect(listing.saves.some((s) => s.files.some((x) => x.rel.includes('rk3326-tmp')))).toBe(false)
    const scan = await scanPs1(c.drive)
    expect(scan.cards).toHaveLength(0)
  })

  it('the leftover sweep never removes it, even an hour later, while a real unfinished temp file is removed', async () => {
    const c = await card()
    const old = new Date(Date.now() - 3 * 60 * 60 * 1000)
    await put(c.games, 'psx/Bad.mcr.rk3326-tmp', makeEmptyCard())
    await utimes(`${c.games}/psx/Bad.mcr.rk3326-tmp`, old, old)
    await put(c.games, 'psx/.Other.abc123.rk3326-tmp', 'half written')
    await utimes(`${c.games}/psx/.Other.abc123.rk3326-tmp`, old, old)
    await sweepCard(c.drive, { now: Date.now() })
    const left = (await readdir(`${c.games}/psx`)).sort()
    expect(left).toContain('Bad.mcr.rk3326-tmp')
    expect(left).not.toContain('.Other.abc123.rk3326-tmp')
  })
})
