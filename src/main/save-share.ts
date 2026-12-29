import { dialog, ipcMain, type IpcMainInvokeEvent } from 'electron'
import { rename, writeFile } from 'node:fs/promises'
import type { Drive } from '../core/types'
import { SHARE_LIMITS } from '../core/share-format'
import {
  addSharedToCard,
  checkAbout,
  checkPickedGame,
  forgetPlanned,
  holdText,
  openSharedFile,
  planNote,
  planShare,
  readPlanned,
  saveAbout,
  savesCsv,
  type AddResult,
  type CardCheck,
  type OpenView
} from '../core/save-share'
import { vaultIndexOf } from '../core/save-vault'
import type { SavesDeps } from './saves'

/*
 * The shared-save handlers for the Saves tab. The window sends card ids, save keys, preview ids and plain text only.
 * File dialogs run here, so no reply carries a path. Writing a file never touches the card.
 */

const ID = /^[0-9a-f]{24}$/
const KEY = /^[^\n\r]{1,600}$/

function isKey(value: unknown): value is string {
  return typeof value === 'string' && KEY.test(value)
}

function isGameNumber(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) < 1_000_000
}

function isPreviewId(value: unknown): value is string {
  return typeof value === 'string' && ID.test(value)
}

function localDate(): string {
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

/** Plain text from the window: line endings made plain, and length limited in characters. */
function cleanText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null
  const text = value.replace(/\r\n?/g, '\n')
  return Array.from(text).length <= max ? text : null
}

async function writeAtomic(path: string, bytes: Buffer): Promise<void> {
  const temp = `${path}.${process.pid}.tmp`
  await writeFile(temp, bytes)
  await rename(temp, path)
}

export function registerShareHandlers(deps: SavesDeps): void {
  ipcMain.handle('saves:share-plan', async (_event: IpcMainInvokeEvent, id: unknown, key: unknown) => {
    if (!isKey(key)) throw new Error('Invalid save')
    const drive = await deps.findDrive(id)
    const vault = drive && deps.vaultFor(drive)
    if (!drive || !vault) return null
    return planShare(drive, vault, key)
  })

  /** Opens a shared file the person picks. Shows its details and notes first. Nothing on the card changes. */
  ipcMain.handle('saves:share-open', async (_event, id: unknown): Promise<{ ok: true; view: OpenView } | { ok: false; reason: string } | null> => {
    const drive: Drive | null = await deps.findDrive(id)
    const picked = await dialog.showOpenDialog({
      properties: ['openFile'],
      filters: [{ name: 'Shared saves', extensions: ['zip'] }]
    })
    if (picked.canceled || picked.filePaths.length === 0) return null
    return openSharedFile(drive, picked.filePaths[0]!)
  })

  ipcMain.handle('saves:share-note', (_event, openId: unknown, nick: unknown, text: unknown) => {
    if (!isPreviewId(openId)) throw new Error('Invalid file')
    const cleanNick = cleanText(nick, SHARE_LIMITS.noteNick)
    const cleanBody = cleanText(text, SHARE_LIMITS.noteText)
    if (cleanNick === null || cleanBody === null) return { ok: false, reason: 'The nickname or note is too long.' }
    return planNote(openId, cleanNick, cleanBody, localDate())
  })

  /** Checks one game the person picked from the file's list. Sends a number, never a path. Only reads. */
  ipcMain.handle('saves:share-check', async (_event, id: unknown, openId: unknown, n: unknown): Promise<CardCheck> => {
    if (!isPreviewId(openId) || !isGameNumber(n)) throw new Error('Invalid game')
    const drive = await deps.findDrive(id)
    return checkPickedGame(drive, openId, n)
  })

  ipcMain.handle('saves:share-add', async (_event, id: unknown, openId: unknown, acceptDifferent: unknown, n: unknown): Promise<AddResult | null> => {
    if (!isPreviewId(openId) || typeof acceptDifferent !== 'boolean') throw new Error('Invalid file')
    if (n !== null && !isGameNumber(n)) throw new Error('Invalid game')
    const drive = await deps.findDrive(id)
    const vault = drive && deps.vaultFor(drive)
    if (!drive || !vault) return null
    return addSharedToCard(drive, vault, openId, acceptDifferent, n)
  })

  /** Writes the exact bytes that were previewed, to a place the person picks. Cancelling keeps the preview. */
  ipcMain.handle('saves:share-write', async (_event, planId: unknown): Promise<{ status: 'saved' | 'cancelled' | 'gone' }> => {
    if (!isPreviewId(planId)) throw new Error('Invalid preview')
    const planned = readPlanned(planId)
    if (!planned) return { status: 'gone' }
    const picked = await dialog.showSaveDialog({
      defaultPath: `${planned.title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').trim() || 'save'} save.zip`,
      filters: [{ name: 'Shared saves', extensions: ['zip'] }]
    })
    if (picked.canceled || !picked.filePath) return { status: 'cancelled' }
    await writeAtomic(picked.filePath, planned.bytes)
    forgetPlanned(planId)
    return { status: 'saved' }
  })

  ipcMain.handle('saves:csv-plan', async (_event, id: unknown): Promise<{ planId: string; text: string; rows: number } | null> => {
    const drive = await deps.findDrive(id)
    const vault = drive && deps.vaultFor(drive)
    if (!drive || !vault) return null
    const csv = await savesCsv(drive, vault)
    if (!csv) return null
    return { planId: holdText(csv.text, 'my saves'), text: csv.text, rows: csv.rows }
  })

  ipcMain.handle('saves:csv-write', async (_event, planId: unknown): Promise<{ status: 'saved' | 'cancelled' | 'gone' }> => {
    if (!isPreviewId(planId)) throw new Error('Invalid preview')
    const planned = readPlanned(planId)
    if (!planned) return { status: 'gone' }
    const picked = await dialog.showSaveDialog({
      defaultPath: 'my-saves.csv',
      filters: [{ name: 'Spreadsheet', extensions: ['csv'] }]
    })
    if (picked.canceled || !picked.filePath) return { status: 'cancelled' }
    await writeAtomic(picked.filePath, planned.bytes)
    forgetPlanned(planId)
    return { status: 'saved' }
  })

  ipcMain.handle('saves:about-get', async (_event, id: unknown, key: unknown): Promise<Record<string, unknown> | null> => {
    if (!isKey(key)) throw new Error('Invalid save')
    const drive = await deps.findDrive(id)
    const vault = drive && deps.vaultFor(drive)
    if (!drive || !vault) return null
    const found = await vaultIndexOf(drive, vault)
    return found?.index.saves[key]?.about ?? { details: {}, notes: [] }
  })

  ipcMain.handle('saves:about-set', async (_event, id: unknown, key: unknown, input: unknown): Promise<{ ok: true } | { ok: false; reason: string } | null> => {
    if (!isKey(key)) throw new Error('Invalid save')
    const checked = checkAbout(input)
    if (!checked.ok) return checked
    const drive = await deps.findDrive(id)
    const vault = drive && deps.vaultFor(drive)
    if (!drive || !vault) return null
    return saveAbout(drive, vault, key, checked.about)
  })
}

