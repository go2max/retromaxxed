import { readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { plainText } from './shared-library'

/*
 * "My submissions": a list kept on this computer, in the app's data folder. It holds what this person sent: the
 * file's hash, the save's identity, the game, the day and the issue number when the share step knows it. No names,
 * no notes, no paths on the card. A damaged list is set aside (renamed), never silently replaced.
 */

export const SUBMISSIONS_FORMAT = 1
export const SUBMISSIONS_MAX = 500

export interface Sent {
  /** SHA-256 of the file that was written. */
  file: string
  /** The save's identity, used to look its status up. */
  save: string
  game: string
  console: string
  day: string
  issue: number | null
}

export type ReadSubmissions = { items: Sent[]; setAside: string | null }

const HEX64 = /^[0-9a-f]{64}$/
const DAY = /^\d{4}-\d{2}-\d{2}$/

function checkSent(raw: unknown): Sent | null {
  if (typeof raw !== 'object' || raw === null) return null
  const r = raw as Record<string, unknown>
  if (typeof r['file'] !== 'string' || !HEX64.test(r['file'])) return null
  if (typeof r['save'] !== 'string' || !HEX64.test(r['save'])) return null
  if (typeof r['day'] !== 'string' || !DAY.test(r['day'])) return null
  const issue = r['issue']
  if (issue !== null && (typeof issue !== 'number' || !Number.isSafeInteger(issue) || issue < 1)) return null
  if (typeof r['console'] !== 'string' || !/^[a-z0-9][a-z0-9-]{0,39}$/.test(r['console'])) return null
  return {
    file: r['file'],
    save: r['save'],
    game: plainText(r['game'], 200) || 'Unnamed game',
    console: r['console'],
    day: r['day'],
    issue: issue === null ? null : (issue as number)
  }
}

/** Reads the list. A file that cannot be read as a list is renamed aside and the list starts again. */
export async function readSubmissions(path: string): Promise<ReadSubmissions> {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    // No list yet: empty. A list that is there but can't be read is never replaced silently.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { items: [], setAside: null }
    return setAside(path)
  }
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return setAside(path)
  }
  if (typeof data !== 'object' || data === null || (data as Record<string, unknown>)['format'] !== SUBMISSIONS_FORMAT || !Array.isArray((data as Record<string, unknown>)['items'])) {
    return setAside(path)
  }
  const items: Sent[] = []
  for (const raw of (data as { items: unknown[] }).items) {
    const sent = checkSent(raw)
    if (sent) items.push(sent)
  }
  return { items: newestFirst(items), setAside: null }
}

async function setAside(path: string): Promise<ReadSubmissions> {
  const aside = `${path}.damaged-${Date.now()}`
  await rename(path, aside).catch(() => undefined)
  return { items: [], setAside: aside }
}

export function newestFirst(items: Sent[]): Sent[] {
  return [...items].sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0))
}

/** Adds one sent file. The same file is listed once. Newest first, at most SUBMISSIONS_MAX. */
export async function addSubmission(path: string, sent: Sent): Promise<Sent[]> {
  const current = (await readSubmissions(path)).items
  const rest = current.filter((s) => s.file !== sent.file)
  const items = newestFirst([sent, ...rest]).slice(0, SUBMISSIONS_MAX)
  await writeList(path, items)
  return items
}

async function writeList(path: string, items: Sent[]): Promise<void> {
  const temp = `${path}.${process.pid}.tmp`
  await writeFile(temp, JSON.stringify({ format: SUBMISSIONS_FORMAT, items }, null, 2))
  await rename(temp, path)
}

/** Forgets the list. Only this list file is removed; nothing on the card. */
export async function forgetSubmissions(path: string): Promise<void> {
  await unlink(path).catch(() => undefined)
}
