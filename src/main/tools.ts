import { app, BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent, type OpenDialogOptions } from 'electron'
import { assertNoFlash } from '../core/flash/lock'
import { addToLedger } from '../core/ledger'
import { flushWrittenLog } from '../core/written-log'
import { cardItems } from './card-name'
import { ToolBusyError, type MainTool, type ToolAction, type ToolContext, type ToolResult } from '../core/tool-types'
import { CardBlockedError, CardBusyError, claimForChange, runCardChange } from '../core/tool-change'
import { gateCardWrite } from './write-gate'
import { appLocks } from './app-busy'
import { checkSameCard } from '../core/card-mark'
import type { Drive } from '../core/types'
import { cardsHolding, PickedPaths } from '../core/picked-paths'

export interface ToolHost {
  findDrive(id: unknown): Promise<Drive | null>
  vaultFor(drive: Drive): string | null
  /** Every card plugged in now. Used to find the card a picked folder lies on. */
  listCards(): Promise<Drive[]>
  /** Looks at the backup folder again, so a tool never finds it "not checked yet" (the Backup tab used to be the only check). */
  prepare(): Promise<void>
  /** The computer's backup folder, for a card-less tool (see MainTool.cardless). Null while it is missing. */
  rootVault?(): string | null
}

/** Every file in ./tools is one tool. Adding a file adds the tool; nothing here needs changing. */
const modules = import.meta.glob<{ tool: MainTool }>('./tools/*.ts', { eager: true })
const tools = new Map(Object.values(modules).map(({ tool }) => [tool.id, tool]))
/** Runs are kept per tool AND card: the same tool can run on two cards at once. Key: tool id, then drive id. */
/** Every run still going, per tool and card. A second run on the same card is not a replacement: a change is refused by its claim. */
const running = new Map<string, Set<AbortController>>()
const runKey = (toolId: string, driveId: string) => `${toolId}\u0000${driveId}`
/** True while any tool runs. The update check waits for it. */
export function toolsRunning(): boolean {
  return running.size > 0
}

/** What a card is doing, for the sidebar: one line per card. Only changes are kept as outcomes; reading is not a job. */
export interface JobLine {
  driveId: string
  toolId: string
  done: number
  total: number
  startedAt: number
  changed: boolean
  /** False for work the app starts by itself (My cards on the start page). Those are not shown as jobs. */
  startedByPerson: boolean
}
const jobInfo = new Map<string, JobLine>()
/** The last changed run per card: done, or needs a look. Cleared when the person opens the card. */
const outcomes = new Map<string, 'done' | 'needs-look'>()

export function jobStatus(): { running: JobLine[]; outcomes: Array<{ driveId: string; outcome: 'done' | 'needs-look' }> } {
  return {
    running: [...jobInfo.values()].filter((j) => j.startedByPerson).map((j) => ({ ...j })),
    outcomes: [...outcomes].map(([driveId, outcome]) => ({ driveId, outcome }))
  }
}

/** The person opened the card: its "Done" or "Needs a look" is no longer news. */
export function markCardSeen(driveId: string): void {
  outcomes.delete(driveId)
}

/** The cards a tool is running on now (for quitting, and the window's per-card line). */
export function toolRunsOn(): Array<{ toolId: string; driveId: string }> {
  return [...running.keys()].map((key) => {
    const [toolId, driveId] = key.split('\u0000')
    return { toolId: toolId ?? '', driveId: driveId ?? '' }
  })
}

/** The jobs running on a card right now (reading or changing): the name the person sees, and the tool's id for Stop. */
export function toolsOnCard(driveId: string): Array<{ job: string; toolId: string }> {
  return toolRunsOn()
    .filter((run) => run.driveId === driveId)
    .map((run) => ({ job: jobWords(run.toolId), toolId: run.toolId }))
}

/** Stops every running tool at its next safe point (the end of the file in hand). Used when the app is asked to quit. */
export function cancelAllTools(): void {
  for (const set of running.values()) for (const controller of set) controller.abort()
}

const pickedPaths = new PickedPaths()

/** The mount paths of a card's partitions: two drives showing one volume folder clash on it. */
function mountsOf(drive: Drive): string[] {
  return drive.partitions.map((p) => p.mountPath).filter((m): m is string => typeof m === 'string' && m !== '')
}

/** "fill-from-folder" → "fill from folder": the words the person sees for a job. */
function jobWords(toolId: string): string {
  const words = toolId.replace(/-/g, ' ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/**
 * A tool that works with no card in. Its context has no card, so it never changes one: it reads the backup folder and,
 * for a save out, asks where to save and writes a new file only (never over an existing one, see the tool itself).
 */
async function runCardless(event: IpcMainInvokeEvent, host: ToolHost, run: ToolAction, args: unknown): Promise<ToolResult> {
  await host.prepare()
  const root = host.rootVault?.() ?? null
  if (!root) return { ok: false, reason: 'failed', message: 'The backup folder is not set up yet.' }
  const window = BrowserWindow.fromWebContents(event.sender)
  const context = {
    drive: null as unknown as Drive,
    vault: root,
    signal: new AbortController().signal,
    progress() {},
    async change() {
      throw new Error('This tool works with no card in, so it changes nothing on a card.')
    },
    async record() {},
    async askSave(suggestedName: string, extensions: string[]) {
      const options = { defaultPath: suggestedName, filters: [{ name: 'Files', extensions }] }
      const chosen = window ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options)
      if (chosen.canceled || !chosen.filePath) return null
      return chosen.filePath
    },
    async askOpen() {
      return []
    }
  } as ToolContext
  return { ok: true, value: await run(context, args) }
}

export function registerTools(host: ToolHost): void {
  ipcMain.handle('tools:run', async (event, driveId: unknown, toolId: unknown, action: unknown, args: unknown): Promise<ToolResult> => {
    const tool = typeof toolId === 'string' ? tools.get(toolId) : undefined
    const run = tool && typeof action === 'string' && Object.hasOwn(tool.actions, action) ? tool.actions[action] : undefined
    if (!tool || !run) throw new Error('Unknown tool')
    if (tool.cardless === true) return runCardless(event, host, run, args)
    await host.prepare()
    const drive = await host.findDrive(driveId)
    const vault = drive && host.vaultFor(drive)
    if (!drive || !vault) return { ok: false, reason: 'card-gone' }

    const key = runKey(tool.id, drive.id)
    const controller = new AbortController()
    const same = running.get(key) ?? new Set<AbortController>()
    same.add(controller)
    running.set(key, same)
    // My cards reads each plugged card on the start page by itself: that is not a job the person started, so it isn't shown as one.
    const line: JobLine = { driveId: drive.id, toolId: tool.id, done: 0, total: 0, startedAt: Date.now(), changed: false, startedByPerson: tool.id !== 'my-cards' }
    jobInfo.set(key, line)
    const stop = () => controller.abort()
    event.sender.once('destroyed', stop)
    let lastSent = 0
    const window = BrowserWindow.fromWebContents(event.sender)
    /** Paths the person picked in this run. A picked folder that lies on another card claims that card (see cardsHolding). */
    const picked = pickedPaths.of(key, drive)
    const context: ToolContext = {
      drive,
      vault,
      signal: controller.signal,
      progress(done, total, files) {
        line.done = done
        line.total = total
        const now = Date.now()
        if (done < total && now - lastSent < 100) return
        lastSent = now
        if (!event.sender.isDestroyed()) event.sender.send('tools:progress', tool.id, drive.id, files ? { done, total, files } : { done, total })
      },
      // The one way a tool changes the card: the card's check is asked first, then the claims are taken (see tool-change.ts).
      async change(task) {
        line.changed = true
        // The card in the slot must still be the one this run started on, before every change (a swap mid-run stops it).
        const same = checkSameCard(drive, await host.findDrive(drive.id))
        if (!same.ok) throw new CardBlockedError(same.sentence)
        // Checked before the claim, so a check that reads the card holds nothing.
        const others = cardsHolding(picked.all(), drive, await host.listCards())
        return runCardChange(task, {
          gate: () => gateCardWrite(drive, vault),
          claim: () => claimForChange(appLocks, jobWords(tool.id), drive.id, others, mountsOf(drive)),
          assertNoFlash,
          // Files written and proved by this action go to the computer's "what was written" log (#356). Never throws.
          afterChange: () => flushWrittenLog(drive, `${app.getPath('userData')}/written-logs`)
        })
      },
      async record(entry, options) {
        // Card paths are written with spaced slashes, so the ledger keeps them (see card-name.ts).
        const items = entry.items ? cardItems(entry.items) : entry.items
        await addToLedger(drive, vault, { ...entry, items, when: new Date(), appVersion: app.getVersion() }, options)
      },
      async askSave(suggestedName, extensions) {
        const options = { defaultPath: suggestedName, filters: [{ name: 'Files', extensions }] }
        const chosen = window ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options)
        if (chosen.canceled || !chosen.filePath) return null
        picked.add([chosen.filePath])
        return chosen.filePath
      },
      async askOpen(extensions, { many = false, folder = false } = {}) {
        const options: OpenDialogOptions = {
          properties: [folder ? 'openDirectory' : 'openFile', ...(many ? (['multiSelections'] as const) : [])],
          filters: folder ? [] : [{ name: 'Files', extensions }]
        }
        const chosen = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options)
        if (chosen.canceled) return []
        picked.add(chosen.filePaths)
        return chosen.filePaths
      }
    }
    let finished: 'done' | 'needs-look' | null = null
    try {
      const value = await run(context, args)
      // A tool may finish without throwing and still say it failed or stopped: that is not "Done".
      const said = value && typeof value === 'object' && 'status' in value ? (value as { status?: unknown }).status : undefined
      finished = said === 'failed' || said === 'stopped' ? 'needs-look' : 'done'
      return { ok: true, value }
    } catch (error) {
      if (controller.signal.aborted) return { ok: false, reason: 'cancelled' }
      finished = 'needs-look'
      if (error instanceof CardBlockedError) return { ok: false, reason: 'failed', message: error.sentence }
      if (error instanceof CardBusyError) return { ok: false, reason: 'busy', message: error.sentence, cardId: error.cardId }
      if (error instanceof ToolBusyError || (error instanceof Error && error.name === 'FlashBusyError')) return { ok: false, reason: 'busy' }
      return { ok: false, reason: 'failed' }
    } finally {
      event.sender.removeListener('destroyed', stop)
      const left = running.get(key)
      if (left) {
        left.delete(controller)
        if (left.size === 0) running.delete(key)
      }
      if (jobInfo.get(key) === line) jobInfo.delete(key)
      if (line.changed && line.startedByPerson && finished) outcomes.set(drive.id, finished)
    }
  })
  ipcMain.handle('jobs:status', () => jobStatus())
  ipcMain.handle('jobs:seen', (_event, driveId: unknown) => {
    if (typeof driveId === 'string') markCardSeen(driveId)
  })
  ipcMain.handle('tools:cancel', (_event, driveId: unknown, toolId: unknown) => {
    if (typeof toolId === 'string' && typeof driveId === 'string') {
      for (const controller of running.get(runKey(toolId, driveId)) ?? []) controller.abort()
    }
  })
}
