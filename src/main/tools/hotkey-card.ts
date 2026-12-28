import { writeFile } from 'node:fs/promises'
import { buildSheetHtml, findSheet, SHEET_FORMATS, sheetFileName, sheetSummaries, type ButtonSheet, type SheetFormat } from '../../core/hotkey-sheet'
import type { MainTool } from '../../core/tool-types'

/** The window sends a sheet id, and for saving a format. Only ids and choices from the lists are accepted. */
function requested(args: unknown): { sheet: ButtonSheet; format: SheetFormat } | null {
  if (!args || typeof args !== 'object') return null
  const { id, format } = args as Record<string, unknown>
  const sheet = findSheet(id)
  const chosen = SHEET_FORMATS.find((f) => f === format)
  return sheet && chosen ? { sheet, format: chosen } : null
}

/**
 * Makes a shortcut sheet as a web page. It reads nothing from the card and changes nothing on it: the file goes
 * only where the person picks in the save dialog.
 */
export const tool: MainTool = {
  id: 'hotkey-card',
  actions: {
    list: async () => sheetSummaries(),
    show: async (_context, args) => findSheet((args as { id?: unknown } | null)?.id) ?? null,
    save: async (context, args) => {
      const picked = requested(args)
      if (!picked) return { saved: false }
      const path = await context.askSave(sheetFileName(picked.sheet, picked.format), ['html'])
      if (!path) return { saved: false }
      await writeFile(path, buildSheetHtml(picked.sheet, picked.format), 'utf8')
      return { saved: true }
    }
  }
}
