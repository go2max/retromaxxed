/**
 * The practice run of "Set up my new cards": made-up cards as files in the app's own temporary folder.
 * The same steps, the same judging and the same saved-state code as the real flow (src/main/new-cards.ts). Only the
 * engines differ: a practice card is a file, so copy and write are chunked file copies with a pause between chunks,
 * which lets a stop and a pulled card show. No drive, no helper, no password window.
 */
import { existsSync, statSync } from 'node:fs'
import { mkdir, open, readFile, writeFile } from 'node:fs/promises'

import { join } from 'node:path'
import { createHash } from 'node:crypto'
import type { Drive } from '../core/types'
import { PRACTICE_CARDS, type NewCardsContext } from '../core/new-cards'
import type { NewCardsWork, WorkOutcome, WorkProgress, CopyRef } from './new-cards'
import { headHash, isOldCardRefused } from './new-cards'

const CHUNK = 1024 * 1024
/** A pause between chunks, so the progress bar and a stop can be seen. */
const PAUSE_MS = 250

const PATTERN = 0x5a

/** Practice cards that have been written: they show a made-up system layout, as a written real card would. */
const writtenPractice = new Set<string>()
export function resetPracticeWritten(): void {
  writtenPractice.clear()
}

/** The made-up cards, as drives the flow can find. Only the id, size and partitions are used. */
export function practiceDrive(id: string): Drive | null {
  const card = PRACTICE_CARDS.find((c) => c.id === id)
  if (!card) return null
  const hasLayout = id === 'practice-old' || writtenPractice.has(id)
  return {
    id,
    name: card.name,
    size: card.bytes,
    bus: null,
    removable: true,
    system: false,
    partitions: hasLayout ? [{ label: 'BOOT', filesystem: 'vfat', size: 1024 * 1024, mountPath: null }, { label: 'ROMS', filesystem: 'exfat', size: card.bytes - 1024 * 1024, mountPath: null }] : []
  }
}

export const PRACTICE_CONTEXT: NewCardsContext = { minSystemBytes: 4 * 1024 * 1024, minGamesBytes: 4 * 1024 * 1024 }

export function practiceFolderOf(tempRoot: string): string {
  return join(tempRoot, 'rk3326-new-cards-practice')
}

/**
 * Creates the made-up cards that are not there yet. Never rewrites one: the page asks again while a step runs, and a
 * card being written has a size that is not final yet, so a size check here would overwrite the write in progress.
 */
export async function ensurePracticeCards(folder: string): Promise<void> {
  await mkdir(folder, { recursive: true })
  // The old card's look: the menu's parts, as small folders. The new card gets a copy of each.
  for (const part of ['tools', 'bios', 'themes', 'rk3326-studio']) {
    await mkdir(join(folder, 'look-old', part), { recursive: true })
    await writeFile(join(folder, 'look-old', part, 'made-up.txt'), `${part} of the old card\n`)
  }
  for (const card of PRACTICE_CARDS) {
    const path = join(folder, `${card.id}.img`)
    if (existsSync(path)) continue
    const bytes = Buffer.alloc(card.bytes, PATTERN)
    // A different start for each card, so the copies can be told apart by their first MB.
    bytes.writeUInt32BE(card.bytes, 0)
    bytes.write(card.id, 8, 'utf8')
    await writeFile(path, bytes)
  }
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms))
}

/** Copies `bytes` of `from` to `to` in chunks. Checks for a pulled card and a stop between chunks. */
async function chunkedCopy(
  from: string,
  to: string,
  bytes: number,
  stage: 'reading' | 'writing',
  progress: WorkProgress,
  signal: AbortSignal,
  pulled: () => boolean
): Promise<{ result: 'done' | 'stopped' | 'pulled'; done: number }> {
  const src = await open(from, 'r')
  // A card is written in place: 'w' would empty it before the first byte, so a stop there would change the card.
  const dst = await open(to, stage === 'writing' ? 'r+' : 'w')
  try {
    const buffer = Buffer.alloc(CHUNK)
    let done = 0
    while (done < bytes) {
      if (signal.aborted) return { result: 'stopped', done }
      if (pulled()) return { result: 'pulled', done }
      const want = Math.min(CHUNK, bytes - done)
      const { bytesRead } = await src.read(buffer, 0, want, done)
      if (bytesRead !== want) return { result: 'stopped', done }
      await dst.write(buffer, 0, want, done)
      done += want
      progress({ stage, done, total: bytes } as Parameters<WorkProgress>[0])
      await sleep(PAUSE_MS * 2)
    }
    await dst.sync()
    return { result: 'done', done }
  } finally {
    await src.close()
    await dst.close()
  }
}

/** The practice copy's own account: nothing written before the first byte, partly written after it. */
const writtenTouched = (written: number): 'no' | 'partly' => (written > 0 ? 'partly' : 'no')

/** SHA-256 of the first `bytes` of a file: the part that was written, not the rest of a bigger card. */
async function fileHash(path: string, bytes?: number): Promise<string | null> {
  try {
    const data = await readFile(path)
    return createHash('sha256').update(bytes === undefined ? data : data.subarray(0, bytes)).digest('hex')
  } catch {
    return null
  }
}

/** The practice engines. `pulled` says whether the made-up card is out of the pretend reader right now. */
export function makePracticeWork(folder: string, pulled: (id: string) => boolean): NewCardsWork {
  const pathOf = (id: string): string => join(folder, `${id}.img`)
  const copyPath = join(folder, 'practice-old-copy.img')
  const firstMbHash = (path: string): Promise<string | null> => headHash(() => open(path, 'r'))
  return {
    async layoutOf(drive) {
      return drive.partitions.length > 0 ? 'system' : 'empty'
    },
    async copyIsGood(copy) {
      try {
        if (statSync(copy.file).size !== copy.cardBytes) return false
      } catch {
        return false
      }
      return (await firstMbHash(copy.file)) === copy.head
    },
    async copyOld(drive, _folder, progress, signal): Promise<WorkOutcome> {
      if (pulled(drive.id)) return { status: 'pulled', touched: 'no' }
      const { result } = await chunkedCopy(pathOf(drive.id), copyPath, drive.size ?? 0, 'reading', progress, signal, () => pulled(drive.id))
      if (result !== 'done') return result === 'pulled' ? { status: 'pulled', touched: 'no' } : { status: 'stopped', touched: 'no' }
      const head = await firstMbHash(copyPath)
      const checked = (await fileHash(copyPath)) === (await fileHash(pathOf(drive.id)))
      return { status: 'done', checked, head, file: copyPath }
    },
    async writeSystem(drive, copy: CopyRef, progress, signal): Promise<WorkOutcome> {
      if (pulled(drive.id)) return { status: 'pulled', touched: 'no' }
      // The same refusal as the real write (src/main/new-cards.ts): the old card is never written over.
      // Practice ids are not device ids, so only the old-card rule is used here (the flash rules need device ids).
      if (isOldCardRefused(copy.source, drive)) return { status: 'failed', reason: 'source-card', touched: 'no' }
      const { result, done: written } = await chunkedCopy(copy.file, pathOf(drive.id), copy.cardBytes, 'writing', progress, signal, () => pulled(drive.id))
      if (result !== 'done') return result === 'pulled' ? { status: 'pulled', touched: writtenTouched(written) } : { status: 'stopped', touched: writtenTouched(written) }
      // Only the written part is compared: the card can be bigger than the copy.
      const checked = (await fileHash(copy.file, copy.cardBytes)) === (await fileHash(pathOf(drive.id), copy.cardBytes))
      writtenPractice.add(drive.id)
      return { status: 'done', checked, head: null }
    },
    async writeGames(drive, _copy, _opts, progress, signal): Promise<WorkOutcome> {
      // The practice games card gets a small made-up games file, not the old card's content.
      if (pulled(drive.id)) return { status: 'pulled', touched: 'no' }
      const games = join(folder, 'practice-games.bin')
      await writeFile(games, Buffer.alloc(2 * CHUNK, 0x47))
      const { result, done: written } = await chunkedCopy(games, pathOf(drive.id), 2 * CHUNK, 'writing', progress, signal, () => pulled(drive.id))
      if (result !== 'done') return result === 'pulled' ? { status: 'pulled', touched: writtenTouched(written) } : { status: 'stopped', touched: writtenTouched(written) }
      const checked = (await fileHash(games, 2 * CHUNK)) === (await fileHash(pathOf(drive.id), 2 * CHUNK))
      return { status: 'done', checked, head: null }
    },
    async copyLook(drive, _copy, progress, signal) {
      // The practice look: the menu's parts are small made-up folders. Themes must come across too.
      if (signal.aborted) return { status: 'stopped' }
      progress({ stage: 'look', done: 0, total: 1 } as Parameters<WorkProgress>[0])
      const from = join(folder, 'look-old')
      const to = join(folder, `look-${drive.id}`)
      const parts = ['tools', 'bios', 'themes', 'rk3326-studio']
      await mkdir(to, { recursive: true })
      for (const part of parts) {
        if (!existsSync(join(from, part))) continue
        await mkdir(join(to, part), { recursive: true })
        await writeFile(join(to, part, 'made-up.txt'), `${part} copied for practice\n`)
      }
      progress({ stage: 'look', done: 1, total: 1 } as Parameters<WorkProgress>[0])
      if (existsSync(join(from, 'themes')) && !existsSync(join(to, 'themes'))) return { status: 'missing-themes' }
      return { status: 'done', notCopied: [] }
    },
    async eject() {
      // Nothing to eject: a file.
      return true
    },
    async measureCard() {
      return { status: 'not-measured', reason: 'Practice cards are files, so their speed is not measured.' }
    }
  }
}

