import { readdir, readFile, stat } from 'node:fs/promises'
import { dtbsNamedInBootIni } from './identify'
import { inspect, summarize } from './dtb-inspect'
import { screenSizeFromSummary } from './picture-fill'

/*
 * The screen size this card's start-up files drive, read from the files in use (boot.ini names them). Only reads.
 * Null when the card has no usable size line: the screen is then "not known". Files that aren't in use never count.
 */

const MAX_DTB_BYTES = 4 * 1024 * 1024

export async function cardScreenSize(bootFolder: string): Promise<{ width: number; height: number } | null> {
  let names: string[]
  try {
    names = await readdir(bootFolder)
  } catch {
    return null
  }
  const iniName = names.find((n) => n.toLowerCase() === 'boot.ini')
  const ini = iniName ? await readFile(`${bootFolder}/${iniName}`, 'utf8').catch(() => '') : ''
  const active = dtbsNamedInBootIni(ini)
  for (const name of names.filter((n) => active.has(n.toLowerCase())).sort()) {
    const info = await stat(`${bootFolder}/${name}`).catch(() => null)
    if (!info?.isFile() || info.size > MAX_DTB_BYTES) continue
    const bytes = await readFile(`${bootFolder}/${name}`).catch(() => null)
    if (!bytes) continue
    const file = inspect(new Uint8Array(bytes), name)
    if (!file) continue
    const lines = summarize(file).groups.filter((g) => g.id === 'screen').flatMap((g) => g.lines)
    const size = screenSizeFromSummary(lines)
    if (size) return size
  }
  return null
}
