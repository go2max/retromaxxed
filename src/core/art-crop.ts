/*
 * The crop box for a game's existing picture. Only numbers: the pixels are cut in the main process (nativeImage),
 * and the result goes through the same preview and save as "Change picture" (picture-change.ts).
 * Pure functions, so they can be tested without Electron.
 */

export interface CropBox {
  x: number
  y: number
  width: number
  height: number
}

/** The shapes offered. "whole" keeps everything; "square" cuts the largest square; "screen" cuts the largest 4:3 box (the 640x480 screen). */
export type CropPreset = 'whole' | 'square' | 'screen'

export const CROP_PRESETS: { id: CropPreset; label: string }[] = [
  { id: 'whole', label: 'Whole picture' },
  { id: 'square', label: 'Square, from the middle' },
  { id: 'screen', label: 'Screen shape, 4 to 3, from the middle' }
]

export function parseCropPreset(raw: unknown): CropPreset | null {
  return raw === 'whole' || raw === 'square' || raw === 'screen' ? raw : null
}

/** A box that fits inside a picture of this size. Edges are whole pixels. Never empty, never past an edge. */
export function checkCropBox(raw: unknown, width: number, height: number): { ok: true; box: CropBox } | { ok: false; reason: string } {
  const refuse = { ok: false as const, reason: 'Choose the part of the picture to keep.' }
  if (typeof raw !== 'object' || raw === null) return refuse
  const r = raw as Record<string, unknown>
  const keys = ['x', 'y', 'width', 'height'] as const
  for (const key of keys) {
    const v = r[key]
    if (typeof v !== 'number' || !Number.isSafeInteger(v)) return refuse
  }
  const box: CropBox = { x: r.x as number, y: r.y as number, width: r.width as number, height: r.height as number }
  if (box.x < 0 || box.y < 0 || box.width < 1 || box.height < 1) {
    return { ok: false, reason: 'The part to keep must start inside the picture and be at least one pixel wide and high.' }
  }
  if (box.x + box.width > width || box.y + box.height > height) {
    return { ok: false, reason: 'The part to keep goes past the edge of the picture.' }
  }
  return { ok: true, box }
}

/** The box a preset gives for a picture of this size. For a 1 by 1 picture every preset is the whole picture. */
export function presetBox(preset: CropPreset, width: number, height: number): CropBox {
  if (preset === 'whole') return { x: 0, y: 0, width, height }
  // The largest box with the wanted shape, centred. Rounded down so it never passes an edge.
  const ratio = preset === 'square' ? [1, 1] : [4, 3]
  let w = width
  let h = Math.floor((width * ratio[1]!) / ratio[0]!)
  if (h > height) {
    h = height
    w = Math.floor((height * ratio[0]!) / ratio[1]!)
  }
  w = Math.max(1, Math.min(width, w))
  h = Math.max(1, Math.min(height, h))
  return { x: Math.floor((width - w) / 2), y: Math.floor((height - h) / 2), width: w, height: h }
}
