import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { tool } from '../src/main/tools/game-filter'
import type { ToolContext } from '../src/core/tool-types'
import type { Drive } from '../src/core/types'

/*
 * The Games filter tool as the window sees it: only ids, counts and short values come back. Descriptions and
 * folder paths never do.
 */

/** Calls one action of the tool. The tool's actions are always set, so the lookup is checked here once. */
const act = (name: string, c: ToolContext, args: unknown): Promise<unknown> => {
  const run = tool.actions[name]
  if (!run) throw new Error(`no action ${name}`)
  return run(c, args) as Promise<unknown>
}

let root: string
let games: string
let drive: Drive

const LIST = `<?xml version="1.0"?>
<gameList>
  <game>
    <path>./Tom &amp; Jerry (USA).sfc</path>
    <name>Tom &amp; Jerry</name>
    <genre>Action</genre>
    <desc>SECRET-DESCRIPTION-TEXT</desc>
    <rating>0.7</rating>
  </game>
</gameList>
`

function context(d: Drive = drive, signal = new AbortController().signal): ToolContext {
  return {
    drive: d,
    vault: root,
    signal,
    progress: () => {},
    change: async <T>(task: () => Promise<T>) => task(),
    record: async () => {},
    askSave: async () => null,
    askOpen: async () => []
  } as unknown as ToolContext
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-filter-tool-'))
  games = join(root, 'EASYROMS')
  await mkdir(join(games, 'snes'), { recursive: true })
  await mkdir(join(games, 'gb'), { recursive: true })
  await writeFile(join(games, 'snes', 'Tom & Jerry (USA).sfc'), 'x')
  await writeFile(join(games, 'snes', 'Plain.sfc'), 'x')
  await writeFile(join(games, 'gb', 'Tetris (Europe).gb'), 'x')
  await writeFile(join(games, 'snes', 'gamelist.xml'), LIST)
  await writeFile(join(games, 'gb', 'gamelist.xml'), '<gameList><game>')
  drive = {
    id: 'tool-card',
    name: 'Tool card',
    size: 8_000_000_000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'exFAT', size: 8_000_000_000, mountPath: games }]
  }
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('the Games filter tool', () => {
  it('match before read asks for a read', async () => {
    const r = await act('match', context({ ...drive, id: 'never-read' }), { spec: {} })
    expect(r).toEqual({ status: 'needs-read' })
  })

  it('read answers with short values only: no description text, no folder paths', async () => {
    const r = (await act('read', context(), {})) as { status: string; damaged: { folder: string }[] }
    expect(r.status).toBe('ready')
    const text = JSON.stringify(r)
    expect(text).not.toContain('SECRET-DESCRIPTION-TEXT')
    expect(text).not.toContain(root)
    expect(r.damaged.map((d) => d.folder)).toEqual(['gb'])
  })

  it('match returns ids, labels and a hint, never details', async () => {
    await act('read', context(), {})
    const r = (await act('match', context(), { spec: { genres: ['Action'] } })) as {
      status: string
      ids: string[]
      criteria: { label: string }[]
    }
    expect(r.status).toBe('ready')
    expect(r.ids).toEqual(['snes/Tom & Jerry (USA).sfc'])
    expect(r.criteria).toEqual([{ key: 'genres', label: 'Style: Action' }])
    expect(JSON.stringify(r)).not.toContain('SECRET-DESCRIPTION-TEXT')
  })

  it('a filter with no match names the filter to loosen, with the count it would find', async () => {
    await act('read', context(), {})
    // Tom & Jerry is Action, but its year is missing, so "from 1990" finds nothing.
    const r = (await act('match', context(), { spec: { genres: ['Action'], yearFrom: 1990 } })) as {
      ids: string[]
      hint: { key: string; label: string; count: number } | null
    }
    expect(r.ids).toEqual([])
    expect(r.hint).toEqual({ key: 'year', label: 'Year: from 1990', count: 1 })
  })

  it('no hint when no single filter removal finds anything', async () => {
    await act('read', context(), {})
    const r = (await act('match', context(), { spec: { genres: ['Puzzle'], yearFrom: 1990 } })) as { hint: unknown }
    expect(r.hint).toBeNull()
  })

  it('an unreadable or odd choice from the window is refused, not guessed', async () => {
    await act('read', context(), {})
    const r = await act('match', context(), { spec: { yearFrom: 2000, yearTo: 1990 } })
    expect(r).toMatchObject({ status: 'refused' })
    expect(await act('match', context(), { spec: { path: '/etc/passwd' } })).toMatchObject({ status: 'refused' })
  })

  it('a gamelist.xml changed after reading is stale, and the reading is dropped', async () => {
    await act('read', context(), {})
    const path = join(games, 'snes', 'gamelist.xml')
    await writeFile(path, LIST.replace('Action', 'Puzzle'))
    const later = new Date(Date.now() + 60_000)
    await utimes(path, later, later)
    expect(await act('match', context(), { spec: {} })).toEqual({ status: 'stale' })
    expect(await act('match', context(), { spec: {} })).toEqual({ status: 'needs-read' })
  })

  it('a read that is cancelled gives nothing', async () => {
    const controller = new AbortController()
    controller.abort()
    expect(await act('read', context(drive, controller.signal), {})).toEqual({ status: 'cancelled' })
  })
})
