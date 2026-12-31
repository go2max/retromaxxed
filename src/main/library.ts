import { app, ipcMain, net, shell, type IpcMainInvokeEvent } from 'electron'
import { randomBytes } from 'node:crypto'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { SavesDeps } from './saves'
import type { FetchLike } from '../core/app-update'
import { checkSharedBytes, openSharedFile, readPlanned, type OpenView } from '../core/save-share'
import { consoleName } from '../core/consoles'
import {
  LIBRARY_REPO,
  type LibraryRow,
  checkBeforeShare,
  downloadItem,
  knownSentence,
  knownState,
  libraryBase,
  loadLibrary,
  problemSentence,
  saveIdentity,
  sha256Hex,
  statusFor,
  type LibraryData,
  type LibraryItem,
} from '../core/shared-library'
import { addSubmission, forgetSubmissions, readSubmissions, type Sent } from '../core/shared-submissions'

/*
 * The handlers for the shared library page and "My submissions". The window sends ids, plan ids and plain text only.
 * Downloads go to a temp file this module makes, and are removed after they are read. Nothing is sent to the library:
 * the only outbound requests are reads of its files, and only when the person opens the page or presses Refresh.
 */

const ID = /^[0-9a-f]{16}$/
const PLAN = /^[0-9a-f]{24}$/

let fetchFn: FetchLike = (url, init) =>
  net.fetch(url, { redirect: init.redirect, credentials: 'omit', signal: init.signal, headers: { 'user-agent': 'RetroMaxxed' } })

export function setLibraryFetch(fn: FetchLike): void {
  fetchFn = fn
}

/** The same fetch the library page uses, so the indie games read the library the same way. */
export function libraryFetch(): FetchLike {
  return fetchFn
}

const repo = (): string => LIBRARY_REPO
const base = (): string => libraryBase(repo())

/** The last list the person opened. A download is only ever an item from this list, by id. */
let lastItems = new Map<string, LibraryItem>()

export type LibraryLoad =
  | { ok: true; rows: LibraryRow[]; skipped: number; note: string }
  | { ok: false; text: string }

function rowOf(item: LibraryItem): LibraryRow {
  return {
    id: item.id,
    console: item.console,
    consoleName: consoleName(item.console),
    game: item.game,
    emulator: item.emulator,
    progress: item.progress,
    bytes: item.bytes,
    date: item.date
  }
}

async function load(): Promise<LibraryLoad> {
  if (base() === '') return { ok: false, text: problemSentence('not-open') }
  const loaded = await loadLibrary(fetchFn, base())
  if (!loaded.ok) return { ok: false, text: problemSentence(loaded.problem) }
  lastItems = new Map(loaded.data.items.map((i) => [i.id, i]))
  const rows = loaded.data.items.map(rowOf)
  return { ok: true, rows, skipped: loaded.data.skipped, note: 'Opened from the library.' }
}

/** Where a download is kept while it is checked. Made here, removed here. */
async function tempDir(): Promise<string> {
  const dir = join(app.getPath('userData'), 'library-temp')
  await mkdir(dir, { recursive: true })
  return dir
}

const submissionsPath = (): string => join(app.getPath('userData'), 'my-submissions.json')

/** Plans for sharing that were checked, kept until they are written, so the sent list can be filled in. */
const checkedPlans = new Map<string, { sent: Omit<Sent, 'day' | 'issue'> }>()

function today(): string {
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

export function registerLibraryHandlers(deps: SavesDeps): void {
  ipcMain.handle('library:load', (): Promise<LibraryLoad> => load())

  /** Downloads one listed item, checks it, puts it through the shared-save checks, and returns its preview. */
  ipcMain.handle('library:take', async (_event: IpcMainInvokeEvent, id: unknown, cardId: unknown): Promise<{ ok: true; view: OpenView; openId: string } | { ok: false; reason: string }> => {
    if (typeof id !== 'string' || !ID.test(id)) return { ok: false, reason: 'That entry is not in the list.' }
    const item = lastItems.get(id)
    if (!item) return { ok: false, reason: 'Refresh the list first, then choose the save again.' }
    const got = await downloadItem(fetchFn, base(), item)
    if (!got.ok) return { ok: false, reason: problemSentence(got.problem) }
    const dir = await tempDir()
    const temp = join(dir, `${randomBytes(10).toString('hex')}.zip`)
    try {
      await writeFile(temp, got.bytes)
      const drive = typeof cardId === 'string' ? await deps.findDrive(cardId) : null
      const opened = await openSharedFile(drive, temp)
      if (!opened.ok) return { ok: false, reason: opened.reason }
      // The file must be the listed console. Anything else is refused, never put on the card.
      if (opened.view.console !== item.console) return { ok: false, reason: 'The file is for another console than the list says, so it was refused.' }
      return { ok: true, view: opened.view, openId: opened.view.openId }
    } finally {
      await rm(temp, { force: true }).catch(() => undefined)
    }
  })

  /** The status of a save before it is shared. Reads the library's status only. Writes nothing. */
  ipcMain.handle('library:check', async (_event, planId: unknown): Promise<{ allowed: boolean; text: string } | null> => {
    if (typeof planId !== 'string' || !PLAN.test(planId)) return null
    const planned = readPlanned(planId)
    if (!planned) return null
    const checked = checkSharedBytes(planned.bytes)
    if (!checked.ok) return null
    const save = saveIdentity(checked.doc.console, checked.files.map((f) => f.data))
    const result = await checkBeforeShare(fetchFn, base(), save)
    checkedPlans.set(planId, {
      sent: { file: sha256Hex(planned.bytes), save, game: checked.doc.game.title, console: checked.doc.console }
    })
    return result
  })

  /** Remembers that a checked file was written, so it appears in My submissions. */
  ipcMain.handle('library:record', async (_event, planId: unknown): Promise<{ ok: boolean }> => {
    if (typeof planId !== 'string' || !PLAN.test(planId)) return { ok: false }
    const held = checkedPlans.get(planId)
    if (!held) return { ok: false }
    checkedPlans.delete(planId)
    await addSubmission(submissionsPath(), { ...held.sent, day: today(), issue: null })
    return { ok: true }
  })

  /** My submissions, each with its status looked up by its save identity. */
  ipcMain.handle('library:mine', async () => {
    const list = await readSubmissions(submissionsPath())
    const lines: { sent: Sent; text: string; state: string; position: number | null; reason: string | null }[] = []
    let library: LibraryData | null = null
    if (list.items.length > 0 && base() !== '') {
      const loaded = await loadLibrary(fetchFn, base())
      library = loaded.ok ? loaded.data : null
    }
    for (const sent of list.items) {
      if (base() === '') {
        lines.push({ sent, text: problemSentence('not-open'), state: 'not-open', position: null, reason: null })
        continue
      }
      if (!library) {
        lines.push({ sent, text: knownSentence('couldnt-check'), state: 'couldnt-check', position: null, reason: null })
        continue
      }
      const found = await statusFor(fetchFn, base(), library.status, sent.save)
      if (!found.ok) {
        lines.push({ sent, text: knownSentence('couldnt-check'), state: 'couldnt-check', position: null, reason: null })
        continue
      }
      const state = knownState(found.entry, found.position)
      lines.push({ sent, text: knownSentence(state), state: state.kind, position: found.position, reason: state.kind === 'denied' ? state.reason : null })
    }
    return { setAside: list.setAside !== null, lines }
  })

  ipcMain.handle('library:forget', async (): Promise<{ ok: true }> => {
    await forgetSubmissions(submissionsPath())
    return { ok: true }
  })

  /** Opens a form on GitHub, filled in with the item's id. Nothing is sent by the app. */
  ipcMain.handle('library:report', async (_event, id: unknown): Promise<{ ok: boolean }> => {
    if (typeof id !== 'string' || !ID.test(id) || repo() === '') return { ok: false }
    const item = lastItems.get(id)
    if (!item) return { ok: false }
    const title = `Report: ${item.id}`
    const body = `Item id: ${item.id}\nSave identity: ${item.save}\n\nWhat is wrong with this save?\n`
    const url = `https://github.com/${repo()}/issues/new?title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`
    await shell.openExternal(url)
    return { ok: true }
  })

}
