/*
 * Button layouts: which physical button the handheld sends for each RetroArch button. A layout is a whole table of the
 * 16 buttons (never a single change), so two buttons can't end up on the same physical button. The card holds one
 * line per layout: "scope<TAB>core<TAB>target<TAB>v0,v1,...,v15". The handheld writes it as a RetroArch remap file
 * (config/remaps/<core>/<name>.rmp). Source for the names and the lookup order: RetroArch's configuration.c
 * (input_remapping_load_file, the "_btn_" keys) and docs.libretro.com "Input Remaps".
 */

// RetroArch's button names, in the order of its physical button numbers 0 to 15 (the key_strings table).
export const REMAP_BUTTONS = ['b', 'y', 'select', 'start', 'up', 'down', 'left', 'right', 'a', 'x', 'l', 'r', 'l2', 'r2', 'l3', 'r3'] as const
export type RemapButton = (typeof REMAP_BUTTONS)[number]

// Index of "select" (the menu shortcut) and "start" in REMAP_BUTTONS. A layout must keep both on a real button.
export const SELECT_INDEX = REMAP_BUTTONS.indexOf('select')
export const START_INDEX = REMAP_BUTTONS.indexOf('start')

export const LAYOUT_FILE = 'button-layouts.txt'
export const MAX_LAYOUT_BYTES = 8192
const MAX_LAYOUT_LINES = 100

export type LayoutScope = 'core' | 'folder' | 'game'

export interface LayoutLine {
  scope: LayoutScope
  core: string
  target: string
  // values[i] is the physical button (0 to 15) for REMAP_BUTTONS[i], or -1 for no button.
  values: number[]
}

const CORE = /^[A-Za-z0-9][A-Za-z0-9 +_-]{0,40}$/
const TARGET = /^[A-Za-z0-9][A-Za-z0-9 ._()&'+-]{0,119}$/

export function defaultValues(): number[] {
  return REMAP_BUTTONS.map((_, i) => i)
}

/** Checks the 16 values: 0 to 15 or -1, each physical button used once at most. */
export function checkValues(values: number[]): { ok: true } | { ok: false; reason: string } {
  if (values.length !== REMAP_BUTTONS.length) return { ok: false, reason: 'A layout needs all 16 buttons.' }
  const seen = new Set<number>()
  for (const v of values) {
    if (!Number.isInteger(v) || v < -1 || v > 15) return { ok: false, reason: 'A button number is out of range.' }
    if (v === -1) continue
    if (seen.has(v)) return { ok: false, reason: 'Two buttons would send the same physical button.' }
    seen.add(v)
  }
  return { ok: true }
}

/**
 * The layout swaps two RetroArch buttons: each one now sends what the other sent. Works on a full table and returns
 * a new one. Only the two named buttons move.
 */
export function swapButtons(values: number[], a: RemapButton, b: RemapButton): number[] {
  const out = [...values]
  const i = REMAP_BUTTONS.indexOf(a)
  const j = REMAP_BUTTONS.indexOf(b)
  if (i < 0 || j < 0 || i === j) return out
  out[i] = values[j] ?? -1
  out[j] = values[i] ?? -1
  return out
}

/**
 * Problems that would leave the menu shortcut (Select) or Start without a button. A layout with one of them is refused
 * on the handheld as well: the person would have no way to open the menu or to pause.
 */
export function layoutProblems(values: number[]): string[] {
  const problems: string[] = []
  if (values[SELECT_INDEX] === -1) problems.push('It leaves the menu shortcut (Select) without a button.')
  if (values[START_INDEX] === -1) problems.push('It leaves Start without a button.')
  return problems
}

/** A console layout has "-" as its target. A folder or game layout names the folder or the game. */
export function isLayoutName(core: string, target: string, scope: LayoutScope): boolean {
  if (!CORE.test(core)) return false
  if (scope === 'core') return target === '-'
  return TARGET.test(target) && !target.includes('..')
}

/** Checks one line. Returns the reason when it can't be used. */
export function checkLine(line: LayoutLine): { ok: true } | { ok: false; reason: string } {
  if (!isLayoutName(line.core, line.target, line.scope)) return { ok: false, reason: 'A name in the layout is not allowed.' }
  return checkValues(line.values)
}

/**
 * The name of the remap file inside config/remaps/<core>/, without .rmp. A console layout is the core's own file
 * (RetroArch's core remap, the one every game of that core gets); a folder or game layout is named after the folder
 * or the game (RetroArch reads game, then folder, then core).
 */
export function remapName(line: Pick<LayoutLine, 'scope' | 'core' | 'target'>): string {
  return line.scope === 'core' ? line.core : line.target
}

/** The text of the RetroArch remap file for one layout (all 16 keys, player 1). */
export function remapFileText(values: number[]): string {
  return REMAP_BUTTONS.map((name, i) => `input_player1_btn_${name} = "${values[i]}"\n`).join('')
}

export function formatLayoutFile(lines: LayoutLine[]): string | null {
  if (lines.length > MAX_LAYOUT_LINES) return null
  const out: string[] = []
  for (const line of lines) {
    if (checkLine(line).ok === false) return null
    out.push([line.scope, line.core, line.target, line.values.join(',')].join('\t'))
  }
  return out.map((l) => `${l}\n`).join('')
}

export function parseLayoutFile(text: string): { ok: true; lines: LayoutLine[] } | { ok: false; reason: string } {
  if (Buffer.byteLength(text, 'utf8') > MAX_LAYOUT_BYTES) return { ok: false, reason: 'The layout file is too big.' }
  const rows = text.split(/\r?\n/).filter((row) => row !== '')
  if (rows.length > MAX_LAYOUT_LINES) return { ok: false, reason: 'The layout file has too many lines.' }
  const lines: LayoutLine[] = []
  for (const row of rows) {
    const parts = row.split('\t')
    if (parts.length !== 4) return { ok: false, reason: 'A line of the layout file is not in the right form.' }
    const [scope, core = '', target = '', list = ''] = parts
    if (scope !== 'core' && scope !== 'folder' && scope !== 'game') return { ok: false, reason: 'A scope is not known.' }
    if (!/^-?\d+(,-?\d+)*$/.test(list)) return { ok: false, reason: 'A button list is not numbers.' }
    const line: LayoutLine = { scope, core, target, values: list.split(',').map(Number) }
    const ok = checkLine(line)
    if (!ok.ok) return ok
    lines.push(line)
  }
  return { ok: true, lines }
}

// What the person reads on screen for each RetroArch button.
export const BUTTON_LABELS: Record<RemapButton, string> = {
  b: 'B', y: 'Y', select: 'Select', start: 'Start', up: 'Up', down: 'Down', left: 'Left', right: 'Right',
  a: 'A', x: 'X', l: 'L1', r: 'R1', l2: 'L2', r2: 'R2', l3: 'L3', r3: 'R3'
}

/** Where a layout comes from, when the card is asked for one game: its own, the console's, or none (the normal one). */
export type LayoutSource = 'game' | 'console' | 'normal'

/** The layout in effect for a game (or a console when no game is named): the game's line wins over the console's. */
export function effectiveLayout(lines: LayoutLine[], core: string, game?: string): { values: number[]; source: LayoutSource } {
  const gameLine = game ? lines.find((l) => l.scope === 'game' && l.core === core && l.target === game) : undefined
  if (gameLine) return { values: gameLine.values, source: 'game' }
  const consoleLine = lines.find((l) => l.scope === 'core' && l.core === core)
  if (consoleLine) return { values: consoleLine.values, source: 'console' }
  return { values: defaultValues(), source: 'normal' }
}

/** The card's lines with the one for this target replaced, or removed when `values` is null ("Back to normal"). */
export function withTarget(lines: LayoutLine[], target: { scope: LayoutScope; core: string; target: string }, values: number[] | null): LayoutLine[] {
  const rest = lines.filter((l) => !(l.scope === target.scope && l.core === target.core && l.target === target.target))
  if (values === null) return rest
  return [...rest, { scope: target.scope, core: target.core, target: target.target, values }]
}

/**
 * Sentences for the preview, one per job that changed: "Pressing A now gives B." A job with no button says so. The
 * names are the ones on the picture, which assume the handheld's letters match RetroArch's default (not checked yet).
 */
export function changeSentences(values: number[]): string[] {
  const out: string[] = []
  REMAP_BUTTONS.forEach((job, i) => {
    const phys = values[i] ?? -1
    if (phys === i) return
    if (phys === -1) out.push(`${BUTTON_LABELS[job]} has no button.`)
    else out.push(`Pressing ${BUTTON_LABELS[REMAP_BUTTONS[phys] ?? job]} now gives ${BUTTON_LABELS[job]}.`)
  })
  return out
}

/*
 * The cores the page offers, the words shown for each, and the games folders each one runs (data/emulators.json, the
 * RetroArch choice for each console). A game's layout name is its file name without the folder and the last extension.
 */
export const LAYOUT_CORES: { core: string; label: string; folders: string[] }[] = [
  { core: 'FCEUmm', label: 'Nintendo (NES)', folders: ['nes', 'famicom'] },
  { core: 'Snes9x', label: 'Super Nintendo', folders: ['snes', 'sfc'] },
  { core: 'Gambatte', label: 'Game Boy and Game Boy Color', folders: ['gb', 'gbc'] },
  { core: 'Genesis Plus GX', label: 'Mega Drive, Master System and Game Gear', folders: ['megadrive', 'genesis', 'mastersystem', 'segacd', 'gamegear'] },
  { core: 'PCSX ReARMed', label: 'PlayStation', folders: ['psx'] }
]

/** The games folders a core runs, or none when the page does not offer that core. */
export function layoutFoldersOf(core: string): string[] {
  return LAYOUT_CORES.find((c) => c.core === core)?.folders ?? []
}

/** The core that runs a games folder, or null when no layout is offered for it. */
export function coreOfFolder(folder: string): string | null {
  return LAYOUT_CORES.find((c) => c.folders.includes(folder))?.core ?? null
}

/** A game's layout name: its file name without the last extension. The file name never holds a folder. */
export function layoutGameName(fileName: string): string {
  const dot = fileName.lastIndexOf('.')
  return dot > 0 ? fileName.slice(0, dot) : fileName
}
