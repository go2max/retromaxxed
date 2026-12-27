import { nativeImage } from 'electron'
import { statfs } from 'node:fs/promises'
import { DEFAULT_WIDTH, WIDTH_CHOICES, previewArt, type PictureCodec, type WidthChoice } from '../../core/art-shrink'
import type { MainTool, ToolContext } from '../../core/tool-types'

/*
 * Shrink big artwork. The window asks for a preview; it never sends or receives a computer path.
 * Pictures are decoded and encoded by Electron's nativeImage. Electron's docs say EXIF is not used
 * when decoding or encoding, so rotated JPEGs are skipped in src/core/art-shrink.ts.
 *
 * Changing pictures is not turned on yet: src/core/changes.ts only edits text files, so it can't
 * keep an undo copy of a picture. Until it can, there is no write action here.
 */

const JPEG_QUALITY = 90

/** nativeImage as the core needs it. Decoding a picture that won't decode gives null, never a throw. */
const codec: PictureCodec = {
  async decodeSize(bytes) {
    const image = nativeImage.createFromBuffer(Buffer.from(bytes))
    if (image.isEmpty()) return null
    const { width, height } = image.getSize()
    return { width, height }
  },
  async resize(bytes, type, width, height) {
    const image = nativeImage.createFromBuffer(Buffer.from(bytes))
    if (image.isEmpty()) return null
    const small = image.resize({ width, height, quality: 'best' })
    if (small.isEmpty()) return null
    const out = type === 'image/png' ? small.toPNG() : small.toJPEG(JPEG_QUALITY)
    return out.length > 0 ? new Uint8Array(out) : null
  }
}

async function freeSpace(root: string): Promise<number | null> {
  const info = await statfs(root)
  return Number(info.bavail) * Number(info.bsize)
}

function readWidth(args: unknown): WidthChoice {
  const value = typeof args === 'object' && args !== null ? (args as { width?: unknown }).width : DEFAULT_WIDTH
  const choice = WIDTH_CHOICES.find((w) => w === value)
  if (choice === undefined) throw new Error('Unknown width')
  return choice
}

async function preview(context: ToolContext, args: unknown) {
  const width = readWidth(args)
  return previewArt(context.drive, width, { codec, freeSpace, signal: context.signal, onProgress: (done, total) => context.progress(done, total) })
}

export const tool: MainTool = {
  id: 'art-resizer',
  actions: { preview }
}
