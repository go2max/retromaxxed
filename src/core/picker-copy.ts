/**
 * Copies a chosen set of games into a new folder on the computer. The card is only read.
 *
 * Every file is written to a temporary name, flushed, read back and compared with its source, and only then given
 * its real name. Nothing is ever overwritten, no links are followed or made, and a file that is only partly written
 * is removed. Games that could not be copied are listed with the reason.
 */
import { createHash } from 'node:crypto'
import { lstat, mkdir, open, readdir, readFile, realpath, rename, rm, rmdir, statfs, stat } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import { scanGameList } from './gamelist-edit'
import { CHOICES_ALLOWANCE, CONSOLE_ALLOWANCE, countedOf, type Choices } from './picker-select'
import type { PickerCandidate } from './picker-scan'

export type NotCopiedReason = 'card-removed' | 'disk-full' | 'cancelled' | 'changed' | 'failed'

export interface NotCopied {
  id: string
  title: string
  reason: NotCopiedReason
}

export interface CopyInput {
  /** The card's games partitions, as computer paths. A destination inside any of them is refused. */
  cardRoots: string[]
  picks: PickerCandidate[]
  choices: Choices
  /** The folder the person picked. The new folder is made inside it. */
  parent: string
  signal: AbortSignal
  progress(done: number, total: number): void
  now: Date
  /**
   * Tests only: called before each file is copied. It can take the card away, stop the copy, or return an error to
   * stand in for a failed write (such as a full disk).
   */
  beforeFile?: (path: string) => void | Error | Promise<void | Error>
  /** Tests only: the free space to use instead of the disk's own figure. */
  freeBytes?: number
}

export type CopyOutcome =
  | { status: 'refused'; reason: string }
  | {
      status: 'done' | 'partly' | 'failed'
      folder: string
      copied: string[]
      counted: number
      bytes: number
      notCopied: NotCopied[]
      notes: string[]
    }

const BUFFER = 1024 * 1024
const POCKET_NAME = 'Pocket library'
/** Free space kept back on top of what is copied. */
const SPACE_MARGIN = 0.05

/** "Pocket library 2026-12-27", or with a number if that folder is already there. */
export function folderNameFor(now: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${POCKET_NAME} ${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

/** Whether a path is the same as, or inside, one of the card's folders. Links are resolved first. */
async function onCard(path: string, cardRoots: string[]): Promise<boolean> {
  const target = await realpath(path).catch(() => resolve(path))
  for (const root of cardRoots) {
    const card = await realpath(root).catch(() => resolve(root))
    if (target === card || target.startsWith(card.endsWith(sep) ? card : card + sep)) return true
  }
  return false
}

function plainFailure(error: unknown, signal: AbortSignal): NotCopiedReason {
  if (signal.aborted) return 'cancelled'
  const code = (error as NodeJS.ErrnoException)?.code
  if (code === 'ENOSPC' || code === 'EDQUOT') return 'disk-full'
  return 'failed'
}

const REASON_TEXT: Record<NotCopiedReason, string> = {
  'card-removed': 'The card was taken out before this was copied.',
  'disk-full': "The computer's disk filled up before this was copied.",
  cancelled: 'Stopped before this was copied.',
  changed: 'The card changed since the list was made. Pick again.',
  failed: "This couldn't be copied."
}

/** Copies one file: temporary name, flush, read back and compare, then its real name. Never overwrites. */
async function copyFile(src: string, dst: string, expectSize: number, signal: AbortSignal): Promise<'ok' | 'changed' | 'exists'> {
  const info = await lstat(src)
  if (!info.isFile() || info.size !== expectSize) return 'changed'
  await mkdir(dirname(dst), { recursive: true })
  const tmp = `${dst}.part-${process.pid}-${Math.random().toString(36).slice(2, 8)}`
  const out = await open(tmp, 'wx')
  let written = false
  try {
    const input = await open(src, 'r')
    const hash = createHash('sha256')
    try {
      const buffer = Buffer.alloc(BUFFER)
      for (;;) {
        if (signal.aborted) throw Object.assign(new Error('stopped'), { name: 'AbortError' })
        const { bytesRead } = await input.read(buffer, 0, BUFFER, null)
        if (bytesRead === 0) break
        const chunk = buffer.subarray(0, bytesRead)
        hash.update(chunk)
        let at = 0
        while (at < bytesRead) at += (await out.write(chunk, at, bytesRead - at, null)).bytesWritten
      }
    } finally {
      await input.close()
    }
    await out.sync()
    await out.close()
    written = true
    const check = createHash('sha256')
    const back = await open(tmp, 'r')
    try {
      const buffer = Buffer.alloc(BUFFER)
      for (;;) {
        const { bytesRead } = await back.read(buffer, 0, BUFFER, null)
        if (bytesRead === 0) break
        check.update(buffer.subarray(0, bytesRead))
      }
    } finally {
      await back.close()
    }
    if (check.digest('hex') !== hash.digest('hex')) throw new Error('read back differs')
    if ((await stat(tmp)).size !== expectSize) throw new Error('read back size differs')
    if (await lstat(dst).then(() => true, () => false)) {
      await rm(tmp, { force: true })
      return 'exists'
    }
    await rename(tmp, dst)
    return 'ok'
  } catch (error) {
    if (!written) await out.close().catch(() => {})
    await rm(tmp, { force: true }).catch(() => {})
    throw error
  }
}

/** Writes a text file the same way: temporary name, read back and compare, then its real name. */
async function writeText(path: string, text: string, expect: (readBack: string) => boolean): Promise<boolean> {
  const tmp = `${path}.part-${process.pid}-${Math.random().toString(36).slice(2, 8)}`
  try {
    await writeAndSync(tmp, text)
    const back = await readFile(tmp, 'utf8')
    if (back !== text || !expect(back)) throw new Error('read back differs')
    if (await lstat(path).then(() => true, () => false)) throw new Error('exists')
    await rename(tmp, path)
    return true
  } catch {
    await rm(tmp, { force: true }).catch(() => {})
    return false
  }
}

async function writeAndSync(path: string, text: string): Promise<void> {
  const handle = await open(path, 'wx')
  try {
    await handle.writeFile(text, 'utf8')
    await handle.sync()
  } finally {
    await handle.close()
  }
}

interface ConsoleGameList {
  text: string
  header: string
  footer: string
  indent: string
  eol: string
}

/** The text before the first game entry, after the last, and the layout between entries. Null when the list has no entries. */
function gameListShape(text: string): ConsoleGameList | null {
  const entries = scanGameList(text)
  if (entries.length === 0) return null
  const first = entries[0]!
  const last = entries[entries.length - 1]!
  const lineStart = text.lastIndexOf('\n', first.start - 1) + 1
  const between = text.slice(lineStart, first.start)
  const indent = /^[ \t]*$/.test(between) ? between : ''
  return {
    text,
    header: text.slice(0, first.start),
    footer: text.slice(last.end),
    indent,
    eol: text.includes('\r\n') ? '\r\n' : '\n'
  }
}

/** Copies the picks. Returns what was copied and what was not, and why. Writes only under the new folder. */
export async function copyPicks(input: CopyInput): Promise<CopyOutcome> {
  const { picks, choices, signal } = input
  if (await onCard(input.parent, input.cardRoots)) {
    return { status: 'refused', reason: 'That folder is on the card. Choose a folder on your computer or on another drive.' }
  }
  const parentInfo = await stat(input.parent).catch(() => null)
  if (!parentInfo?.isDirectory()) return { status: 'refused', reason: "That folder can't be used. Choose another." }

  // Every game list the picks come from, read once.
  const lists = new Map<string, ConsoleGameList | null>()
  for (const pick of picks) {
    const key = `${pick.root}\u0000${pick.consoleFolder}`
    if (lists.has(key)) continue
    const text = await readFile(join(pick.root, pick.consoleFolder, 'gamelist.xml'), 'utf8').catch(() => null)
    lists.set(key, text === null ? null : gameListShape(text))
  }

  // The size the set counts as, and the free space it needs. Checked before anything is written.
  const counted = countedOf(picks)
  if (choices.totalBytes !== null && counted > choices.totalBytes) {
    return { status: 'refused', reason: 'The set is over the size limit. Untick a game and try again.' }
  }
  const consoleCount = new Set(picks.map((p) => p.consoleFolder)).size
  const needed = picks.reduce((sum, p) => sum + p.files.reduce((s, f) => s + f.size, 0), 0) + consoleCount * CONSOLE_ALLOWANCE + CHOICES_ALLOWANCE
  const space = await statfs(input.parent).catch(() => null)
  if (!space) return { status: 'refused', reason: "The free space there couldn't be checked. Choose another folder." }
  const free = input.freeBytes ?? Number(space.bavail) * Number(space.bsize)
  if (free < needed * (1 + SPACE_MARGIN)) {
    return { status: 'refused', reason: `There is not enough free space there. The copy needs about ${Math.ceil(needed / 1e6)} MB and there is ${Math.floor(free / 1e6)} MB.` }
  }

  // A new folder that nothing else uses. Never reuse one.
  let folder = folderNameFor(input.now)
  let dest = join(input.parent, folder)
  for (let n = 2; ; n++) {
    try {
      await mkdir(dest)
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || n > 99) {
        return { status: 'refused', reason: "A new folder couldn't be made there." }
      }
      folder = `${folderNameFor(input.now)} (${n})`
      dest = join(input.parent, folder)
    }
  }

  const copied: string[] = []
  const copiedSet = new Set<string>()
  const notCopied: NotCopied[] = []
  const notes: string[] = []
  const written: string[] = []
  // A file two games share is copied once. Sizes are counted once too, for the progress figure.
  const sizes = new Map<string, number>()
  for (const pick of picks) for (const f of pick.files) sizes.set(f.key, f.size)
  const total = [...sizes.values()].reduce((sum, n) => sum + n, 0)
  const doneKeys = new Set<string>()
  let done = 0
  let stop: NotCopiedReason | null = null
  const cardStillThere = async (root: string) => (await stat(root).then((s) => s.isDirectory(), () => false))

  for (const pick of picks) {
    if (stop) {
      notCopied.push({ id: pick.id, title: pick.title, reason: stop })
      continue
    }
    if (signal.aborted) stop = 'cancelled'
    let reason: NotCopiedReason | null = null
    const own: { key: string; path: string }[] = []
    for (const file of pick.files) {
      if (doneKeys.has(file.key)) continue
      if (signal.aborted) {
        reason = 'cancelled'
        break
      }
      if (!(await cardStillThere(pick.root))) {
        reason = 'card-removed'
        break
      }
      const src = join(pick.root, ...file.path.split('/'))
      const dst = join(dest, ...file.path.split('/'))
      try {
        const fault = await input.beforeFile?.(file.path)
        if (fault) throw fault
        const result = await copyFile(src, dst, file.size, signal)
        if (result === 'changed') reason = 'changed'
        else if (result === 'exists') reason = 'failed'
        else {
          written.push(dst)
          doneKeys.add(file.key)
          own.push({ key: file.key, path: dst })
        }
      } catch (error) {
        if (!(await cardStillThere(pick.root))) reason = 'card-removed'
        else reason = plainFailure(error, signal)
      }
      if (reason) break
      done += file.size
      input.progress(Math.min(done, total), total)
    }
    if (reason) {
      // A game missing one of its discs doesn't work, so the files this game did get are taken away again. They are
      // only ever files this copy has just made, by exact path. A file a finished game already uses isn't in this list.
      for (const file of own) {
        await rm(file.path, { force: true }).catch(() => {})
        doneKeys.delete(file.key)
      }
      notCopied.push({ id: pick.id, title: pick.title, reason })
      if (reason === 'card-removed' || reason === 'disk-full' || reason === 'cancelled') stop = reason
    } else {
      copied.push(pick.id)
      copiedSet.add(pick.id)
    }
  }

  // Game lists: only the entries of games that were copied, exactly as the original wrote them.
  const byConsole = new Map<string, PickerCandidate[]>()
  for (const pick of picks) {
    if (!copiedSet.has(pick.id) || pick.entry === null) continue
    const key = `${pick.root}\u0000${pick.consoleFolder}`
    const list = byConsole.get(key) ?? []
    list.push(pick)
    byConsole.set(key, list)
  }
  for (const [key, list] of byConsole) {
    const shape = lists.get(key)
    if (!shape) continue
    const folderName = list[0]!.consoleFolder
    const body = list.map((p) => p.entry!).join(shape.eol + shape.indent)
    const text = shape.header + body + shape.footer
    const path = join(dest, folderName, 'gamelist.xml')
    await mkdir(join(dest, folderName), { recursive: true })
    const expected = list.map((p) => p.entry!)
    const ok = await writeText(path, text, (back) => {
      const read = scanGameList(back).map((e) => back.slice(e.start, e.end))
      return read.length === expected.length && read.every((raw, i) => raw === expected[i])
    })
    if (ok) written.push(path)
    else notes.push(`The game list for ${folderName} couldn't be written, so its games show by file name.`)
  }

  // The choices, so the set can be built again.
  const record = {
    format: 1,
    seed: choices.seed,
    totalBytes: choices.totalBytes,
    perConsole: choices.perConsole,
    consoles: choices.consoles,
    oneVersion: choices.oneVersion,
    always: choices.always,
    never: choices.never,
    games: copied
  }
  const choicesPath = join(dest, 'pocket-library.json')
  if (await writeText(choicesPath, JSON.stringify(record, null, 2) + '\n', (back) => JSON.parse(back).format === 1)) written.push(choicesPath)
  else notes.push("The choices file couldn't be written. The list above is the record.")

  let bytes = 0
  for (const pick of picks) if (copiedSet.has(pick.id)) for (const f of pick.files) bytes += f.size

  if (copied.length === 0) {
    // Nothing was copied: take away what this copy wrote, by exact path, then the empty folders it made.
    for (const path of written) await rm(path, { force: true }).catch(() => {})
    await removeEmptyFolders(dest)
    const left = await stat(dest).then(() => true, () => false)
    notes.push(left ? 'Nothing was copied. The new folder is still there and empty, so you can delete it.' : 'Nothing was copied, so the new folder was removed.')
  }

  const status = copied.length === 0 ? 'failed' : notCopied.length === 0 ? 'done' : 'partly'
  return { status, folder, copied, counted, bytes, notCopied, notes: [...new Set(notes)] }
}

/** Removes folders below `dir` that are empty, and `dir` itself if it ends up empty. Never removes a file. */
async function removeEmptyFolders(dir: string): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  for (const e of entries) {
    if (e.isDirectory()) await removeEmptyFolders(join(dir, e.name))
  }
  await rmdir(dir).catch(() => {})
}

/** The plain sentence for a reason, for the window. */
export function reasonText(reason: NotCopiedReason): string {
  return REASON_TEXT[reason]
}
