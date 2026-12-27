import saveTypes from '../../data/save-types.json'

const EXTENSIONS: string[] = saveTypes.extensions
const PATTERNS: RegExp[] = saveTypes.patterns.map((p) => new RegExp(p))

/** True for save, memory-card, savestate and savestate-thumbnail file names. Used by the backup and the game counter. */
export function isSaveFileName(name: string): boolean {
  const lower = name.toLowerCase()
  return EXTENSIONS.some((ext) => lower.endsWith(ext)) || PATTERNS.some((re) => re.test(lower))
}
