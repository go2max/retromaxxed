import { app, ipcMain, type IpcMainInvokeEvent } from 'electron'
import { readFileSync } from 'node:fs'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { formatHelpLevelFile, HELP_LEVEL_FILE, parseHelpLevel, readHelpLevelFile, type HelpLevel } from '../core/help-level'

/**
 * The saved answer to "How much should the app do for you?". Null until the person answers. Until then the main process
 * reads, scans, copies and writes nothing on any card: the gate below refuses every card handler.
 */
let answer: HelpLevel | null = null

/** Channels that work before the answer. None of them reads or changes a card's files. */
export const OPEN_BEFORE_ANSWER: readonly string[] = [
  'help-level:get',
  'help-level:set',
  'theme:get',
  'theme:set',
  'cards:list',
  'update:get',
  'links:project'
]

export const NOT_ANSWERED_MESSAGE = 'Choose how much the app does for you first. Nothing on a card is read until then.'

function answerPath(): string {
  return join(app.getPath('userData'), HELP_LEVEL_FILE)
}

/** Reads the saved answer. A missing or damaged file leaves the question unanswered. Call once, when the app is ready. */
export function loadHelpLevel(): void {
  let text: string | null = null
  try {
    text = readFileSync(answerPath(), 'utf8')
  } catch {
    text = null
  }
  answer = readHelpLevelFile(text)
}

/** True once the person has answered the question. */
export function helpLevelAnswered(): boolean {
  return answer !== null
}

/** The answer as it stands: null until the person has answered. */
export function currentHelpLevel(): HelpLevel | null {
  return answer
}

/**
 * Every IPC handler registered after this call goes through one check: a channel not in OPEN_BEFORE_ANSWER is refused
 * until the question is answered. Call it before any handler is registered.
 */
export function installHelpGate(ipc: Pick<typeof ipcMain, 'handle'> = ipcMain): void {
  const original = ipc.handle.bind(ipc)
  ipc.handle = (channel: string, listener: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown) =>
    original(channel, (event, ...args) => {
      if (!helpLevelAnswered() && !OPEN_BEFORE_ANSWER.includes(channel)) throw new Error(NOT_ANSWERED_MESSAGE)
      return listener(event, ...args)
    })
}

export function registerHelpLevelHandlers(): void {
  ipcMain.handle('help-level:get', (): HelpLevel | null => answer)

  ipcMain.handle('help-level:set', async (_event, value: unknown): Promise<HelpLevel> => {
    const next = parseHelpLevel(value)
    if (next === null) throw new Error('Unknown help level')
    // Save first, so the answer is only switched when it will survive a restart.
    const path = answerPath()
    await mkdir(dirname(path), { recursive: true })
    const temp = `${path}.${process.pid}.tmp`
    await writeFile(temp, formatHelpLevelFile(next), 'utf8')
    await rename(temp, path)
    answer = next
    return next
  })
}
