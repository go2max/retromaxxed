import { randomBytes } from 'node:crypto'
import { PatchError } from '../../core/patch'
import { preparePatch, saveExtensions, savePatched, type PreparedPatch } from '../../core/patches'
import { checkDrive } from '../../core/safety'
import { ToolBusyError, type MainTool } from '../../core/tool-types'

const PATCH_TYPES = ['ips', 'bps', 'ups', 'xdelta', 'xd3', 'vcdiff', 'delta', '*']
/** Checked pairs are kept here, by id. The window only ever sends an id back, never a path. */
const MAX_KEPT = 20
const kept = new Map<string, PreparedPatch>()

function keep(prepared: PreparedPatch): string {
  const id = randomBytes(8).toString('hex')
  kept.set(id, prepared)
  if (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value!)
  return id
}

function problem(text: string) {
  return { problem: text }
}

export const tool: MainTool = {
  id: 'patches',
  actions: {
    /** Asks for a game and a patch, then checks them and returns what the copy will be. Writes nothing. */
    async choose(context) {
      const safety = checkDrive(context.drive)
      if (!safety.ok) return problem(safety.reason)
      const [gamePath] = await context.askOpen(['*'])
      if (!gamePath) return { cancelled: true }
      const [patchPath] = await context.askOpen(PATCH_TYPES)
      if (!patchPath) return { cancelled: true }
      try {
        const prepared = await preparePatch(gamePath, patchPath)
        return { id: keep(prepared), preview: prepared.preview }
      } catch (error) {
        if (error instanceof PatchError) return problem(error.message)
        return problem("Those files couldn't be checked. Nothing was changed.")
      }
    },

    /** Asks where to save a checked copy, then writes it. Only the id from `choose` is accepted. */
    async save(context, args) {
      const safety = checkDrive(context.drive)
      if (!safety.ok) return problem(safety.reason)
      const id = typeof args === 'object' && args !== null ? (args as { id?: unknown }).id : undefined
      const prepared = typeof id === 'string' ? kept.get(id) : undefined
      if (!prepared) return problem('Choose the game and the patch again.')
      const savePath = await context.askSave(prepared.preview.saveName, saveExtensions(prepared.preview.saveName))
      if (!savePath) return { cancelled: true }
      try {
        const { name } = await context.change(() => savePatched(prepared, savePath, context.drive))
        kept.delete(id as string)
        return { saved: name }
      } catch (error) {
        if (error instanceof ToolBusyError) throw error
        if (error instanceof PatchError) return problem(error.message)
        return problem("The copy couldn't be saved. Nothing was changed.")
      }
    }
  }
}
