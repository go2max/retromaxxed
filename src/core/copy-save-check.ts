/*
 * "Would the emulator load the save there?" for a copy that is set aside. This is the one place that answers it.
 * The place-of-saves work (#383) may replace this file's rule: keep the function's shape, and the callers stay the same.
 *
 * The rule, most likely and not tried on a handheld: in these folders the emulator finds a battery save by the
 * game's file name without its extension. So a save "Tetra (USA).sav" is loaded for "Tetra (USA).gb", and renaming it
 * to "Tetra (Europe).sav" lets it load for "Tetra (Europe).gb". Any other case answers no.
 */

/** Folders where a battery save is found by the game's name (most likely; see the note above). */
const NAME_KEYED_FOLDERS: ReadonlySet<string> = new Set(['gb', 'gbc', 'gba', 'nes', 'snes'])
/** Battery-save extensions only. Save states, memory cards and anything else answer no. */
const SAVE_EXTENSIONS: ReadonlySet<string> = new Set(['.sav', '.srm'])

export type SaveFollow = { ok: true; newName: string } | { ok: false; reason: string }

/** Plain file name: no folders, no control characters, not empty. */
function plainName(name: string): boolean {
  return name.length > 0 && name.length <= 255 && !/[\\/:\u0000-\u001f]/.test(name) && name !== '.' && name !== '..'
}

/**
 * `saveName` is the save's file name in the game's folder. `setAsideFile` and `keptFile` are the two copies' file
 * names. Ok only when the save belongs to the set-aside copy by name and the emulator would find it by the kept copy's name.
 */
export function saveFollowFor(folder: string, saveName: string, setAsideFile: string, keptFile: string): SaveFollow {
  if (!NAME_KEYED_FOLDERS.has(folder.toLowerCase())) return { ok: false, reason: 'The emulator for this folder may not find a save by name.' }
  if (!plainName(saveName) || !plainName(keptFile)) return { ok: false, reason: 'A file name is not plain.' }
  const dot = saveName.lastIndexOf('.')
  if (dot <= 0) return { ok: false, reason: 'The save has no extension.' }
  const ext = saveName.slice(dot).toLowerCase()
  if (!SAVE_EXTENSIONS.has(ext)) return { ok: false, reason: 'Only battery saves move.' }
  const setAsideStem = setAsideFile.replace(/\.[^.]+$/, '')
  if (saveName.slice(0, dot) !== setAsideStem) return { ok: false, reason: 'The save is not named after this copy.' }
  const keptStem = keptFile.replace(/\.[^.]+$/, '')
  if (keptStem === '') return { ok: false, reason: 'The kept copy has no name.' }
  return { ok: true, newName: keptStem + saveName.slice(dot) }
}
