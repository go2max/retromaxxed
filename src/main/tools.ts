import { app, BrowserWindow, dialog, ipcMain, type OpenDialogOptions } from 'electron'
import { assertNoFlash } from '../core/flash/lock'
import { addToLedger } from '../core/ledger'
import { flushWrittenLog, partitionFor } from '../core/written-log'
import { cardItems } from './card-name'
import { ToolBusyError, type MainTool, type ToolContext, type ToolResult } from '../core/tool-types'
import { CardBlockedError, CardBusyError, claimForChange, runCardChange } from '../core/tool-change'
import { gateCardWrite } from './write-gate'
import { appLocks } from './app-busy'
import type { Drive } from '../core/types'

export interface ToolHost {
  findDrive(id: unknown): Promise<Drive | null>
  vaultFor(drive: Drive): string | null
  /** Every card plugged in now. Used to find the card a picked folder lies on. */
  listCards(): Promise<Drive[]>
}

/** Every file in ./tools is one tool. Adding a file adds the tool; nothing here needs changing. */
const modules = import.meta.glob<{ tool: MainTool }>('./tools/*.ts', { eager: true })
const tools = new Map(Object.values(modules).map(({ tool }) => [tool.id, tool]))
/** Runs are kept per tool AND card: the same tool can run on two cards at once. Key: tool id, then drive id. */
const running = new Map<string, AbortController>()
const runKey = (toolId: string, driveId: string) => `${toolId}\u0000${driveId}`
/** True while any tool runs. The update check waits for it. */
export function toolsRunning(): boolean {
  return running.size > 0
}

/** The cards a tool is running on now (for quitting, and the window's per-card line). */
export function toolRunsOn(): Array<{ toolId: string; driveId: string }> {
  return [...running.keys()].map((key) => {
    const [toolId, driveId] = key.split('\u0000')
    return { toolId: toolId ?? '', driveId: driveId ?? '' }
  })
}

/** Stops every running tool at its next safe point (the end of the file in hand). Used when the app is asked to quit. */
export function cancelAllTools(): void {
  for (const controller of running.values()) controller.abort()
}

/** The card ids that hold a picked file or folder, other than the card itself. A picked folder may lie on another card. */
export function cardsHolding(paths: readonly string[], drive: Drive, cards: readonly Drive[]): string[] {
  const ids = new Set<string>()
  for (const other of cards) {
    if (other.id === drive.id) continue
    if (paths.some((path) => partitionFor(other, path) !== null)) ids.add(other.id)
  }
  return [...ids]
}

/** "fill-from-folder" → "fill from folder": the words the person sees for a job. */
function jobWords(toolId: string): string {
  return toolId.replace(/-/g, ' ')
}

export function registerTools(host: ToolHost): void {
  ipcMain.handle('tools:run', async (event, driveId: unknown, toolId: unknown, action: unknown, args: unknown): Promise<ToolResult> => {
    const tool = typeof toolId === 'string' ? tools.get(toolId) : undefined
    const run = tool && typeof action === 'string' && Object.hasOwn(tool.actions, action) ? tool.actions[action] : undefined
    if (!tool || !run) throw new Error('Unknown tool')
    const drive = await host.findDrive(driveId)
    const vault = drive && host.vaultFor(drive)
    if (!drive || !vault) return { ok: false, reason: 'card-gone' }

    const key = runKey(tool.id, drive.id)
    const controller = new AbortController()
    running.get(key)?.abort()
    running.set(key, controller)
    const stop = () => controller.abort()
    event.sender.once('destroyed', stop)
    let lastSent = 0
    const window = BrowserWindow.fromWebContents(event.sender)
    /** Paths the person picked in this run. A picked folder that lies on another card claims that card (see cardsHolding). */
    const picked: string[] = []
    const context: ToolContext = {
      drive,
      vault,
      signal: controller.signal,
      progress(done, total, files) {
        const now = Date.now()
        if (done < total && now - lastSent < 100) return
        lastSent = now
        if (!event.sender.isDestroyed()) event.sender.send('tools:progress', tool.id, drive.id, files ? { done, total, files } : { done, total })
      },
      // The one way a tool changes the card: the card's check is asked first, then the claims are taken (see tool-change.ts).
      async change(task) {
        // Checked before the claim, so a check that reads the card holds nothing.
        const others = cardsHolding(picked, drive, await host.listCards())
        return runCardChange(task, {
          gate: () => gateCardWrite(drive, vault),
          claim: () => claimForChange(appLocks, jobWords(tool.id), drive.id, others, vault),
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
        const chosen = window ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options)
        if (chosen.canceled || !chosen.filePath) return null
        picked.push(chosen.filePath)
        return chosen.filePath
      },
      async askOpen(extensions, { many = false, folder = false } = {}) {
        const options: OpenDialogOptions = {
          properties: [folder ? 'openDirectory' : 'openFile', ...(many ? (['multiSelections'] as const) : [])],
          filters: folder ? [] : [{ name: 'Files', extensions }]
        }
        const chosen = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options)
        if (chosen.canceled) return []
        picked.push(...chosen.filePaths)
        return chosen.filePaths
      }
    }
    try {
      return { ok: true, value: await run(context, args) }
    } catch (error) {
      if (controller.signal.aborted) return { ok: false, reason: 'cancelled' }
      if (error instanceof CardBlockedError) return { ok: false, reason: 'failed', message: error.sentence }
      if (error instanceof CardBusyError) return { ok: false, reason: 'busy', message: error.sentence }
      if (error instanceof ToolBusyError || (error instanceof Error && error.name === 'FlashBusyError')) return { ok: false, reason: 'busy' }
      return { ok: false, reason: 'failed' }
    } finally {
      event.sender.removeListener('destroyed', stop)
      if (running.get(key) === controller) running.delete(key)
    }
  })
  ipcMain.handle('tools:cancel', (_event, driveId: unknown, toolId: unknown) => {
    if (typeof toolId === 'string' && typeof driveId === 'string') running.get(runKey(toolId, driveId))?.abort()
  })
}
