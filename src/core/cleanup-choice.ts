import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import type { CleanChoice } from './card-sweep'

/*
 * The one choice for this computer: whether to clear Mac leftover files from cards. Kept in the app's data folder.
 * A missing or damaged file means "ask", so the person is asked again rather than having cleaning switched on by mistake.
 */

const CHOICES = new Set<string>(['ask', 'always', 'never'])

/** Reads the saved choice. Anything unreadable or unknown is "ask". */
export async function readCleanChoice(file: string): Promise<CleanChoice> {
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8')) as { choice?: unknown }
    return typeof parsed?.choice === 'string' && CHOICES.has(parsed.choice) ? (parsed.choice as CleanChoice) : 'ask'
  } catch {
    return 'ask'
  }
}

/** Saves the choice. Written to a temporary file first, then renamed, so a crash never leaves half a file. */
export async function writeCleanChoice(file: string, choice: CleanChoice): Promise<boolean> {
  if (!CHOICES.has(choice)) return false
  const temp = `${file}.${process.pid}.tmp`
  try {
    await writeFile(temp, JSON.stringify({ choice }), 'utf8')
    await rename(temp, file)
    return true
  } catch {
    await rm(temp, { force: true }).catch(() => {})
    return false
  }
}
