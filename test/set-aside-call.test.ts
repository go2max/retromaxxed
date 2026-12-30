import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { undoGroup } from '../src/core/changes'
import { tool } from '../src/main/tools/duplicate-copies'
import type { ToolContext } from '../src/core/tool-types'
import type { Drive } from '../src/core/types'

/*
 * The duplicates page's call: the window sends the ticked copies, the main process plans only those, and the change
 * refuses any list that is not the one previewed. Runs on a real folder that stands in for the card.
 */

const EU = 'gb/Tetra (Europe).gb'
const USA = 'gb/Tetra (USA).gb'
const JAPAN = 'gb/Tetra (Japan).gb'

describe('the set-aside call with its save', () => {
  let root: string
  let games: string
  let drive: Drive
  let context: ToolContext

  async function put(rel: string, bytes: Buffer | string): Promise<void> {
    const abs = join(games, ...rel.split('/'))
    await mkdir(join(abs, '..'), { recursive: true })
    await writeFile(abs, bytes)
    await utimes(abs, 1_600_000_000, 1_600_000_000)
  }

  async function gbFiles(): Promise<string[]> {
    return (await readdir(join(games, 'gb'))).sort()
  }

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'set-aside-call-'))
    games = join(root, 'EASYROMS')
    await mkdir(games, { recursive: true })
    drive = {
      id: 'call-card',
      name: 'Call card',
      size: 32_000_000_000,
      bus: 'usb',
      removable: true,
      system: false,
      partitions: [{ label: 'EASYROMS', filesystem: 'exFAT', size: 32_000_000_000, mountPath: games }]
    }
    await put('gb/Tetra (Europe).gb', 'europe rom')
    await put('gb/Tetra (USA).gb', 'usa rom')
    await put('gb/Tetra (USA).sav', Buffer.alloc(8192, 1))
    await put('gb/Tetra (Japan).gb', 'japan rom')
    await put('gb/Tetra (Japan).sav', Buffer.alloc(8192, 2))
    context = {
      drive,
      vault: root,
      signal: new AbortController().signal,
      progress: () => undefined,
      change: async <T>(task: () => Promise<T>) => task(),
      record: async () => undefined,
      askSave: async () => null,
      askOpen: async () => []
    } as unknown as ToolContext
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('plans and moves only the ticked copy, and leaves the other set-aside copy where it is', async () => {
    const before = await gbFiles()
    const lines = (await tool.actions!.saveLines!(context, { groups: [{ keptId: EU, setAsideIds: [USA] }] })) as {
      groups: { kind: string; token?: string; moves?: { from: string; to: string }[] }[]
    }
    const line = lines.groups[0]!
    expect(line.kind).toBe('move')
    expect(line.moves).toEqual([{ from: 'Tetra (USA).sav', to: 'Tetra (Europe).sav' }])

    expect(await tool.actions!.applySet!(context, { token: line.token, setAsideIds: [USA] })).toMatchObject({ ok: true })
    const after = await gbFiles()
    expect(after).toEqual(['Tetra (Europe).gb', 'Tetra (Europe).sav', 'Tetra (Japan).gb', 'Tetra (Japan).sav'])
    expect(before).not.toEqual(after)
  })

  it('refuses a list that holds the kept copy', async () => {
    const lines = (await tool.actions!.saveLines!(context, { groups: [{ keptId: EU, setAsideIds: [USA, EU] }] })) as {
      groups: { kind: string }[]
    }
    expect(lines.groups[0]!.kind).toBe('none')
  })

  it('refuses to apply a preview when the list sent is not the list previewed, and moves nothing', async () => {
    const before = await gbFiles()
    const lines = (await tool.actions!.saveLines!(context, { groups: [{ keptId: EU, setAsideIds: [USA] }] })) as {
      groups: { token?: string }[]
    }
    const reply = (await tool.actions!.applySet!(context, { token: lines.groups[0]!.token, setAsideIds: [USA, JAPAN] })) as { ok: boolean }
    expect(reply.ok).toBe(false)
    expect(await gbFiles()).toEqual(before)
  })

  it('undoes the set-aside and the moved save as one, byte for byte, with the card lists', async () => {
    await put('gb/gamelist.xml', '<gameList>\n  <game><path>./Tetra (USA).gb</path></game>\n</gameList>\n')
    const outside = async () => {
      const out = new Map<string, string>()
      for (const name of await readdir(join(games, 'gb'))) out.set(name, (await readFile(join(games, 'gb', name))).toString('hex'))
      return out
    }
    const before = await outside()
    const lines = (await tool.actions!.saveLines!(context, { groups: [{ keptId: EU, setAsideIds: [USA] }] })) as {
      groups: { token?: string }[]
    }
    const applied = (await tool.actions!.applySet!(context, { token: lines.groups[0]!.token, setAsideIds: [USA] })) as { ok: boolean; groupId?: string }
    expect(applied.ok).toBe(true)
    expect(await outside()).not.toEqual(before)

    expect(await undoGroup(drive, applied.groupId!)).toMatchObject({ status: 'done' })
    expect(await outside()).toEqual(before)
  })
})
