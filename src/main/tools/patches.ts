import { randomBytes } from 'node:crypto'
import { applyStreamedFiles } from '../../core/changes'
import { PatchError } from '../../core/patch'
import { copyStem, planCardCopy, preparePatch, type PreparedPatch } from '../../core/patches'
import { readLibrary } from '../../core/library'
import { checkDrive } from '../../core/safety'
import { gamesPartitions } from '../../core/scan'
import { join } from 'node:path'
import { ToolBusyError, type MainTool, type ToolContext } from '../../core/tool-types'

/*
 * Makes a patched copy of a game on the card, beside the game. The window sends a game id from the card's list and
 * a name. The patch file is picked on this computer; its path stays here. Nothing the window sends is a path.
 */

const PATCH_TYPES = ['ips', 'bps', 'ups', 'xdelta', 'xd3', 'vcdiff', 'delta', '*']
const MAX_KEPT = 20
/** Checked pairs are kept here, by id, until they are saved or pushed out by newer ones. */
const kept = new Map<string, { prepared: PreparedPatch; gameId: string; consoleName: string; driveId: string }>()

function keep(entry: { prepared: PreparedPatch; gameId: string; consoleName: string; driveId: string }): string {
  const id = randomBytes(8).toString('hex')
  kept.set(id, entry)
  if (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value!)
  return id
}

function problem(text: string) {
  return { problem: text }
}

/** The one games folder on the card, or null when there isn't exactly one. */
function singleGamesRoot(context: ToolContext): string | null {
  const partitions = gamesPartitions(context.drive)
  return partitions.length === 1 ? (partitions[0]!.mountPath ?? null) : null
}

/** A game id from the window, checked against a fresh list of the card's games. Null when it isn't on the card. */
async function findGame(context: ToolContext, gameId: unknown) {
  if (typeof gameId !== 'string' || gameId.length === 0 || gameId.length > 1000) return null
  const library = await readLibrary(context.drive)
  return library.games.find((g) => g.id === gameId) ?? null
}

export const tool: MainTool = {
  id: 'patches',
  actions: {
    /** Lists the card's games for the picker. Reads only. */
    async load(context) {
      const safety = checkDrive(context.drive)
      if (!safety.ok) return problem(safety.reason)
      const library = await readLibrary(context.drive)
      return {
        games: library.games.map((g) => ({ id: g.id, title: g.title, file: g.fileName, console: g.consoleName, bytes: g.bytes })),
        notes: library.notes
      }
    },

    /** Asks for a patch file for a game on the card, then checks both. Writes nothing. */
    async choose(context, args) {
      const safety = checkDrive(context.drive)
      if (!safety.ok) return problem(safety.reason)
      const gameId = typeof args === 'object' && args !== null ? (args as { gameId?: unknown }).gameId : undefined
      const game = await findGame(context, gameId)
      if (!game) return problem('Choose the game again. It is not on the card any more.')
      const root = singleGamesRoot(context)
      if (!root) return problem('Patches can only be made when the card has one games partition.')
      const [patchPath] = await context.askOpen(PATCH_TYPES)
      if (!patchPath) return { cancelled: true }
      try {
        const gamePath = join(root, ...game.id.split('/'))
        const prepared = await preparePatch(gamePath, patchPath)
        return { id: keep({ prepared, gameId: game.id, consoleName: game.consoleName, driveId: context.drive.id }), preview: prepared.preview }
      } catch (error) {
        if (error instanceof PatchError) return problem(error.message)
        return problem("Those files couldn't be checked. Nothing was changed.")
      }
    },

    /** Writes the checked copy as a new file beside the game. Only an id from `choose` and a name are accepted. */
    async save(context, args) {
      const safety = checkDrive(context.drive)
      if (!safety.ok) return problem(safety.reason)
      const value = (typeof args === 'object' && args !== null ? args : {}) as { id?: unknown; name?: unknown }
      const entry = typeof value.id === 'string' ? kept.get(value.id) : undefined
      if (!entry || entry.driveId !== context.drive.id) return problem('Choose the game and the patch again.')
      if (context.signal.aborted) return { cancelled: true }
      const { prepared, gameId, consoleName } = entry
      const stem = copyStem(prepared.preview.game, value.name, prepared.preview.suggestedName)
      if (!stem.ok) return problem(stem.reason)
      try {
        const copy = await planCardCopy(context.drive, prepared, gameId, stem.stem)
        kept.delete(value.id as string)
        if (context.signal.aborted) return { cancelled: true }
        const title = `Made a patched copy: ${copy.name}`
        const outcome = await context.change(() => applyStreamedFiles(context.drive, [copy.file], title, (p) => context.progress(p.done, p.total), context.signal))
        if (outcome.status === 'done') {
          await context.record({
            action: 'patch',
            title,
            items: [{ name: copy.name, console: consoleName, to: copy.rel }],
            result: 'done',
            undo: 'open History and press Undo on this change'
          })
          return { saved: copy.name }
        }
        if (context.signal.aborted) throw new Error('cancelled')
        if (outcome.status === 'interrupted') {
          return problem('Some of the copy could not be taken back. Open History and press Undo on this change to finish.')
        }
        return problem("The copy couldn't be saved. Nothing was left behind, and the game is unchanged.")
      } catch (error) {
        if (error instanceof ToolBusyError) throw error
        if (error instanceof PatchError) return problem(error.message)
        return problem("The copy couldn't be saved. Nothing was changed.")
      }
    }
  }
}
