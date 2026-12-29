/**
 * Known problems: the List of Patches (data/patches.json), read with the strict reader. Reads only. The screen can
 * open a tool or show a list of steps; it never changes the card from this tool. "idea" entries are for reading only.
 */
import rawPatches from '../../../data/patches.json'
import { findEntries, readPatchList, type PatchEntry } from '../../core/patches-list'
import { scanPs1 } from '../../core/ps1-cards'
import { checkDrive } from '../../core/safety'
import type { MainTool, ToolContext } from '../../core/tool-types'

const list = readPatchList(JSON.stringify(rawPatches))
const MAX_TYPED = 200

function plain(entry: PatchEntry) {
  return {
    id: entry.id,
    title: entry.title,
    seen: entry.seen,
    cause: entry.cause,
    proof: entry.proof,
    system: entry.system,
    emulator: entry.emulator,
    change: entry.change,
    check: entry.check,
    undo: entry.undo,
    state: entry.state,
    readOnly: entry.readOnly,
    sources: entry.sources
  }
}

export const tool: MainTool = {
  id: 'known-problems',
  actions: {
    /** Every entry in the list, and how many were refused. */
    async list() {
      return { entries: list.entries.map(plain), refused: list.refused.length }
    },

    /** Entries that match words typed from a screen. The words are checked for length first. */
    async search(_context: ToolContext, args: unknown) {
      const text = typeof args === 'object' && args !== null ? (args as { text?: unknown }).text : undefined
      if (typeof text !== 'string' || text.length > MAX_TYPED) return { entries: [] }
      return { entries: findEntries(list.entries, text).map(plain) }
    },

    /** The entries that fit this card, from what the card's scan found. Reads only. */
    async fits(context: ToolContext) {
      if (!checkDrive(context.drive).ok) return { ids: [] }
      const scan = await scanPs1(context.drive)
      const ids = new Set<string>()
      if (scan.ok && scan.games.some((g) => g.disc && (g.disc.verdict === 'likely-menu' || g.disc.verdict === 'wont-start'))) ids.add('ps1-memory-card-screen')
      if (scan.ok && scan.notes.some((n) => /Mac leftover/i.test(n)) || scan.games.some((g) => g.notes.some((n) => /Mac leftover/i.test(n)))) ids.add('mac-hidden-files')
      return { ids: [...ids] }
    }
  }
}
