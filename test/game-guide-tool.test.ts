import { mkdtemp, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { tool } from '../src/main/tools/game-guide'
import type { ToolContext } from '../src/core/tool-types'
import { makeSampleCard } from '../src/core/sample'
import type { Drive } from '../src/core/types'

let root: string
let card: Drive

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-guide-'))
  card = await makeSampleCard(join(root, 'card'))
})

afterEach(() => rm(root, { recursive: true, force: true }))

/** The context pieces the load action uses. Anything it did not need would throw, so the test would show it. */
function contextFor(drive: Drive): ToolContext {
  return {
    drive,
    vault: join(root, 'vault'),
    signal: new AbortController().signal,
    progress: () => {},
    change: async () => {
      throw new Error('the guide must not change the card')
    },
    record: async () => {
      throw new Error('the guide must not write to the ledger')
    },
    askSave: async () => null,
    askOpen: async () => []
  }
}

async function listing(dir: string): Promise<string[]> {
  const out: string[] = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    out.push(path + (entry.isDirectory() ? '/' : ':' + (await stat(path)).size))
    if (entry.isDirectory()) out.push(...(await listing(path)))
  }
  return out.sort()
}

describe('the How well do my games run? window action', () => {
  it('lists the card games as not tested when the guide is empty, and sends no paths', async () => {
    const before = await listing(join(root, 'card'))
    const result = await tool.actions.load!(contextFor(card), undefined)
    const after = await listing(join(root, 'card'))
    expect(after).toEqual(before)

    const value = result as { gameCount: number; withResults: number; entryCount: number; consoles: { games: { matched: string; results: unknown[] }[] }[]; notes: string[] }
    expect(value.gameCount).toBeGreaterThan(0)
    expect(value.withResults).toBe(0)
    expect(value.entryCount).toBe(0)
    const all = value.consoles.flatMap((c) => c.games)
    expect(all).toHaveLength(value.gameCount)
    expect(all.every((g) => g.matched === 'none' && g.results.length === 0)).toBe(true)
    expect(JSON.stringify(result)).not.toContain(root)
  })

  it('ignores anything the window sends, and takes no path from it', async () => {
    const a = await tool.actions.load!(contextFor(card), undefined)
    const b = await tool.actions.load!(contextFor(card), { path: '/elsewhere/list.txt', folder: '..' })
    expect(b).toEqual(a)
  })
})
