import { writeFile } from 'node:fs/promises'
import { readTicks, reportText, runCheckUp } from '../../core/check-up'
import type { MainTool, ToolAction } from '../../core/tool-types'

/** Read-only. Returns the steps; the window never gets a path. */
const run: ToolAction = (context) =>
  runCheckUp({ drive: context.drive, vault: context.vault, signal: context.signal, progress: context.progress })

/** Asks where to save first, then checks the card again so the report matches what is there now. Writes only the chosen text file. */
const save: ToolAction = async (context, args) => {
  const ticks = readTicks((args as { ticks?: unknown } | null)?.ticks)
  const path = await context.askSave('card-check-up.txt', ['txt'])
  if (!path) return { status: 'cancelled' }
  const result = await runCheckUp({
    drive: context.drive,
    vault: context.vault,
    signal: context.signal,
    progress: context.progress
  })
  await writeFile(path, reportText(result, { ticks, now: new Date() }), 'utf8')
  return { status: 'saved' }
}

export const tool: MainTool = { id: 'check-up', actions: { run, save } }
