/**
 * Keeps the First start checklist's ticks and chosen system for each card, in the app's own data folder. Never on a card.
 * A damaged file is moved aside with a dated name (never deleted) and the list starts empty.
 */
import { app } from 'electron'
import { readFile, rename, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseTicks, serialiseTicks, type TickState } from '../core/first-start-ticks'

const FILE = 'first-start-ticks.json'
const file = (): string => join(app.getPath('userData'), FILE)

export interface SavedTicks {
  state: TickState | null
  /** True when the file was there but could not be read. It was moved aside; `aside` is its new name. */
  damaged: boolean
  aside: string | null
}

async function readAll(): Promise<{ cards: Record<string, TickState>; ok: boolean; text: string | null }> {
  const text = await readFile(file(), 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw new Error("The saved checklist ticks couldn't be read, so nothing was changed. Try again in a moment.")
  })
  return { ...parseTicks(text), text }
}

/** The saved state for one card key. Damaged file: moved aside, state null, damaged true. */
export async function loadTicks(key: string): Promise<SavedTicks> {
  const all = await readAll()
  if (all.ok) return { state: all.cards[key] ?? null, damaged: false, aside: null }
  const aside = await moveAside()
  return { state: null, damaged: true, aside }
}

async function moveAside(): Promise<string> {
  const name = `${file()}.damaged-${Date.now()}`
  await rename(file(), name)
  return name
}

/** Saves one card's state, or removes it (state null). Writes a temp file, reads it back, then renames over. */
export async function saveTicks(key: string, state: TickState | null): Promise<void> {
  const all = await readAll()
  if (!all.ok) await moveAside()
  const cards = all.ok ? { ...all.cards } : {}
  if (state === null) delete cards[key]
  else cards[key] = state
  await mkdir(app.getPath('userData'), { recursive: true })
  const temp = `${file()}.${process.pid}.tmp`
  const body = serialiseTicks(cards)
  await writeFile(temp, body, 'utf8')
  if ((await readFile(temp, 'utf8')) !== body) throw new Error('The saved ticks could not be read back')
  await rename(temp, file())
}
