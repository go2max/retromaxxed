/**
 * The First start checklist tool. Reads the card only to suggest a system: it changes nothing on the card.
 * Saving writes a file to a place the person picks in the save dialog. The window never gets that path.
 */
import { writeFile } from 'node:fs/promises'
import { findBootPartition, scanBoot } from '../../core/scan'
import {
  detectFirstStart,
  firstStartChoices,
  firstStartFor,
  firstStartPage,
  firstStartText,
  isFirstStartChoice
} from '../../core/first-start'
import type { MainTool, ToolContext } from '../../core/tool-types'

const FORMATS = {
  text: { extension: 'txt', render: firstStartText },
  page: { extension: 'html', render: firstStartPage }
} as const

type SaveFormat = keyof typeof FORMATS

/** Reads only the boot partition's file names and boot.ini. Returns false when either can't be read. */
async function bootHasIni(context: ToolContext): Promise<boolean> {
  const boot = await findBootPartition(context.drive)
  if (!boot?.mountPath) return false
  return (await scanBoot(boot.mountPath).catch(() => null))?.hasBootIni ?? false
}

/** Checks what the window sent. It can name a checklist or a format, never a path. */
function readSaveArgs(args: unknown): { id: string; format: SaveFormat } {
  const a = typeof args === 'object' && args !== null ? (args as Record<string, unknown>) : {}
  if (!isFirstStartChoice(a.id)) throw new Error('Unknown checklist')
  if (a.format !== 'text' && a.format !== 'page') throw new Error('Unknown format')
  return { id: a.id, format: a.format }
}

export const tool: MainTool = {
  id: 'first-start',
  actions: {
    /** Takes no arguments. Returns what the card suggests, and every checklist, so the window can switch without asking again. */
    async load(context) {
      const hasBootIni = await bootHasIni(context)
      const choices = firstStartChoices()
      return {
        detection: detectFirstStart(context.drive.partitions, hasBootIni),
        choices,
        plans: choices.map((choice) => firstStartFor(choice.id))
      }
    },

    async save(context, args) {
      const { id, format } = readSaveArgs(args)
      const { extension, render } = FORMATS[format]
      const picked = await context.askSave(`first-start-${id}.${extension}`, [extension])
      if (!picked) return { saved: false }
      const path = picked.toLowerCase().endsWith(`.${extension}`) ? picked : `${picked}.${extension}`
      await writeFile(path, render(firstStartFor(id)), { encoding: 'utf8', flag: 'w' })
      return { saved: true }
    }
  }
}
