import { openGameFile, type OpenedSource } from './game-inner'
import { RELEASE_FOLDERS } from './game-release'
import { readCue } from './ps1-disc'

/*
 * Opens the bytes a game's release is read from (issue #382): the game file itself, or for a PlayStation .cue sheet
 * the .bin it names, in the same folder. Refuses zip and 7z files (not read yet) and consoles with no release reader.
 * Only the names in the sheet are used, and only a plain file in the same folder is opened.
 */

/** Why the game itself was not read. Shown to the person, never guessed. */
export type NotReadWhy = 'zip' | 'seven-zip' | 'no-reader' | 'unreadable'

export type ReleaseSource = { ok: true; opened: OpenedSource } | { ok: false; why: NotReadWhy }

const SHEET_MAX_BYTES = 64 * 1024
const PS1_IMAGE = /\.(iso|img|bin)$/i

/**
 * `root` is the games folder, `gameId` the game's path from it with "/". Never builds a path from anything but the
 * id and the sheet's file name, and never follows a link.
 */
export async function openReleaseSource(root: string, gameId: string, consoleFolder: string, fileName: string): Promise<ReleaseSource> {
  if (/\.zip$/i.test(fileName)) return { ok: false, why: 'zip' }
  if (/\.7z$/i.test(fileName)) return { ok: false, why: 'seven-zip' }
  const folder = consoleFolder.toLowerCase()
  if (!RELEASE_FOLDERS.has(folder)) return { ok: false, why: 'no-reader' }
  const path = `${root}/${gameId}`
  if (folder !== 'psx') {
    const opened = await openGameFile(path).catch(() => null)
    return opened ? { ok: true, opened } : { ok: false, why: 'unreadable' }
  }
  if (/\.cue$/i.test(fileName)) {
    const sheet = await openGameFile(path).catch(() => null)
    if (!sheet) return { ok: false, why: 'unreadable' }
    let text: string
    try {
      text = (await sheet.src.read(0, Math.min(sheet.src.size, SHEET_MAX_BYTES))).toString('utf8')
    } catch {
      return { ok: false, why: 'unreadable' }
    } finally {
      await sheet.close()
    }
    const bin = readCue(text).files[0]?.name ?? null
    if (bin === null || !PS1_IMAGE.test(bin) || /[\\/:]/.test(bin) || bin === '..' || bin === '.') return { ok: false, why: 'no-reader' }
    const slash = gameId.lastIndexOf('/')
    const dir = slash >= 0 ? gameId.slice(0, slash + 1) : ''
    const image = await openGameFile(`${root}/${dir}${bin}`).catch(() => null)
    return image ? { ok: true, opened: image } : { ok: false, why: 'unreadable' }
  }
  if (!PS1_IMAGE.test(fileName)) return { ok: false, why: 'no-reader' }
  const opened = await openGameFile(path).catch(() => null)
  return opened ? { ok: true, opened } : { ok: false, why: 'unreadable' }
}
