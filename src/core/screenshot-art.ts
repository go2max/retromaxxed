/*
 * Turns a screenshot into a game's picture. The screenshot itself is only read: the new picture is a separate PNG.
 * The save goes through picture-change.ts (one writer, one gamelist editor, one Undo). This module holds only the
 * choices and the geometry, so it can be tested without Electron.
 *
 * Two shapes:
 * - "whole": the whole screenshot, scaled down so its longest side is at most MAX_SIDE (same rule as a picture from the computer).
 * - "fill": a square cut from the middle of the screenshot, then scaled to at most MAX_SIDE. Box art is often square-ish.
 */
import { fitWithin, MAX_SIDE } from './picture-change'

export type ArtMode = 'whole' | 'fill'

export interface ArtGeometry {
  /** The part of the screenshot kept, in its own pixels. */
  crop: { x: number; y: number; width: number; height: number }
  /** The size the kept part is scaled to. */
  to: { width: number; height: number }
}

/** Only the two known modes. Anything else from the window is refused. */
export function parseArtMode(raw: unknown): ArtMode | null {
  return raw === 'whole' || raw === 'fill' ? raw : null
}

/** A screenshot number from the window: a whole number from the last scan. Anything else is refused. */
export function parseShotNumber(raw: unknown): number | null {
  return typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0 ? raw : null
}

/** Where to cut and how big to make the new picture. Only sizes are used: the pixels are not read here. */
export function artGeometry(width: number, height: number, mode: ArtMode): ArtGeometry {
  if (mode === 'whole') {
    return { crop: { x: 0, y: 0, width, height }, to: fitWithin(width, height, MAX_SIDE) }
  }
  const side = Math.min(width, height)
  const x = Math.floor((width - side) / 2)
  const y = Math.floor((height - side) / 2)
  return { crop: { x, y, width: side, height: side }, to: fitWithin(side, side, MAX_SIDE) }
}
