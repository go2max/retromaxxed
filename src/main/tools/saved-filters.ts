import { randomBytes } from 'node:crypto'
import { app } from 'electron'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { cleanSpec } from '../../core/game-filter'
import { cleanSavedName, MAX_SAVED, parseSaved, serialiseSaved, type SavedFilter } from '../../core/saved-filters'
import type { MainTool, ToolContext } from '../../core/tool-types'

/*
 * Saved Games filters (issue #168). Kept on this computer in the app's data folder, not on the card. A file that
 * can't be read is renamed aside (never deleted) and the list starts empty. The window sends a name, an id or a
 * filter; each is checked here. The window never receives the file's path.
 */

const FILE = 'game-filters.json'
const ID = /^[0-9a-f]{16}$/

function fileName(): string {
  return `${app.getPath('userData')}/${FILE}`
}

class BadArguments extends Error {}

function fields(args: unknown): Record<string, unknown> {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) throw new BadArguments()
  return args as Record<string, unknown>
}

interface Loaded {
  list: SavedFilter[]
  /** True when a damaged file was found and set aside. */
  setAside: boolean
}

async function load(): Promise<Loaded> {
  let text: string
  try {
    text = await readFile(fileName(), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { list: [], setAside: false }
    throw error
  }
  const parsed = parseSaved(text)
  if (parsed.ok) return { list: parsed.list, setAside: false }
  await rename(fileName(), `${app.getPath('userData')}/game-filters-set-aside-${Date.now()}.json`)
  return { list: [], setAside: true }
}

async function store(list: SavedFilter[]): Promise<void> {
  const target = fileName()
  const temp = `${target}.${randomBytes(4).toString('hex')}.tmp`
  await writeFile(temp, serialiseSaved(list), 'utf8')
  await rename(temp, target)
}

function outcome(loaded: Loaded, extra: Record<string, unknown> = {}) {
  return { ok: true as const, list: loaded.list, setAside: loaded.setAside, ...extra }
}

export const tool: MainTool = {
  id: 'saved-filters',
  actions: {
    async list(_context: ToolContext) {
      return outcome(await load())
    },

    async save(_context: ToolContext, args: unknown) {
      const a = fields(args)
      const name = cleanSavedName(a.name)
      if (!name.ok) return { ok: false as const, reason: name.reason }
      const spec = cleanSpec(a.spec)
      if (!spec.ok) return { ok: false as const, reason: spec.reason }
      const loaded = await load()
      if (loaded.list.length >= MAX_SAVED) return { ok: false as const, reason: `Keep up to ${MAX_SAVED} saved filters. Delete one first.` }
      const id = randomBytes(8).toString('hex')
      const list = [...loaded.list, { id, name: name.name, spec: spec.spec }]
      await store(list)
      return outcome({ list, setAside: loaded.setAside })
    },

    async rename(_context: ToolContext, args: unknown) {
      const a = fields(args)
      if (typeof a.id !== 'string' || !ID.test(a.id)) throw new BadArguments()
      const name = cleanSavedName(a.name)
      if (!name.ok) return { ok: false as const, reason: name.reason }
      const loaded = await load()
      if (!loaded.list.some((f) => f.id === a.id)) return { ok: false as const, reason: 'That filter is gone.' }
      const list = loaded.list.map((f) => (f.id === a.id ? { ...f, name: name.name } : f))
      await store(list)
      return outcome({ list, setAside: loaded.setAside })
    },

    async remove(_context: ToolContext, args: unknown) {
      const a = fields(args)
      if (typeof a.id !== 'string' || !ID.test(a.id)) throw new BadArguments()
      const loaded = await load()
      if (!loaded.list.some((f) => f.id === a.id)) return { ok: false as const, reason: 'That filter is gone.' }
      const list = loaded.list.filter((f) => f.id !== a.id)
      await store(list)
      return outcome({ list, setAside: loaded.setAside })
    }
  }
}
