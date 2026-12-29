import { judgeSave } from './save-place'
import type { SaveEntry } from './save-list'

/*
 * "Would the emulator load the save there?" for a copy that is set aside. The rule is the one in save-place.ts
 * (judgeSave): a save is judged as it would sit after the move, beside the kept copy, with the kept copy's name.
 * This file only decides which files may move at all: battery saves (.sav or .srm), renamed to the kept copy's name.
 */

/** Battery-save extensions only. Save states, memory cards and anything else never move here. */
const SAVE_EXTENSIONS: ReadonlySet<string> = new Set(['.sav', '.srm'])

export type SaveFollow = { ok: true; newName: string } | { ok: false; reason: string }

/** Plain file name: no folders, no control characters, not empty. */
function plainName(name: string): boolean {
  return name.length > 0 && name.length <= 255 && !/[\\/:\u0000-\u001f]/.test(name) && name !== '.' && name !== '..'
}

/**
 * `saveName` is the save's file name in the game's folder, `bytes` its size. `setAsideFile` and `keptFile` are the
 * two copies' file names. Ok only when the save belongs to the set-aside copy by name and save-place judges it
 * "fits" at the kept copy's name.
 */
export function saveFollowFor(folder: string, saveName: string, bytes: number, setAsideFile: string, keptFile: string): SaveFollow {
  if (!plainName(saveName) || !plainName(keptFile)) return { ok: false, reason: 'A file name is not plain.' }
  const dot = saveName.lastIndexOf('.')
  if (dot <= 0) return { ok: false, reason: 'The save has no extension.' }
  const ext = saveName.slice(dot).toLowerCase()
  if (!SAVE_EXTENSIONS.has(ext)) return { ok: false, reason: 'Only battery saves move.' }
  const setAsideStem = setAsideFile.replace(/\.[^.]+$/, '')
  if (saveName.slice(0, dot) !== setAsideStem) return { ok: false, reason: 'The save is not named after this copy.' }
  const keptStem = keptFile.replace(/\.[^.]+$/, '')
  if (keptStem === '') return { ok: false, reason: 'The kept copy has no name.' }
  const newName = keptStem + saveName.slice(dot)
  const after: SaveEntry = {
    key: '',
    partition: '',
    folder,
    consoleName: folder,
    group: keptStem + saveName.slice(dot).replace(/\.[^.]*$/, ''),
    kind: 'in-game',
    game: keptStem,
    files: [{ rel: newName, bytes, sha256: null, zero: bytes === 0, tooBig: false, modifiedMs: 0 }],
    bytes,
    modifiedMs: 0,
    state: bytes === 0 ? 'empty' : 'ok'
  }
  const judged = judgeSave(after)
  if (judged.verdict !== 'fits') return { ok: false, reason: judged.reason }
  return { ok: true, newName }
}
