/**
 * Checks the port start scripts and port folders on the card for "not installed completely", from the bytes already on
 * the card only. Nothing is downloaded and nothing is changed. A certain problem is a script that is not text (zeros,
 * random bytes, an empty file), a script that names a folder that isn't there, or a folder whose files are all empty
 * or all zeros. A size that is an exact multiple of 8192 with the file ending mid-line is a hint only, never proof.
 */
import { lstat, open, readdir } from 'node:fs/promises'

export const HEAD_BYTES = 4096
const MAX_SCRIPT_BYTES = 256 * 1024
const MAX_FOLDER_FILES = 200

export const NOT_COMPLETE_ADVICE = 'This port was not installed completely. Install it again, and switch the handheld off with its menu.'

export interface PortFile {
  name: string
  size: number
  head: Buffer
  tail: Buffer
}

export type PortProblemCode = 'damaged-script' | 'missing-folder' | 'empty-folder' | 'folder-damaged' | 'maybe-cut'

export interface PortProblem {
  file: string
  code: PortProblemCode
  text: string
  hint: boolean
}

/** A text script: not empty, no zero bytes, mostly printable, and starts with "#!". */
export function scriptProblem(head: Buffer, size: number): string | null {
  if (size === 0 || head.length === 0) return 'The file is empty.'
  if (head.includes(0)) return 'The file holds zeros where text should be.'
  let odd = 0
  for (const b of head) if (b < 0x09 || (b > 0x0d && b < 0x20) || b === 0x7f) odd++
  if (odd > head.length / 20) return 'The file holds random bytes where text should be.'
  if (!head.subarray(0, 2).equals(Buffer.from('#!'))) return 'The file does not start with "#!", so it is not a start script.'
  return null
}

/** Folder names a script names, from "ports/NAME/" paths in its first few KB. */
export function referencedFolders(head: Buffer): string[] {
  const text = head.toString('utf8')
  const found = new Set<string>()
  for (const m of text.matchAll(/ports\/([^/"'`;\n\r]+)\//g)) {
    const name = m[1]!.trim()
    if (name.length > 0) found.add(name)
  }
  return [...found]
}

function allZero(head: Buffer, size: number): boolean {
  return size === 0 || (head.length > 0 && head.every((b) => b === 0))
}

/** The hint only: the size is an exact multiple of 8192 and the file ends in the middle of a line. */
function looksCut(size: number, tail: Buffer): boolean {
  return size > 0 && size % 8192 === 0 && tail.length > 0 && tail[tail.length - 1] !== 0x0a
}

/** The problems with one script, its folder of the same name, and the folders it names. */
export function checkPort(script: PortFile, folder: { name: string; files: PortFile[] } | null, presentFolders: Set<string>): PortProblem[] {
  const out: PortProblem[] = []
  const problem = scriptProblem(script.head, script.size)
  if (problem) out.push({ file: script.name, code: 'damaged-script', text: `${problem} ${NOT_COMPLETE_ADVICE}`, hint: false })
  for (const named of referencedFolders(script.head)) {
    if (!presentFolders.has(named)) {
      out.push({ file: script.name, code: 'missing-folder', text: `The script names the folder ${named}, which is not on the card. ${NOT_COMPLETE_ADVICE}`, hint: false })
    }
  }
  if (folder) {
    if (folder.files.length === 0) out.push({ file: folder.name, code: 'empty-folder', text: `The folder ${folder.name} is empty. ${NOT_COMPLETE_ADVICE}`, hint: false })
    else if (folder.files.every((f) => allZero(f.head, f.size))) {
      out.push({ file: folder.name, code: 'folder-damaged', text: `Every file in ${folder.name} is empty or all zeros. ${NOT_COMPLETE_ADVICE}`, hint: false })
    }
    const cut = folder.files.find((f) => looksCut(f.size, f.tail))
    if (cut) out.push({ file: cut.name, code: 'maybe-cut', text: `${cut.name} may be cut off: its size is a whole number of 8 KB blocks and it ends mid-line. This is only a hint.`, hint: true })
  }
  return out
}

async function readParts(path: string, size: number): Promise<{ head: Buffer; tail: Buffer } | null> {
  const info = await lstat(path).catch(() => null)
  if (!info || !info.isFile()) return null
  const handle = await open(path, 'r').catch(() => null)
  if (!handle) return null
  try {
    const head = Buffer.alloc(Math.min(HEAD_BYTES, size))
    await handle.read(head, 0, head.length, 0)
    const tailLen = Math.min(64, size)
    const tail = Buffer.alloc(tailLen)
    if (tailLen > 0) await handle.read(tail, 0, tailLen, size - tailLen)
    return { head, tail }
  } finally {
    await handle.close()
  }
}

/** Every port script and port folder in the ports folder of each mounted partition. Reads only; links are never followed. */
export async function scanPortFolders(partitions: { mountPath: string | null; label: string | null }[]): Promise<{ file: string; problems: PortProblem[] }[]> {
  const out: { file: string; problems: PortProblem[] }[] = []
  for (const part of partitions) {
    if (!part.mountPath) continue
    const dir = `${part.mountPath}/ports`
    let entries: { name: string; isFile: boolean; isDirectory: boolean }[]
    try {
      entries = (await readdir(dir, { withFileTypes: true })).map((e) => ({ name: e.name, isFile: e.isFile(), isDirectory: e.isDirectory() }))
    } catch {
      continue
    }
    const present = new Set(entries.filter((e) => e.isDirectory).map((e) => e.name))
    for (const script of entries.filter((e) => e.isFile && e.name.toLowerCase().endsWith('.sh')).slice(0, MAX_FOLDER_FILES)) {
      const path = `${dir}/${script.name}`
      const info = await lstat(path).catch(() => null)
      if (!info || !info.isFile() || info.size > MAX_SCRIPT_BYTES) continue
      const parts = await readParts(path, info.size)
      if (!parts) continue
      const base = script.name.replace(/\.sh$/i, '')
      let folder: { name: string; files: PortFile[] } | null = null
      if (present.has(base)) {
        const files: PortFile[] = []
        const listing = await readdir(`${dir}/${base}`, { withFileTypes: true }).catch(() => [])
        for (const f of listing.filter((x) => x.isFile()).slice(0, MAX_FOLDER_FILES)) {
          const fp = `${dir}/${base}/${f.name}`
          const fi = await lstat(fp).catch(() => null)
          if (!fi || !fi.isFile()) continue
          const fparts = await readParts(fp, fi.size)
          if (fparts) files.push({ name: f.name, size: fi.size, head: fparts.head, tail: fparts.tail })
        }
        folder = { name: base, files }
      }
      const problems = checkPort({ name: script.name, size: info.size, head: parts.head, tail: parts.tail }, folder, present)
      if (problems.length > 0) out.push({ file: `${part.label ?? 'card'}: ${script.name}`, problems })
    }
  }
  return out
}
