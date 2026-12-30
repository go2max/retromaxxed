/*
 * The tool files this app expects in the tools folder of the games part (issue #386). Only these are named. A tool
 * is looked at by name: is it there, is it empty or all zeros (most likely cut off), or can't it be read.
 *
 * Nothing here is put back. The app keeps no checked copy of the tools folder (backups don't hold it), and no system
 * project in this app publishes checksums for its tools. So a missing or damaged tool is only named.
 *
 * The list is short on purpose: only the helper this app puts on the card. It is expected only when the app's own
 * folder is on the card, because that folder is made together with the helper. No other tool is named here.
 */
import { lstat, open } from 'node:fs/promises'

/** The app's own folder on the games part (the same name as FOLDER in handheld.ts, kept here to avoid a cycle). */
export const APP_FOLDER = 'rk3326-studio'

export interface ExpectedTool {
  /** The file name in the tools folder. Plain text from this app, never from a card. */
  name: string
  /** One plain sentence: what the file is for, in the words the person reads. */
  why: string
}

export const EXPECTED_TOOLS: readonly ExpectedTool[] = [
  { name: 'RK3326 Studio.sh', why: 'the helper this app puts in the Tools menu on the handheld' }
]

export type ToolState = 'present' | 'missing' | 'cut-off' | 'unreadable'

export interface ToolLine {
  name: string
  state: ToolState
  /** One plain sentence. */
  why: string
}

/** How much of a tool is read to see whether it is all zeros. Enough to tell a cut-off file. */
const HEAD_BYTES = 64 * 1024

const NOT_KEPT = 'Nothing is put back, because the app keeps no checked copy of the tools folder.'

async function headOf(path: string, bytes: number): Promise<Buffer> {
  const handle = await open(path, 'r')
  try {
    const buffer = Buffer.alloc(bytes)
    const { bytesRead } = await handle.read(buffer, 0, bytes, 0)
    return buffer.subarray(0, bytesRead)
  } finally {
    await handle.close()
  }
}

/** Looks at one tool file. Anything that can't be read is "unreadable", never "present". */
export async function checkToolFile(path: string, name: string): Promise<ToolLine> {
  let info
  try {
    info = await lstat(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { name, state: 'missing', why: `${name} is not on the card. ${NOT_KEPT}` }
    return { name, state: 'unreadable', why: `${name} couldn't be read, so it is not known whether it is damaged.` }
  }
  if (info.isSymbolicLink()) return { name, state: 'unreadable', why: `${name} is a link. Links are not followed, so it was not checked.` }
  if (!info.isFile()) return { name, state: 'unreadable', why: `${name} is not a file, so it was not checked.` }
  if (info.size === 0) return { name, state: 'cut-off', why: `${name} is empty, so it is most likely cut off. ${NOT_KEPT}` }
  let head: Buffer
  try {
    head = await headOf(path, Math.min(info.size, HEAD_BYTES))
  } catch {
    return { name, state: 'unreadable', why: `${name} couldn't be read, so it is not known whether it is damaged.` }
  }
  if (head.length === 0) return { name, state: 'unreadable', why: `${name} couldn't be read, so it is not known whether it is damaged.` }
  if (head.every((byte) => byte === 0)) return { name, state: 'cut-off', why: `${name} is all zeros, so it is most likely cut off. ${NOT_KEPT}` }
  return { name, state: 'present', why: `${name} is on the card and not empty. It is not compared with a copy.` }
}

/** Whether the app's own folder is on the games part: yes, no, or unknown when it can't be looked at. */
async function appFolderState(root: string): Promise<'yes' | 'no' | 'unknown'> {
  try {
    const info = await lstat(`${root}/${APP_FOLDER}`)
    return info.isDirectory() ? 'yes' : 'no'
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'no' : 'unknown'
  }
}

/**
 * Checks the expected tool files in the tools folder of the games root. Reads only. Returns no lines when the app's
 * folder is not on the card, so no tool is expected there.
 */
export async function checkExpectedTools(root: string): Promise<ToolLine[]> {
  const folder = await appFolderState(root)
  if (folder === 'no') return []
  const lines: ToolLine[] = []
  for (const tool of EXPECTED_TOOLS) {
    if (folder === 'unknown') {
      lines.push({ name: tool.name, state: 'unreadable', why: `The app's folder couldn't be looked at, so ${tool.name} was not checked.` })
      continue
    }
    lines.push(await checkToolFile(`${root}/tools/${tool.name}`, tool.name))
  }
  return lines
}
