import { randomBytes } from 'node:crypto'
import { buildCsv, buildHtml, isOnCard, readExportRows, writeExportFile } from '../../core/library-export'
import { checkDrive } from '../../core/safety'
import type { MainTool, ToolAction } from '../../core/tool-types'

/** The two formats the window may ask for. The window never sends a file name or a path. */
const FORMATS = {
  csv: { extension: 'csv', label: 'spreadsheet' },
  html: { extension: 'html', label: 'web page' }
} as const
type Format = keyof typeof FORMATS

function formatFrom(args: unknown): Format | null {
  const value = typeof args === 'object' && args !== null ? (args as { format?: unknown }).format : undefined
  return value === 'csv' || value === 'html' ? value : null
}

/** A plain date for the HTML page header, such as "Made 27 December 2026". */
function madeText(now: Date): string {
  return `Made ${now.toLocaleDateString('en', { day: 'numeric', month: 'long', year: 'numeric' })}`
}

/** Counts games and consoles, and lists anything that couldn't be read. Changes nothing. */
const preview: ToolAction = async (context) => {
  if (!checkDrive(context.drive).ok) return { status: 'failed' }
  const data = await readExportRows(context.drive, (done, total) => context.progress(done, total))
  if (context.signal.aborted) return { status: 'cancelled' }
  return {
    status: 'ok',
    games: data.rows.length,
    consoles: data.consoles.map((c) => ({ name: c.name, games: c.games })),
    warnings: data.warnings
  }
}

/** Reads the card and saves one file the person chooses. The card is only read. */
const save: ToolAction = async (context, args) => {
  const format = formatFrom(args)
  if (!format) return { status: 'failed', reason: 'invalid' }
  if (!checkDrive(context.drive).ok) return { status: 'failed', reason: 'other' }
  const data = await readExportRows(context.drive, (done, total) => context.progress(done, total))
  if (context.signal.aborted) return { status: 'cancelled' }
  if (data.rows.length === 0) return { status: 'nothing', warnings: data.warnings }

  const { extension } = FORMATS[format]
  const target = await context.askSave(`game-list.${extension}`, [extension])
  if (!target) return { status: 'cancelled' }
  if (isOnCard(target, context.drive)) return { status: 'failed', reason: 'on-card' }
  if (context.signal.aborted) return { status: 'cancelled' }

  const bytes =
    format === 'csv'
      ? Buffer.from(buildCsv(data.rows), 'utf8')
      : Buffer.from(buildHtml(data, madeText(new Date()), randomBytes(16).toString('base64')), 'utf8')
  try {
    await writeExportFile(target, bytes)
  } catch {
    return { status: 'failed', reason: 'write' }
  }
  return { status: 'saved', games: data.rows.length, warnings: data.warnings }
}

export const tool: MainTool = {
  id: 'library-export',
  actions: { preview, save }
}
