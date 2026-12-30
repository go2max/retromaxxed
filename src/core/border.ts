/*
 * Borders (RetroArch overlays) the person brings: one PNG, a picture with a see-through middle, and our own .cfg next
 * to it. The PNG is the size of this card's screen: 640 by 480 or 480 by 320 (the card's own start-up files say which;
 * see card-screen.ts). This file has the checks, the game picture box and the .cfg text. It never decodes a picture:
 * the main process decodes it (Electron's nativeImage, toBitmap() gives BGRA rows, top first) and passes the pixels here.
 *
 * Keys in the .cfg (RetroArch task_overlay.c): "overlays", "overlay0_overlay", "overlay0_full_screen".
 * Keys in the override file (RetroArch retroarch.cfg template): input_overlay_enable, input_overlay, input_overlay_opacity.
 */

/** The screens a border can be made for: the two sizes the handheld app knows (picture-fill.ts). */
export const BORDER_SCREENS = [
  { width: 640, height: 480 },
  { width: 480, height: 320 }
] as const
export type BorderScreen = (typeof BORDER_SCREENS)[number]

export function borderScreenOf(width: number, height: number): BorderScreen | null {
  return BORDER_SCREENS.find((s) => s.width === width && s.height === height) ?? null
}

/** The screen-shape choices (data/handheld-settings.json, "shape"). "leave" is not one: the box is then not known. */
export const BORDER_SHAPES = ['original', 'fill', 'integer'] as const
export type BorderShape = (typeof BORDER_SHAPES)[number]

export function borderShapeOf(value: unknown): BorderShape | null {
  return BORDER_SHAPES.find((s) => s === value) ?? null
}

/** The largest border file the app will copy. A picture for either screen is far below this. */
export const MAX_BORDER_BYTES = 2 * 1024 * 1024

/** The consoles a border can be given to: the ones with per-console override files (boot.sh OVERRIDE_CORES). */
export const BORDER_CORES = [
  { core: 'FCEUmm', width: 256, height: 240, shape: 'shape_nes' },
  { core: 'Snes9x', width: 256, height: 224, shape: 'shape_snes' },
  { core: 'Gambatte', width: 160, height: 144, shape: 'shape_gb' },
  { core: 'Genesis Plus GX', width: 320, height: 224, shape: 'shape_md' }
] as const

export type BorderCore = (typeof BORDER_CORES)[number]['core']

/** The file name stem on the card and on the handheld: lower case, spaces as underscores. */
export function borderSlug(core: string): string {
  return core.toLowerCase().replace(/ /g, '_')
}

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/**
 * Where the game picture sits on the screen for a shape:
 * - "original": the native size scaled to fit and centred ("Original shape").
 * - "integer": the largest whole-number scale that fits, centred ("Sharp pixels").
 * - "fill": the whole screen ("Fill the screen").
 * Whole-number sizes, rounded down.
 */
export function gameArea(core: string, screen: BorderScreen, shape: BorderShape): Rect | null {
  const entry = BORDER_CORES.find((c) => c.core === core)
  if (!entry) return null
  if (shape === 'fill') return { x: 0, y: 0, width: screen.width, height: screen.height }
  const fit = Math.min(screen.width / entry.width, screen.height / entry.height)
  const scale = shape === 'integer' ? Math.max(1, Math.floor(fit)) : fit
  const width = Math.floor(entry.width * scale)
  const height = Math.floor(entry.height * scale)
  return { x: Math.floor((screen.width - width) / 2), y: Math.floor((screen.height - height) / 2), width, height }
}

export interface DecodedPicture {
  width: number
  height: number
  /** BGRA bytes, rows top first, 4 bytes per pixel. */
  bgra: Uint8Array
}

export type BorderCheck = { ok: true; area: Rect } | { ok: false; reason: string }

/**
 * Checks a border for one console on one screen and shape: the file size, the picture's size and data, and that the
 * middle is see-through (every pixel with alpha 0) at least as big as the game picture. Every refusal says why.
 */
export function checkBorder(core: string, picture: DecodedPicture | null, fileBytes: number, screen: BorderScreen, shape: BorderShape): BorderCheck {
  const area = gameArea(core, screen, shape)
  if (!area) return { ok: false, reason: 'This console does not take a border.' }
  if (shape === 'fill') return { ok: false, reason: 'With "Fill the screen" the game picture covers the whole screen, so a border cannot show. Use Original shape or Sharp pixels.' }
  if (fileBytes > MAX_BORDER_BYTES) return { ok: false, reason: 'The picture file is too big. A border is at most 2 MB.' }
  if (!picture) return { ok: false, reason: 'The picture could not be read. The file may be damaged.' }
  if (picture.width !== screen.width || picture.height !== screen.height) {
    return { ok: false, reason: `The picture is ${picture.width} by ${picture.height}. A border for this screen must be ${screen.width} by ${screen.height}.` }
  }
  if (picture.bgra.length !== picture.width * picture.height * 4) return { ok: false, reason: 'The picture data is incomplete. The file may be damaged.' }
  let solid = 0
  for (let y = area.y; y < area.y + area.height; y++) {
    for (let x = area.x; x < area.x + area.width; x++) {
      if (picture.bgra[(y * picture.width + x) * 4 + 3] !== 0) solid++
    }
  }
  if (solid > 0) {
    return { ok: false, reason: `The middle is not see-through: ${solid} pixels in the game picture's area are not clear. The middle must be clear for ${core}.` }
  }
  return { ok: true, area }
}

/** The RetroArch overlay .cfg written next to the PNG: one full-screen overlay, the PNG's name. */
export function borderCfgText(core: string): string {
  return `overlays = 1\noverlay0_overlay = "${borderSlug(core)}.png"\noverlay0_full_screen = true\noverlay0_descs = 0\n`
}

/** The names on the card for one console's border: the picture and its .cfg. */
export function borderFiles(core: string): { png: string; cfg: string } {
  return { png: `border-${borderSlug(core)}.png`, cfg: `border-${borderSlug(core)}.cfg` }
}

export const BORDER_LIST = 'borders.txt'

/**
 * One row of borders.txt: the console, the screen the picture was checked for, and the screen shape it was checked with.
 * Written as "Core<TAB>640x480<TAB>original". The handheld reads the same three fields (boot.sh apply_borders).
 */
export interface BorderRow {
  core: BorderCore
  screen: BorderScreen
  shape: BorderShape
}

export function formatBorderList(rows: BorderRow[]): string {
  return rows.map((r) => `${r.core}\t${r.screen.width}x${r.screen.height}\t${r.shape}\n`).join('')
}

/** Reads the list. Null when a row is not one this app wrote, or a console is listed twice. */
export function parseBorderList(text: string): BorderRow[] | null {
  const rows: BorderRow[] = []
  const seen = new Set<string>()
  for (const line of text.split(/\r?\n/).filter((r) => r !== '')) {
    const [core, size, shape, extra] = line.split('\t')
    const entry = BORDER_CORES.find((c) => c.core === core)
    const [w, h] = (size ?? '').split('x').map(Number)
    const screen = borderScreenOf(w ?? 0, h ?? 0)
    const picked = borderShapeOf(shape)
    if (!entry || !screen || !picked || extra !== undefined || seen.has(entry.core)) return null
    seen.add(entry.core)
    rows.push({ core: entry.core, screen, shape: picked })
  }
  return rows
}
