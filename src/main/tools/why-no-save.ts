import { checkSaves, listGameChoices, parseChoices } from '../../core/why-no-save'
import { applyRename } from '../../core/changes'
import { findSameTitles, hideCopyEdit } from '../../core/same-title-scan'
import { gamesPartitions } from '../../core/scan'
import { checkDrive } from '../../core/safety'
import type { MainTool, ToolContext } from '../../core/tool-types'

const SAFE = /^[^\\\0]{1,300}$/

/** Read-only. Accepts only the choices and a game id from the card. Never takes a path from the window. */
export const tool: MainTool = {
  id: 'why-no-save',
  actions: {
    async games(context) {
      const list = await listGameChoices(context.drive)
      return list ?? { refused: true }
    },
    async check(context, args) {
      const choices = parseChoices(args)
      if (!choices) throw new Error('Unknown choice')
      return checkSaves(context.drive, choices, undefined, Date.now(), context.signal)
    },
    /** The same game twice in one console folder, with which copy has the newer save. Reads only. */
    async sameTitles(context: ToolContext) {
      if (!checkDrive(context.drive).ok) return []
      return (await findSameTitles(context.drive)).map((v) => ({ console: v.console, members: v.group.members.map((m, i) => ({ fileName: m.fileName, id: v.ids[i] ?? '', saved: m.savedAt !== null })), outcome: v.words.outcome, newest: v.words.newest, can: v.words.can }))
    },
    /**
     * Hides one copy in the menu, so the other stays. Only a copy that is in the same group is accepted, and the change is
     * one gamelist.xml edit with Undo. Nothing is merged, copied or deleted.
     */
    async keepOne(context: ToolContext, args: unknown) {
      const raw = typeof args === 'object' && args !== null ? (args as { console?: unknown; hideId?: unknown }) : {}
      if (typeof raw.console !== 'string' || typeof raw.hideId !== 'string' || !SAFE.test(raw.hideId)) return { status: 'refused', reason: 'Choose the copy again.' }
      const groups = await findSameTitles(context.drive)
      const view = groups.find((g) => g.console === raw.console && g.ids.includes(raw.hideId as string))
      if (!view) return { status: 'refused', reason: 'That copy is no longer a second copy on the card. Look again.' }
      const parts = gamesPartitions(context.drive)
      if (parts.length !== 1 || !parts[0]!.mountPath) return { status: 'refused', reason: 'Only one games partition can be changed here.' }
      const root = parts[0]!.mountPath!
      const prefix = `${raw.console}/`
      const hideRel = (raw.hideId as string).startsWith(prefix) ? (raw.hideId as string).slice(prefix.length) : null
      if (hideRel === null) return { status: 'refused', reason: 'Choose the copy again.' }
      const edit = await hideCopyEdit(root, raw.console, hideRel)
      if (!edit.ok) return { status: 'refused', reason: edit.reason }
      const outcome = await context.change(() =>
        applyRename(
          context.drive,
          { label: parts[0]!.label, title: `Hide ${hideRel} in the menu`, moves: [], edits: [{ path: edit.path, next: edit.next, expectSha: edit.expectSha }] },
          (p) => context.progress(p.done, p.total)
        )
      )
      await context.record({ action: 'repair', title: `Hide ${hideRel} in the menu`, items: [{ name: hideRel }], result: outcome.status === 'done' ? 'done' : 'failed', reason: 'The same game twice: one copy hidden in the menu' })
      if (outcome.status === 'done') return { status: 'done' }
      return { status: 'failed' }
    }
  }
}
