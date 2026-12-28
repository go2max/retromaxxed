import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { listChanges } from '../src/core/changes'
import type { Drive } from '../src/core/types'
import { tool } from '../src/main/tools/mac-leftovers'
import type { ToolContext } from '../src/core/tool-types'

/** The Mac marker, then some extra details. */
const APPLE = Buffer.from([0x00, 0x05, 0x16, 0x07, 0x00, 0x02, 0x00, 0x00, 0x41, 0x42, 0x43])

let root: string
let games: string
let drive: Drive

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-mac-tool-'))
  games = join(root, 'EASYROMS')
  await mkdir(join(games, 'snes'), { recursive: true })
  drive = {
    id: 'tool-card',
    name: 'Tool card',
    size: 32_000_000_000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'exFAT', size: 32_000_000_000, mountPath: games }]
  }
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

/** A context that runs the change straight away and keeps no record: enough to call the actions directly. */
function context(): ToolContext {
  return {
    drive,
    vault: root,
    signal: new AbortController().signal,
    progress: () => {},
    change: (task: () => Promise<unknown>) => task(),
    record: async () => {},
    askSave: async () => null,
    askOpen: async () => []
  } as unknown as ToolContext
}

describe('the Mac leftover tool', () => {
  it('sets aside the first group of 2,000 and says how many are left', async () => {
    for (let i = 0; i < 2001; i++) await writeFile(join(games, 'snes', `._Game ${i}.sfc`), APPLE)
    const ctx = context()
    await tool.actions.look!(ctx, {})
    const preview = (await tool.actions.preview!(ctx, {})) as { planId: string; files: number; left: number }
    expect(preview.planId).toEqual(expect.any(String))
    expect(preview.files).toBe(2000)
    expect(preview.left).toBe(1)
  }, 120_000)

  it('checks each file again at the moment of moving, and leaves out one that changed after the preview', async () => {
    await writeFile(join(games, 'snes', '._One.sfc'), APPLE)
    await writeFile(join(games, 'snes', '._Two.sfc'), APPLE)
    const ctx = context()
    await tool.actions.look!(ctx, {})
    const preview = (await tool.actions.preview!(ctx, {})) as { planId: string; files: number }
    expect(preview.files).toBe(2)
    await writeFile(join(games, 'snes', '._Two.sfc'), 'a real game now, no marker')

    const outcome = (await tool.actions.move!(ctx, { planId: preview.planId })) as { status: string; files: number }
    expect(outcome).toMatchObject({ status: 'done', files: 1 })
    expect(await readFile(join(games, 'snes', '._Two.sfc'), 'utf8')).toBe('a real game now, no marker')
    expect((await listChanges(drive))[0]).toMatchObject({ files: 1, state: 'done' })
  })

  it('refuses a plan id it did not give out, and a plan used twice', async () => {
    await writeFile(join(games, 'snes', '._One.sfc'), APPLE)
    const ctx = context()
    await tool.actions.look!(ctx, {})
    await expect(tool.actions.move!(ctx, { planId: '../../etc' })).rejects.toThrow('Preview again first')
    const preview = (await tool.actions.preview!(ctx, {})) as { planId: string }
    await tool.actions.move!(ctx, { planId: preview.planId })
    await expect(tool.actions.move!(ctx, { planId: preview.planId })).rejects.toThrow('Preview again first')
  })
})
