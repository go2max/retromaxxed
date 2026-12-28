import saveTypes from '../../data/save-types.json'

const EXTENSIONS: string[] = saveTypes.extensions
const PATTERNS: RegExp[] = saveTypes.patterns.map((p) => new RegExp(p))
const MEMORY_CARD_EXTENSIONS: string[] = saveTypes.memory_card_extensions
const STATE_PATTERNS: RegExp[] = saveTypes.save_state_patterns.map((p) => new RegExp(p))

/** The PSP folders whose whole contents are one save. Lower case. Every walk and every check uses this list. */
export const PSP_SAVE_FOLDERS: ReadonlySet<string> = new Set(saveTypes.psp_save_folders)

/** True for save, memory-card, savestate and savestate-thumbnail file names. Used by the backup and the game counter. */
export function isSaveFileName(name: string): boolean {
  const lower = name.toLowerCase()
  return EXTENSIONS.some((ext) => lower.endsWith(ext)) || PATTERNS.some((re) => re.test(lower))
}

/** What kind of save a save file is. Every save file name that isSaveFileName accepts has a kind, so none is "other". */
export function saveKindOf(name: string): 'in-game' | 'save-state' | 'memory-card' | null {
  if (!isSaveFileName(name)) return null
  const lower = name.toLowerCase()
  if (MEMORY_CARD_EXTENSIONS.some((ext) => lower.endsWith(ext))) return 'memory-card'
  const withoutPicture = lower.replace(/\.png$/, '')
  if (STATE_PATTERNS.some((re) => re.test(lower) || re.test(withoutPicture))) return 'save-state'
  return 'in-game'
}
