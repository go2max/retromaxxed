/**
 * Ports list. Reads the `ports` folder on the games partition and says, for each port: its launch script, its folder,
 * how much space the folder uses, whether it is "ready to run" or needs the person's own files, and what looks wrong.
 * Only reads. Nothing is written, run, moved or removed, and nothing goes online.
 *
 * Rules (issue #150, PortMaster's public packaging notes): a port is a launch .sh script in `ports/` plus a folder
 * with the same port, sometimes with a port.json beside it. port.json fields used here: `items` (file or folder names
 * the port needs), `rtr` (ready to run) and `attr.title`. Older ports may not have port.json, so the script's own
 * GAMEDIR line is the fallback. Anything that can't be matched is "unknown" and is never removed automatically.
 *
 * Names and text from port.json and scripts are untrusted: they are cleaned and cut short before they are shown.
 * Card paths in the result are relative to the ports folder and always use "/".
 */
import { constants, type Dirent, type Stats } from 'node:fs'
import { lstat, open, readdir, type FileHandle } from 'node:fs/promises'
import { isSaveFileName, PSP_SAVE_FOLDERS } from './saves'

/** A script or port.json bigger than this is read only in part, so it is not trusted for matching. */
export const TEXT_MAX_BYTES = 64 * 1024
/** Entries are handled in groups of this size so the folder is never opened all at once. */
export const GROUP_SIZE = 200
/** Names are cut to this many characters on screen. */
export const NAME_MAX_CHARS = 80

/** Folders that belong to PortMaster or the shared engines. They are never listed as ports. */
const NOT_PORTS: ReadonlySet<string> = new Set(['portmaster', 'autoinstall', 'libs', 'runtimes', 'utils', 'harbourmaster'])

export type PortStatus = 'ready' | 'needs-files' | 'unknown'
export type PortProblem = 'no-folder' | 'no-script' | 'missing-items' | 'port-json-unreadable' | 'shared-folder'

export interface PortRow {
  /** Cleaned display name: the title from port.json, else the script name without ".sh". */
  name: string
  /** Card path of the launch script, relative to ports/. Null for a folder with no script. */
  script: string | null
  /** Card path of the folder, relative to ports/. Null when no folder could be matched. */
  folder: string | null
  /** Bytes in the folder, measured from the file system. Null when the folder couldn't be fully read. */
  bytes: number | null
  fileCount: number
  status: PortStatus
  /** Plain sentences, the things to look at. */
  problems: PortProblem[]
  /** Names the port.json lists that are not on the card. */
  missingItems: string[]
  /** How the folder was matched, for the person to check. */
  matchedBy: 'port-json' | 'script-gamedir' | 'folder-name' | null
}

export interface PortsList {
  rows: PortRow[]
  /** Number of launch scripts found, including unknown ones. */
  scriptCount: number
  /** Number of folders found, not counting PortMaster and the shared folders. */
  folderCount: number
  /** False when the ports folder itself or some entries couldn't be read. Counts are then not complete. */
  complete: boolean
  /** Card paths (relative) that could not be read. */
  unreadable: string[]
  /** Card paths (relative) that are links. Links are never followed. */
  links: string[]
  /** Save files left in folders whose port is not on the card. Shown as one quiet line, never as a broken port. */
  leftoverSaves: number
}

/**
 * True for a file that stays on the card when a port is set aside: a save, a game list, or any file inside a PSP
 * save folder. Same rule as changes.ts (saves are never moved). `rel` is a card path with "/".
 */
export function isKeptSave(rel: string): boolean {
  const parts = rel.split('/')
  const name = parts[parts.length - 1] ?? ''
  if (isSaveFileName(name) || name.toLowerCase() === 'gamelist.xml') return true
  return parts.slice(0, -1).some((p) => PSP_SAVE_FOLDERS.has(p.toLowerCase()))
}

/** Cleans a name from a stranger's file: no control or bidi characters, no separators, short. */
export function cleanName(raw: string): string {
  const noControl = raw.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, ' ')
  const noSep = noControl.replace(/[\\/]+/g, ' ').replace(/\s+/g, ' ').trim()
  const chars = Array.from(noSep)
  return chars.length > NAME_MAX_CHARS ? `${chars.slice(0, NAME_MAX_CHARS - 1).join('')}…` : noSep
}

/** A plain file name from port.json items or a script's GAMEDIR. Returns null when it isn't a plain single name. */
export function plainName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const t = raw.trim().replace(/^\.\/+/, '').replace(/\/+$/, '')
  if (!t || t.length > 200 || t === '.' || t === '..') return null
  if (/[\\/\u0000-\u001f]/.test(t)) return null
  return t
}

/** Reads port.json text. Returns null when it is not a JSON object (the port is then flagged as unreadable). */
export function parsePortJson(text: string): { items: string[]; rtr: boolean | null; title: string | null } | null {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return null
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null
  const obj = data as Record<string, unknown>
  const items = Array.isArray(obj.items) ? obj.items.map(plainName).filter((x): x is string => x !== null) : []
  const rtr = typeof obj.rtr === 'boolean' ? obj.rtr : null
  const attr = obj.attr && typeof obj.attr === 'object' ? (obj.attr as Record<string, unknown>) : null
  const title = attr && typeof attr.title === 'string' ? cleanName(attr.title) : null
  return { items, rtr, title: title || null }
}

/** Finds the GAMEDIR a script sets, such as GAMEDIR=/roms/ports/foo. Returns the folder name, or null. */
export function gamedirOf(text: string): string | null {
  const m = /GAMEDIR\s*=\s*["']?[^\s"']*?\/?ports\/([^\s"'/;]+)/.exec(text)
  return m ? plainName(m[1]) : null
}

interface Entry {
  name: string
  kind: 'file' | 'dir' | 'link' | 'other'
}

/** Lists a folder without following links. Returns null when it can't be read. */
async function listDir(abs: string): Promise<Entry[] | null> {
  let dirents: Dirent[]
  try {
    dirents = await readdir(abs, { withFileTypes: true })
  } catch {
    return null
  }
  return dirents.map((d) => ({ name: d.name, kind: d.isSymbolicLink() ? 'link' : d.isDirectory() ? 'dir' : d.isFile() ? 'file' : 'other' }))
}

/** Size and file count of a folder, following no links. `complete` is false when any part couldn't be read. */
export async function measureFolder(abs: string): Promise<{ bytes: number; fileCount: number; complete: boolean }> {
  let bytes = 0
  let fileCount = 0
  let complete = true
  const stack = [abs]
  while (stack.length > 0) {
    const dir = stack.pop()!
    const entries = await listDir(dir)
    if (!entries) {
      complete = false
      continue
    }
    for (let i = 0; i < entries.length; i += GROUP_SIZE) {
      for (const e of entries.slice(i, i + GROUP_SIZE)) {
        const full = `${dir}/${e.name}`
        if (e.kind === 'dir') stack.push(full)
        else if (e.kind === 'file') {
          const st = await statOrNull(full)
          if (st) {
            bytes += st.size
            fileCount++
          } else complete = false
        }
        // Links are never followed, and special files are not part of a port's size.
      }
    }
  }
  return { bytes, fileCount, complete }
}

async function statOrNull(abs: string): Promise<Stats | null> {
  try {
    return await lstat(abs)
  } catch {
    return null
  }
}

/** Reads at most TEXT_MAX_BYTES of a file. Returns null when it can't be read. `truncated` says it was cut. */
async function readText(abs: string): Promise<{ text: string; truncated: boolean } | null> {
  let handle: FileHandle | null = null
  try {
    handle = await open(abs, constants.O_RDONLY)
    const st = await handle.stat()
    if (!st.isFile()) return null
    const len = Math.min(st.size, TEXT_MAX_BYTES)
    const buf = Buffer.alloc(len)
    await handle.read(buf, 0, len, 0)
    return { text: buf.toString('utf8'), truncated: st.size > TEXT_MAX_BYTES }
  } catch {
    return null
  } finally {
    await handle?.close().catch(() => {})
  }
}

/**
 * Lists the ports in one ports folder. `portsRoot` is the absolute path of the ports folder the computer opened.
 * Each row is built only from what was read: a folder that could not be measured has bytes null, never 0.
 */
export async function listPorts(portsRoot: string): Promise<PortsList> {
  const top = await listDir(portsRoot)
  if (!top) {
    return { rows: [], scriptCount: 0, folderCount: 0, complete: false, unreadable: [''], links: [], leftoverSaves: 0 }
  }
  const unreadable: string[] = []
  const links: string[] = []
  const scripts = top.filter((e) => e.kind === 'file' && e.name.toLowerCase().endsWith('.sh'))
  const folders = top.filter((e) => e.kind === 'dir' && !NOT_PORTS.has(e.name.toLowerCase()))
  for (const e of top) if (e.kind === 'link') links.push(e.name)

  // Read every script and every port.json in groups, then decide matches.
  const scriptInfo = new Map<string, { gamedir: string | null; text: string | null }>()
  for (let i = 0; i < scripts.length; i += GROUP_SIZE) {
    for (const s of scripts.slice(i, i + GROUP_SIZE)) {
      const r = await readText(`${portsRoot}/${s.name}`)
      if (!r) {
        unreadable.push(s.name)
        scriptInfo.set(s.name, { gamedir: null, text: null })
      } else {
        scriptInfo.set(s.name, { gamedir: gamedirOf(r.text), text: r.text })
      }
    }
  }

  type FolderInfo = { name: string; portJson: ReturnType<typeof parsePortJson> | 'unreadable' | null; listing: Entry[] | null }
  const folderInfo = new Map<string, FolderInfo>()
  for (let i = 0; i < folders.length; i += GROUP_SIZE) {
    for (const f of folders.slice(i, i + GROUP_SIZE)) {
      const abs = `${portsRoot}/${f.name}`
      const listing = await listDir(abs)
      if (!listing) unreadable.push(f.name)
      let portJson: FolderInfo['portJson'] = null
      const pj = listing?.find((e) => e.name.toLowerCase() === 'port.json' && e.kind === 'file')
      if (pj) {
        const r = await readText(`${abs}/${pj.name}`)
        if (!r || r.truncated) portJson = 'unreadable'
        else {
          const parsed = parsePortJson(r.text)
          portJson = parsed ?? 'unreadable'
        }
      }
      folderInfo.set(f.name, { name: f.name, portJson, listing })
    }
  }

  // Which folder each script claims. A folder claimed by two scripts is shared, and neither is set aside alone.
  const claims = new Map<string, string[]>()
  const rows: PortRow[] = []
  const claimed = new Set<string>()
  const matchFor = new Map<string, { folder: string; by: PortRow['matchedBy'] } | null>()
  for (const [scriptName, info] of scriptInfo) {
    const base = scriptName.slice(0, -3)
    let hit: { folder: string; by: PortRow['matchedBy'] } | null = null
    for (const [fname, fi] of folderInfo) {
      if (fi.portJson && fi.portJson !== 'unreadable' && fi.portJson.items.includes(scriptName)) {
        hit = { folder: fname, by: 'port-json' }
        break
      }
    }
    if (!hit && info.gamedir && folderInfo.has(info.gamedir)) hit = { folder: info.gamedir, by: 'script-gamedir' }
    if (!hit && folderInfo.has(base)) hit = { folder: base, by: 'folder-name' }
    matchFor.set(scriptName, hit)
    if (hit) {
      claimed.add(hit.folder)
      claims.set(hit.folder, [...(claims.get(hit.folder) ?? []), scriptName])
    }
  }

  for (const [scriptName, info] of scriptInfo) {
    const hit = matchFor.get(scriptName) ?? null
    const fi = hit ? folderInfo.get(hit.folder) : undefined
    const problems: PortProblem[] = []
    const missingItems: string[] = []
    let status: PortStatus = 'unknown'
    let name = scriptName.slice(0, -3)
    if (fi?.portJson && fi.portJson !== 'unreadable' && fi.portJson.title) name = fi.portJson.title
    if (hit && (claims.get(hit.folder)?.length ?? 0) > 1) problems.push('shared-folder')
    if (fi?.portJson === 'unreadable') problems.push('port-json-unreadable')
    if (fi && fi.portJson && fi.portJson !== 'unreadable') {
      for (const item of fi.portJson.items) {
        if (!(await exists(`${portsRoot}/${item}`)) && !(await exists(`${portsRoot}/${hit!.folder}/${item}`))) missingItems.push(item)
      }
      if (missingItems.length) problems.push('missing-items')
      if (fi.portJson.rtr === true) status = 'ready'
      else if (fi.portJson.rtr === false) status = 'needs-files'
    }
    // A script that names a folder which is not there is broken. A script with no folder and no GAMEDIR is unknown.
    if (!hit && info.gamedir) problems.push('no-folder')
    let bytes: number | null = null
    let fileCount = 0
    if (hit) {
      const m = await measureFolder(`${portsRoot}/${hit.folder}`)
      bytes = m.complete ? m.bytes : null
      fileCount = m.fileCount
      if (!m.complete) unreadable.push(`${hit.folder} (not fully read)`)
    }
    rows.push({
      name: cleanName(name),
      script: scriptName,
      folder: hit ? hit.folder : null,
      bytes,
      fileCount,
      status,
      problems: [...new Set(problems)],
      missingItems: missingItems.map(cleanName),
      matchedBy: hit ? hit.by : null
    })
  }

  // Folders with no script that belong to no port.
  let leftoverSaves = 0
  for (const fname of folderInfo.keys()) {
    if (claimed.has(fname)) continue
    // A folder that holds only saves (or nothing) is a leftover of a set-aside port: counted quietly, not a port.
    const onlySaves = await onlySavesIn(`${portsRoot}/${fname}`)
    if (onlySaves !== null) {
      leftoverSaves += onlySaves
      continue
    }
    const m = await measureFolder(`${portsRoot}/${fname}`)
    rows.push({
      name: cleanName(fname),
      script: null,
      folder: fname,
      bytes: m.complete ? m.bytes : null,
      fileCount: m.fileCount,
      status: 'unknown',
      problems: ['no-script'],
      missingItems: [],
      matchedBy: null
    })
  }

  rows.sort((a, b) => a.name.localeCompare(b.name))
  return {
    rows,
    scriptCount: scripts.length,
    folderCount: folders.length,
    complete: unreadable.length === 0,
    unreadable,
    links,
    leftoverSaves
  }
}

/** Number of save files in a folder when that folder holds nothing else (0 for an empty folder). Null otherwise. */
async function onlySavesIn(abs: string): Promise<number | null> {
  let count = 0
  const stack = [abs]
  while (stack.length > 0) {
    const dir = stack.pop()!
    const entries = await listDir(dir)
    if (!entries) return null
    for (const e of entries) {
      if (e.kind === 'dir') {
        // A PSP save folder's contents are one save: any file inside it counts as a save.
        if (PSP_SAVE_FOLDERS.has(e.name.toLowerCase())) count++
        else stack.push(`${dir}/${e.name}`)
      } else if (e.kind === 'file' && isSaveFileName(e.name)) count++
      else return null
    }
  }
  return count
}

async function exists(abs: string): Promise<boolean> {
  return (await statOrNull(abs)) !== null
}
