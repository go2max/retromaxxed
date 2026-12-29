/**
 * The file count shown for a card, in plain words. A count is either exact, capped ("More than N"), or partial
 * (some partitions couldn't be opened, so the count only covers the rest). Only the number of files, never names.
 * Sentences here have no full stop at the end: the screen adds it, so no text ends with two.
 */

/** Counting stops here. Above it the count says "More than", so a big card never takes minutes to show. */
export const FILE_COUNT_CAP = 50_000

export interface FileCount {
  /** Files found, up to the cap. */
  files: number
  /** True when counting stopped at the cap, so the real number is higher. */
  capped: boolean
  /** Partitions that couldn't be opened or read, by their label or number. */
  unreadable: string[]
}

/** The words for a count. Exact below 1,000, "About" rounded to the thousand above, "More than" at the cap. */
export function fileCountWords(count: FileCount | null): string {
  if (count === null) return "Couldn't count the files"
  let words: string
  if (count.capped) words = `More than ${FILE_COUNT_CAP.toLocaleString('en-US')} files`
  else if (count.files < 1000) words = count.files === 1 ? '1 file' : `${count.files} files`
  else words = `About ${(Math.round(count.files / 1000) * 1000).toLocaleString('en-US')} files`
  if (count.unreadable.length > 0) {
    const list = count.unreadable.join(', ')
    words += `. ${count.unreadable.length === 1 ? 'One partition' : `${count.unreadable.length} partitions`} (${list}) couldn't be opened here, so ${count.unreadable.length === 1 ? 'it is' : 'they are'} not counted`
  }
  return words
}

export interface ListedEntry {
  name: string
  isDir: boolean
  isFile: boolean
}

/** Reads one folder. Null when it can't be read. Injected so the walk can be tested with no disk. */
export type ListFolder = (path: string) => Promise<ListedEntry[] | null>

/** The partition parts the walk needs. mountPath null means the computer didn't mount it. */
export interface CountPart {
  label: string | null
  mountPath: string | null
  size: number | null
}

/**
 * Counts the files on a card's mounted partitions, down every folder, up to FILE_COUNT_CAP. Hidden names are not
 * counted. A partition that isn't mounted, or whose top folder can't be read, is listed in `unreadable`. A folder
 * further down that can't be read is skipped and also makes its partition "unreadable", so the count is never
 * shown as complete when it isn't. Folders are read one at a time.
 */
export async function countCardFiles(parts: CountPart[], list: ListFolder, cap = FILE_COUNT_CAP): Promise<FileCount> {
  let files = 0
  let capped = false
  const unreadable: string[] = []
  for (const [index, part] of parts.entries()) {
    const name = part.label?.trim() || `partition ${index + 1}`
    if (!part.mountPath) {
      if ((part.size ?? 0) > 0) unreadable.push(name)
      continue
    }
    const stack: string[] = [part.mountPath]
    let partOk = true
    let first = true
    while (stack.length > 0 && !capped) {
      const dir = stack.pop()!
      const entries = await list(dir)
      if (entries === null) {
        partOk = false
        if (first) break
        continue
      }
      first = false
      for (const e of entries) {
        if (e.name.startsWith('.') || e.name.startsWith('._')) continue
        if (e.isDir) stack.push(`${dir}/${e.name}`)
        else if (e.isFile) {
          files++
          if (files > cap) {
            capped = true
            break
          }
        }
      }
    }
    if (!partOk) unreadable.push(name)
  }
  return { files: capped ? cap : files, capped, unreadable }
}
