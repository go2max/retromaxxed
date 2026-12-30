/*
 * Borders (RetroArch overlays) the person brings: one PNG, a 640 by 480 picture with a see-through middle, and our own
 * .cfg next to it. This file has the checks and the .cfg text. It never decodes a picture: the main process decodes it
 * (Electron's nativeImage, toBitmap() gives BGRA rows, top first) and passes the pixels here.
 *
 * Keys in the .cfg (RetroArch task_overlay.c): "overlays", "overlay0_overlay", "overlay0_full_screen".
 * Keys in the override file (RetroArch retroarch.cfg template): input_overlay_enable, input_overlay, input_overlay_opacity.
 */
/** The handheld screen this check is made for: 640 by 480, as the rest of the app assumes (picture-fill.ts). */
export const BORDER_SCREEN = { width: 640, height: 480 } as const
/** The largest border file the app will copy. A 640 by 480 PNG is far below this. */
export const MAX_BORDER_BYTES = 2 * 1024 * 1024

/** The consoles a border can be given to: the ones with per-console override files (boot.sh OVERRIDE_CORES). */
export const BORDER_CORES = [
  { core: 'FCEUmm', width: 256, height: 240 },
  { core: 'Snes9x', width: 256, height: 224 },
  { core: 'Gambatte', width: 160, height: 144 },
  { core: 'Genesis Plus GX', width: 320, height: 224 }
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
 * Where the game picture sits on the 640 by 480 screen when it keeps its own shape ("Original shape", the screen-shape
 * choice of #64): the native size scaled to fit, and centred. Whole-number sizes, rounded down.
 */
export function gameArea(core: string): Rect | null {
  const entry = BORDER_CORES.find((c) => c.core === core)
  if (!entry) return null
  const scale = Math.min(BORDER_SCREEN.width / entry.width, BORDER_SCREEN.height / entry.height)
  const width = Math.floor(entry.width * scale)
  const height = Math.floor(entry.height * scale)
  return { x: Math.floor((BORDER_SCREEN.width - width) / 2), y: Math.floor((BORDER_SCREEN.height - height) / 2), width, height }
}

export interface DecodedPicture {
  width: number
  height: number
  /** BGRA bytes, rows top first, 4 bytes per pixel. */
  bgra: Uint8Array
}

export type BorderCheck = { ok: true; area: Rect } | { ok: false; reason: string }

/**
 * Checks a border for one console: the file size, the screen size, the picture's data, and that the middle is
 * see-through (every pixel with alpha 0) at least as big as the game picture for that console. Every refusal says why.
 */
export function checkBorder(core: string, picture: DecodedPicture | null, fileBytes: number): BorderCheck {
  const area = gameArea(core)
  if (!area) return { ok: false, reason: 'This console does not take a border.' }
  if (fileBytes > MAX_BORDER_BYTES) return { ok: false, reason: 'The picture file is too big. A border is at most 2 MB.' }
  if (!picture) return { ok: false, reason: 'The picture could not be read. The file may be damaged.' }
  if (picture.width !== BORDER_SCREEN.width || picture.height !== BORDER_SCREEN.height) {
    return { ok: false, reason: `The picture is ${picture.width} by ${picture.height}. A border must be ${BORDER_SCREEN.width} by ${BORDER_SCREEN.height}.` }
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

/** The names on the card for one console's border: the picture and its .cfg, and the list of consoles that have one. */
export function borderFiles(core: string): { png: string; cfg: string } {
  return { png: `border-${borderSlug(core)}.png`, cfg: `border-${borderSlug(core)}.cfg` }
}

export const BORDER_LIST = 'borders.txt'

export function formatBorderList(cores: string[]): string {
  return cores.map((c) => `${c}\n`).join('')
}

export function parseBorderList(text: string): string[] | null {
  const rows = text.split(/\r?\n/).filter((r) => r !== '')
  const known = new Set<string>(BORDER_CORES.map((c) => c.core))
  if (rows.some((r) => !known.has(r))) return null
  return [...new Set(rows)]
}
