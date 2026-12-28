import { createHash } from 'node:crypto'
import { lstat, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { consoleInfo } from './consoles'
import { type RenameMoveIn, type RenameTextIn } from './changes'
import { planRename, type MatchKind, type RenamePlan } from './rename-plan'

/*
 * Reads one console folder and turns a rename into what applyRename needs. Reads only. Every path it returns is
 * relative to the games partition (the folder first), with "/" separators, as the card has them.
 * A list, sheet or folder that can't be read stops the rename: it is never treated as empty.
 */

const MAX_FILES = 20_000
const MAX_TEXT_BYTES = 4 * 1024 * 1024
const SHEETS = /\.(cue|gdi|m3u)$/i

export interface RenamePreview {
  plan: RenamePlan
  /** The same moves and edits in the form applyRename takes. Empty when the plan refused. */
  moves: RenameMoveIn[]
  edits: RenameTextIn[]
  /** Plain-words summary for the window: card names only. */
  summary: { moves: { from: string; to: string }[]; edits: string[] }
}

class Unreadable extends Error {}

/** Every file under a console folder, with "/" paths relative to that folder. Links are skipped and never followed. */
async function walkFolder(base: string): Promise<{ files: string[]; links: number }> {
  const files: string[] = []
  let links = 0
  const walk = async (dir: string, rel: string): Promise<void> => {
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      throw new Unreadable('The folder could not be read.')
    }
    for (const entry of entries) {
      const abs = join(dir, entry.name)
      const r = rel ? `${rel}/${entry.name}` : entry.name
      const info = await lstat(abs).catch(() => null)
      if (!info) throw new Unreadable(`${r} could not be read.`)
      if (info.isSymbolicLink()) {
        links++
        continue
      }
      if (info.isDirectory()) await walk(abs, r)
      else if (info.isFile()) {
        files.push(r)
        if (files.length > MAX_FILES) throw new Unreadable('This folder has more files than this app checks at once.')
      }
    }
  }
  await walk(base, '')
  return { files, links }
}

async function readText(path: string): Promise<Buffer> {
  const info = await lstat(path).catch(() => null)
  const name = path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1)
  if (!info || !info.isFile()) throw new Unreadable(`${name} could not be read.`)
  if (info.size > MAX_TEXT_BYTES) throw new Unreadable(`${name} is too large to change safely.`)
  return readFile(path)
}

function sha(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex')
}

/**
 * Previews renaming one game in `folder` (a console folder on the card). `file` is its path inside that folder.
 * `newName` is the list's name with its extension. Never writes.
 */
export async function previewGameRename(options: {
  root: string
  folder: string
  file: string
  newName: string
  /** Set when the list matched the file's bytes. Leave out when the name comes from the file's own name. */
  matchedAs?: MatchKind
  nameFrom?: 'checksum' | 'number-prefix'
}): Promise<RenamePreview> {
  const { root, folder, file, newName, matchedAs, nameFrom } = options
  const empty = (refusal: string): RenamePreview => ({
    plan: { ok: false, refusals: [refusal], moves: [], edits: [], notes: [] },
    moves: [],
    edits: [],
    summary: { moves: [], edits: [] }
  })
  const info = consoleInfo(folder)
  const base = join(root, folder)
  let walked: { files: string[]; links: number }
  let gamelist: Buffer | null = null
  const sheets = new Map<string, string>()
  try {
    walked = await walkFolder(base)
    for (const f of walked.files) {
      if (f === 'gamelist.xml') gamelist = await readText(join(base, f))
      else if (SHEETS.test(f)) sheets.set(f, (await readText(join(base, f))).toString('utf8'))
    }
  } catch (error) {
    if (error instanceof Unreadable) return empty(error.message)
    throw error
  }
  // A sheet is read as UTF-8. If that would change its bytes, refuse rather than write a different file.
  for (const [f, text] of sheets) {
    const raw = await readFile(join(base, f))
    if (!Buffer.from(text, 'utf8').equals(raw)) return empty(`${f} is not plain UTF-8 text, so it is not changed.`)
  }
  if (gamelist && !Buffer.from(gamelist.toString('utf8'), 'utf8').equals(gamelist)) {
    return empty('gamelist.xml is not plain UTF-8 text, so the games are not renamed.')
  }

  const oldDot = file.lastIndexOf('.')
  const newDot = newName.lastIndexOf('.')
  const oldExt = oldDot > file.lastIndexOf('/') ? file.slice(oldDot).toLowerCase() : ''
  const newExt = newDot > 0 ? newName.slice(newDot).toLowerCase() : ''
  if (oldExt !== newExt) return empty('The list calls it a different kind of file, so it is not renamed.')
  const newStem = newName.slice(0, newDot > 0 ? newDot : newName.length)

  const plan = planRename({
    arcade: info?.arcade === true,
    file,
    newStem,
    matchedAs,
    nameFrom,
    files: walked.files,
    gamelist: gamelist ? gamelist.toString('utf8') : null,
    sheets
  })
  if (!plan.ok) return { plan, moves: [], edits: [], summary: { moves: [], edits: [] } }
  if (walked.links > 0) plan.notes.push(`${walked.links} link${walked.links === 1 ? '' : 's'} in this folder ${walked.links === 1 ? 'was' : 'were'} left alone.`)

  const stats = new Map<string, { size: number; mtimeMs: number }>()
  for (const m of plan.moves) {
    const info2 = await lstat(join(base, m.from))
    stats.set(m.from, { size: info2.size, mtimeMs: info2.mtimeMs })
  }
  const moves: RenameMoveIn[] = plan.moves.map((m) => ({
    from: `${folder}/${m.from}`,
    to: `${folder}/${m.to}`,
    expectSize: stats.get(m.from)!.size,
    expectMtimeMs: stats.get(m.from)!.mtimeMs
  }))
  const edits: RenameTextIn[] = []
  for (const e of plan.edits) {
    const raw = e.path === 'gamelist.xml' ? gamelist : await readFile(join(base, e.path))
    if (!raw) return empty(`${e.path} could not be read.`)
    edits.push({ path: `${folder}/${e.path}`, next: Buffer.from(e.after, 'utf8'), expectSha: sha(raw) })
  }
  return {
    plan,
    moves,
    edits,
    summary: {
      moves: moves.map((m) => ({ from: m.from, to: m.to })),
      edits: edits.map((e) => e.path)
    }
  }
}
