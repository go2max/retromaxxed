import { createHash } from 'node:crypto'
import type { EmulatorChoice } from './game-check'
import { plainTextProblem } from './share-format'

/*
 * A "fix recipe": one small text file that says what worked for one exact game file. Pure: no card, no disk.
 * Reading refuses anything it does not know, so a recipe can only ask for an emulator from the app's own list,
 * a setting from the app's own list (none yet), or a small patch whose result checksum is known.
 * A recipe is for the exact file only. It is never matched by title.
 */

export const RECIPE_FORMAT = 'rk3326-fix-recipe'
export const RECIPE_VERSION = 1
/** Most changed bytes a patch may hold, added up over every piece. */
export const MAX_PATCH_BYTES = 4096
/** Most separate pieces a patch may hold. */
export const MAX_PATCH_PIECES = 256
/** Largest recipe file the app will read. A real recipe is a few hundred bytes. */
export const MAX_RECIPE_CHARS = 64 * 1024

/** The fixed list of reasons. Each has plain words the person sees. */
export const WHY_CHOICES = ['bad-file', 'wrong-emulator', 'bios', 'setting', 'patch', 'copy-protection'] as const
export type WhyChoice = (typeof WHY_CHOICES)[number]

export const WHY_WORDS: Record<WhyChoice, string> = {
  'bad-file': 'The game file is damaged or a bad copy.',
  'wrong-emulator': 'The game needs another emulator.',
  bios: 'A BIOS file is missing or wrong.',
  setting: 'The game needs a setting changed.',
  patch: 'A small change to the game file is needed.',
  'copy-protection': 'The game noticed it was a copy or was changed.'
}

/** The reason that copy protection can't be saved as a fix. Shown in place of saving. */
export const COPY_PROTECTION_REFUSAL =
  'Some games stop on purpose when they notice a copy or a change. That cannot be saved as a fix. Use a clean copy of your own cartridge.'

/**
 * Per-game settings this app knows how to set. Empty on purpose: a setting is only added once its per-game
 * location is shown from RetroArch's or the system's own docs or source. Until then, every setting is refused.
 */
export const KNOWN_SETTINGS: readonly string[] = []

export interface PatchPiece {
  offset: number
  /** Lower-case hex, two digits per byte, never empty. */
  hex: string
}

export type RecipeChange =
  | { type: 'emulator'; emulator: string; core: string | null }
  | { type: 'setting'; key: string; value: string }
  | { type: 'patch'; afterSha256: string; pieces: PatchPiece[] }

export interface FixRecipe {
  format: typeof RECIPE_FORMAT
  version: typeof RECIPE_VERSION
  /** The console folder, as the app names it (for example "gba"). */
  console: string
  /** The game's title, shown to people. Never used to match a file. */
  title: string
  /** The system, from the app's list of known systems, or "other". */
  system: string
  /** The exact file this recipe is for. Only this checksum matches. */
  file: { size: number; sha256: string }
  /** Where it broke, in the person's words. Short and plain. */
  brokeAt: string
  why: WhyChoice
  /** The system or emulator version the person tried it on. */
  emulatorVersion: string
  change: RecipeChange
  /** True only when the person said the spot got past. */
  confirmed: boolean
}

export type Refusal = { ok: false; reason: string }
export type Accepted<T> = { ok: true; value: T }

/** The game a recipe is read for. The console and the emulator choices come from the app, not the file. */
export interface RecipeContext {
  console: string
  emulatorChoices: EmulatorChoice[]
  /** Known system names from the app's list. "other" is always allowed as well. */
  systems: readonly string[]
}

const TOP_KEYS = ['format', 'version', 'console', 'title', 'system', 'file', 'brokeAt', 'why', 'emulatorVersion', 'change', 'confirmed']
const SHA_RE = /^[0-9a-f]{64}$/
const HEX_RE = /^(?:[0-9a-f]{2})+$/
const FOLDER_RE = /^[a-z0-9][a-z0-9-]{0,39}$/

/** SHA-256 of bytes, as lower-case hex. */
export function sha256Hex(bytes: Buffer | Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/** Looks at one game file twice. The two answers must match before anything is trusted. */
export function compareReads(first: { size: number; sha256: string }, second: { size: number; sha256: string }): 'same' | 'differs' {
  return first.size === second.size && first.sha256 === second.sha256 ? 'same' : 'differs'
}

/** Plain text by the share rules (no control or direction-changing characters), and no links. */
function plainText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null
  if (value.length === 0 || Array.from(value).length > max) return null
  if (plainTextProblem(value, false) !== null) return null
  if (/:\/\/|www\./i.test(value)) return null
  return value
}

/** A patch's pieces: at least one, in the file, not overlapping, within the byte and piece limits. */
export function checkPieces(pieces: unknown, fileSize: number): Accepted<PatchPiece[]> | Refusal {
  if (!Array.isArray(pieces)) return { ok: false, reason: 'The patch has no list of changes.' }
  if (pieces.length === 0) return { ok: false, reason: 'The patch changes nothing.' }
  if (pieces.length > MAX_PATCH_PIECES) return { ok: false, reason: `The patch has more than ${MAX_PATCH_PIECES} pieces, so it is refused.` }
  const out: PatchPiece[] = []
  let total = 0
  for (const raw of pieces) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { ok: false, reason: 'A patch piece has the wrong shape.' }
    const piece = raw as { offset?: unknown; hex?: unknown }
    if (Object.keys(piece).some((k) => k !== 'offset' && k !== 'hex')) return { ok: false, reason: 'A patch piece has an extra part.' }
    if (typeof piece.offset !== 'number' || !Number.isSafeInteger(piece.offset) || piece.offset < 0) {
      return { ok: false, reason: 'A patch piece has a place that is not a whole number.' }
    }
    if (typeof piece.hex !== 'string' || !HEX_RE.test(piece.hex)) return { ok: false, reason: 'A patch piece has bytes that are not valid hex.' }
    const length = piece.hex.length / 2
    if (piece.offset + length > fileSize) return { ok: false, reason: 'A patch piece goes past the end of the game file.' }
    total += length
    if (total > MAX_PATCH_BYTES) return { ok: false, reason: `The patch changes more than ${MAX_PATCH_BYTES} bytes, so it is refused.` }
    out.push({ offset: piece.offset, hex: piece.hex })
  }
  out.sort((a, b) => a.offset - b.offset)
  for (let i = 1; i < out.length; i++) {
    const prev = out[i - 1]!
    if (prev.offset + prev.hex.length / 2 > out[i]!.offset) return { ok: false, reason: 'Two patch pieces overlap.' }
  }
  return { ok: true, value: out }
}

function checkChange(raw: unknown, file: { size: number }, context: RecipeContext): Accepted<RecipeChange> | Refusal {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { ok: false, reason: 'The fix has no change to make.' }
  const change = raw as Record<string, unknown>
  switch (change.type) {
    case 'emulator': {
      if (Object.keys(change).some((k) => k !== 'type' && k !== 'emulator' && k !== 'core')) return { ok: false, reason: 'The emulator part has an extra part.' }
      const emulator = change.emulator
      const core = change.core ?? null
      if (typeof emulator !== 'string' || (typeof core !== 'string' && core !== null)) return { ok: false, reason: 'The emulator name is not the right kind of text.' }
      const known = context.emulatorChoices.some((c) => c.emulator === emulator && c.core === core)
      if (!known) return { ok: false, reason: 'This emulator is not one the app knows for this console.' }
      return { ok: true, value: { type: 'emulator', emulator, core } }
    }
    case 'setting': {
      const key = typeof change.key === 'string' ? change.key : ''
      if (!KNOWN_SETTINGS.includes(key)) return { ok: false, reason: 'This setting is not one the app knows, so it is refused.' }
      return { ok: true, value: { type: 'setting', key, value: String(change.value) } }
    }
    case 'patch': {
      if (Object.keys(change).some((k) => k !== 'type' && k !== 'afterSha256' && k !== 'pieces')) return { ok: false, reason: 'The patch part has an extra part.' }
      if (typeof change.afterSha256 !== 'string' || !SHA_RE.test(change.afterSha256)) return { ok: false, reason: 'The patch has no valid result checksum.' }
      const pieces = checkPieces(change.pieces, file.size)
      if (!pieces.ok) return pieces
      return { ok: true, value: { type: 'patch', afterSha256: change.afterSha256, pieces: pieces.value } }
    }
    default:
      return { ok: false, reason: 'The fix asks for something this app does not know how to do, so it is refused.' }
  }
}

/**
 * Reads a recipe file's text. Refuses with a plain reason for anything not understood: wrong format, a newer
 * version, extra parts, links or paths, wrong types, an emulator or setting not on the app's lists, a copy
 * protection reason, and an unsafe patch. Never reads the game itself.
 */
export function readRecipe(text: string, context: RecipeContext): Accepted<FixRecipe> | Refusal {
  if (text.length > MAX_RECIPE_CHARS) return { ok: false, reason: 'This file is too large to be a fix.' }
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return { ok: false, reason: 'This file is not a fix recipe.' }
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return { ok: false, reason: 'This file is not a fix recipe.' }
  const obj = data as Record<string, unknown>
  if (obj.format !== RECIPE_FORMAT) return { ok: false, reason: 'This file is not a fix recipe.' }
  if (typeof obj.version !== 'number') return { ok: false, reason: 'This fix has no version number.' }
  if (obj.version > RECIPE_VERSION) return { ok: false, reason: 'This fix was made by a newer version of the app, so it cannot be used here.' }
  if (obj.version !== RECIPE_VERSION) return { ok: false, reason: 'This fix has a version the app does not know.' }
  if (Object.keys(obj).some((k) => !TOP_KEYS.includes(k))) return { ok: false, reason: 'This fix has a part the app does not know, so it is refused.' }

  if (typeof obj.console !== 'string' || !FOLDER_RE.test(obj.console)) return { ok: false, reason: 'The console is not one the app knows.' }
  if (obj.console !== context.console) return { ok: false, reason: 'This fix is for a different console.' }

  const title = plainText(obj.title, 200)
  if (title === null) return { ok: false, reason: 'The game title is missing or not plain text.' }

  const file = obj.file as { size?: unknown; sha256?: unknown } | undefined
  if (typeof file !== 'object' || file === null || Array.isArray(file) || Object.keys(file).some((k) => k !== 'size' && k !== 'sha256')) {
    return { ok: false, reason: 'The game file details are missing.' }
  }
  if (typeof file.size !== 'number' || !Number.isSafeInteger(file.size) || file.size <= 0) return { ok: false, reason: 'The game file size is not valid.' }
  if (typeof file.sha256 !== 'string' || !SHA_RE.test(file.sha256)) return { ok: false, reason: 'The game file checksum is not valid.' }

  const brokeAt = plainText(obj.brokeAt, 120)
  if (brokeAt === null) return { ok: false, reason: 'The "where it broke" words are missing or not plain text.' }

  if (typeof obj.why !== 'string' || !(WHY_CHOICES as readonly string[]).includes(obj.why)) return { ok: false, reason: 'The reason is not one from the list.' }
  if (obj.why === 'copy-protection') return { ok: false, reason: COPY_PROTECTION_REFUSAL }

  const system = typeof obj.system === 'string' && (obj.system === 'other' || context.systems.includes(obj.system)) ? obj.system : null
  if (system === null) return { ok: false, reason: 'The system is not one the app knows.' }

  const emulatorVersion = plainText(obj.emulatorVersion, 60)
  if (emulatorVersion === null) return { ok: false, reason: 'The emulator version is missing or not plain text.' }

  if (typeof obj.confirmed !== 'boolean') return { ok: false, reason: 'The "did it work" answer is missing.' }

  const change = checkChange(obj.change, { size: file.size }, context)
  if (!change.ok) return change

  return {
    ok: true,
    value: {
      format: RECIPE_FORMAT,
      version: RECIPE_VERSION,
      console: obj.console,
      title,
      system,
      file: { size: file.size, sha256: file.sha256 },
      brokeAt,
      why: obj.why as WhyChoice,
      emulatorVersion,
      change: change.value,
      confirmed: obj.confirmed
    }
  }
}

/**
 * Checks a recipe the app is about to save. A copy-protection reason is refused here too, so a recipe made in
 * the app cannot be saved that way. The same checks as reading apply.
 */
export function checkRecipeForSave(recipe: FixRecipe, context: RecipeContext): Accepted<string> | Refusal {
  if (recipe.why === 'copy-protection') return { ok: false, reason: COPY_PROTECTION_REFUSAL }
  if (!recipe.confirmed) return { ok: false, reason: 'Only a fix that got past the spot can be saved as a file.' }
  const text = recipeFileText(recipe)
  const back = readRecipe(text, context)
  return back.ok ? { ok: true, value: text } : back
}

/**
 * The exact text of the recipe file. Fixed key order, two spaces, a final newline. It has no file names, folders,
 * serial numbers or times: only the console, title, the file's size and SHA-256, and the change.
 */
export function recipeFileText(recipe: FixRecipe): string {
  const change =
    recipe.change.type === 'patch'
      ? { type: 'patch', afterSha256: recipe.change.afterSha256, pieces: recipe.change.pieces.map((p) => ({ offset: p.offset, hex: p.hex })) }
      : recipe.change
  const ordered = {
    format: recipe.format,
    version: recipe.version,
    console: recipe.console,
    title: recipe.title,
    system: recipe.system,
    file: { size: recipe.file.size, sha256: recipe.file.sha256 },
    brokeAt: recipe.brokeAt,
    why: recipe.why,
    emulatorVersion: recipe.emulatorVersion,
    change,
    confirmed: recipe.confirmed
  }
  return `${JSON.stringify(ordered, null, 2)}\n`
}

/**
 * Applies a patch's pieces to bytes that must be exactly the recipe's game file. The result must have the
 * recipe's result checksum, or nothing is returned. Size never changes: pieces only replace bytes.
 */
export function applyPatchPieces(
  source: Buffer,
  file: { size: number; sha256: string },
  change: { afterSha256: string; pieces: PatchPiece[] }
): Accepted<Buffer> | Refusal {
  if (source.length !== file.size || sha256Hex(source) !== file.sha256) {
    return { ok: false, reason: 'This is not the exact game file this fix is for, so nothing was changed.' }
  }
  const out = Buffer.from(source)
  for (const piece of change.pieces) {
    Buffer.from(piece.hex, 'hex').copy(out, piece.offset)
  }
  if (sha256Hex(out) !== change.afterSha256) {
    return { ok: false, reason: 'The patched copy does not have the checksum this fix expects, so it was not saved.' }
  }
  return { ok: true, value: out }
}
