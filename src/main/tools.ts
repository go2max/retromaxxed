import { app, BrowserWindow, dialog, ipcMain, type OpenDialogOptions } from 'electron'
import { assertNoFlash } from '../core/flash/lock'
import { addToLedger } from '../core/ledger'
import { flushWrittenLog } from '../core/written-log'
import { cardItems } from './card-name'
import { ToolBusyError, type MainTool, type ToolContext, type ToolResult } from '../core/tool-types'
import { CardBlockedError, runCardChange } from '../core/tool-change'
import { gateCardWrite } from './write-gate'
import type { Drive } from '../core/types'

export interface ToolHost {
  findDrive(id: unknown): Promise<Drive | null>
  vaultFor(drive: Drive): string | null
  /** Takes the app's one busy flag at once. False when it is taken. */
  claimBusy(): boolean
  releaseBusy(): void
}

/** Every file in ./tools is one tool. Adding a file adds the tool; nothing here needs changing. */
const modules = import.meta.glob<{ tool: MainTool }>('./tools/*.ts', { eager: true })
const tools = new Map(Object.values(modules).map(({ tool }) => [tool.id, tool]))
const running = new Map<string, AbortController>()
/** True while any tool runs. The update check waits for it. */
export function toolsRunning(): boolean {
  return running.size > 0
}

/** Stops every running tool at its next safe point (the end of the file in hand). Used when the app is asked to quit. */
export function cancelAllTools(): void {
  for (const controller of running.values()) controller.abort()
}

export function registerTools(host: ToolHost): void {
  ipcMain.handle('tools:run', async (event, driveId: unknown, toolId: unknown, action: unknown, args: unknown): Promise<ToolResult> => {
    const tool = typeof toolId === 'string' ? tools.get(toolId) : undefined
    const run = tool && typeof action === 'string' && Object.hasOwn(tool.actions, action) ? tool.actions[action] : undefined
    if (!tool || !run) throw new Error('Unknown tool')
    const drive = await host.findDrive(driveId)
    const vault = drive && host.vaultFor(drive)
    if (!drive || !vault) return { ok: false, reason: 'card-gone' }

    const controller = new AbortController()
    running.get(tool.id)?.abort()
    running.set(tool.id, controller)
    const stop = () => controller.abort()
    event.sender.once('destroyed', stop)
    let lastSent = 0
    const window = BrowserWindow.fromWebContents(event.sender)
    const context: ToolContext = {
      drive,
      vault,
      signal: controller.signal,
      progress(done, total, files) {
        const now = Date.now()
        if (done < total && now - lastSent < 100) return
        lastSent = now
        if (!event.sender.isDestroyed()) event.sender.send('tools:progress', tool.id, files ? { done, total, files } : { done, total })
      },
      // The one way a tool changes the card: the card's check is asked first, then the busy flag is taken (see tool-change.ts).
      change(task) {
        return runCardChange(task, {
          gate: () => gateCardWrite(drive, vault),
          claimBusy: () => host.claimBusy(),
          releaseBusy: () => host.releaseBusy(),
          assertNoFlash,
          // Files written and proved by this action go to the computer's "what was written" log (#356). Never throws.
          afterChange: () => flushWrittenLog(drive, `${app.getPath('userData')}/written-logs`)
        })
      },
      async record(entry) {
        // Card paths are written with spaced slashes, so the ledger keeps them (see card-name.ts).
        const items = entry.items ? cardItems(entry.items) : entry.items
        await addToLedger(drive, vault, { ...entry, items, when: new Date(), appVersion: app.getVersion() })
      },
      async askSave(suggestedName, extensions) {
        const options = { defaultPath: suggestedName, filters: [{ name: 'Files', extensions }] }
        const picked = window ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options)
        return picked.canceled || !picked.filePath ? null : picked.filePath
      },
      async askOpen(extensions, { many = false, folder = false } = {}) {
        const options: OpenDialogOptions = {
          properties: [folder ? 'openDirectory' : 'openFile', ...(many ? (['multiSelections'] as const) : [])],
          filters: folder ? [] : [{ name: 'Files', extensions }]
        }
        const picked = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options)
        return picked.canceled ? [] : picked.filePaths
      }
    }
    try {
      return { ok: true, value: await run(context, args) }
    } catch (error) {
      if (controller.signal.aborted) return { ok: false, reason: 'cancelled' }
      if (error instanceof CardBlockedError) return { ok: false, reason: 'failed', message: error.sentence }
      if (error instanceof ToolBusyError || (error instanceof Error && error.name === 'FlashBusyError')) return { ok: false, reason: 'busy' }
      return { ok: false, reason: 'failed' }
    } finally {
      event.sender.removeListener('destroyed', stop)
      if (running.get(tool.id) === controller) running.delete(tool.id)
    }
  })
  ipcMain.handle('tools:cancel', (_event, toolId: unknown) => {
    if (typeof toolId === 'string') running.get(toolId)?.abort()
  })
}
