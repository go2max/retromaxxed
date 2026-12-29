import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { checkCropBox, parseCropPreset, presetBox } from '../src/core/art-crop'
import { applyPictureChange, pictureSize } from '../src/core/picture-change'
import { undoChange } from '../src/core/changes'
import type { Drive } from '../src/core/types'

// Header-only PNG, as in picture-change.test.ts. The change never decodes a picture.
function pngBytes(width: number, height: number, tail = 'data'): Buffer {
  const head = Buffer.alloc(24)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head, 0)
  head.writeUInt32BE(13, 8)
  head.write('IHDR', 12, 'latin1')
  head.writeUInt32BE(width, 16)
  head.writeUInt32BE(height, 20)
  return Buffer.concat([head, Buffer.from(tail)])
}

const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex')
const box = (x: number, y: number, width: number, height: number) => ({ x, y, width, height })

describe('crop box edges', () => {
  it('keeps a box that ends exactly on the far edges', () => {
    expect(checkCropBox(box(0, 0, 640, 480), 640, 480)).toEqual({ ok: true, box: box(0, 0, 640, 480) })
    expect(checkCropBox(box(639, 479, 1, 1), 640, 480)).toEqual({ ok: true, box: box(639, 479, 1, 1) })
  })

  it('refuses a box one pixel past the right or bottom edge', () => {
    expect(checkCropBox(box(1, 0, 640, 480), 640, 480).ok).toBe(false)
    expect(checkCropBox(box(0, 1, 640, 480), 640, 480).ok).toBe(false)
    expect(checkCropBox(box(0, 0, 641, 1), 640, 480).ok).toBe(false)
  })

  it('refuses a negative start, an empty box, and fractions or text', () => {
    expect(checkCropBox(box(-1, 0, 10, 10), 640, 480).ok).toBe(false)
    expect(checkCropBox(box(0, -1, 10, 10), 640, 480).ok).toBe(false)
    expect(checkCropBox(box(0, 0, 0, 10), 640, 480).ok).toBe(false)
    expect(checkCropBox(box(0, 0, 10, 0), 640, 480).ok).toBe(false)
    expect(checkCropBox(box(0.5, 0, 10, 10), 640, 480).ok).toBe(false)
    expect(checkCropBox(box(Number.NaN, 0, 10, 10), 640, 480).ok).toBe(false)
    expect(checkCropBox({ x: '0', y: 0, width: 10, height: 10 }, 640, 480).ok).toBe(false)
    expect(checkCropBox({ x: 0, y: 0, width: 10 }, 640, 480).ok).toBe(false)
    expect(checkCropBox(null, 640, 480).ok).toBe(false)
  })

  it('refuses a box bigger than a huge number, so nothing is cut with a wrapped size', () => {
    expect(checkCropBox(box(0, 0, Number.MAX_SAFE_INTEGER, 1), 640, 480).ok).toBe(false)
  })

  it('reads only a whole picture preset name', () => {
    expect(parseCropPreset('square')).toBe('square')
    expect(parseCropPreset('../x')).toBeNull()
    expect(parseCropPreset(undefined)).toBeNull()
  })
})

describe('crop presets', () => {
  it('keeps the whole picture for "whole"', () => {
    expect(presetBox('whole', 640, 480)).toEqual(box(0, 0, 640, 480))
  })

  it('cuts the largest centred square', () => {
    expect(presetBox('square', 1000, 500)).toEqual(box(250, 0, 500, 500))
    expect(presetBox('square', 500, 1000)).toEqual(box(0, 250, 500, 500))
  })

  it('cuts the largest centred 4 to 3 box, which is the 640 by 480 screen shape', () => {
    expect(presetBox('screen', 640, 480)).toEqual(box(0, 0, 640, 480))
    expect(presetBox("screen", 1280, 480)).toEqual(box(320, 0, 640, 480))
    expect(presetBox('screen', 300, 1000)).toEqual(box(0, 387, 300, 225))
  })

  it('handles a tiny picture: a 1 by 1 picture is kept whole by every preset', () => {
    for (const preset of ['whole', 'square', 'screen'] as const) {
      expect(presetBox(preset, 1, 1)).toEqual(box(0, 0, 1, 1))
    }
  })

  it('every preset box is one the box check accepts, for odd sizes', () => {
    for (const [w, h] of [
      [1, 2],
      [2, 1],
      [3, 7],
      [999, 1],
      [640, 480],
      [17, 1000]
    ] as const) {
      for (const preset of ['whole', 'square', 'screen'] as const) {
        const chosen = presetBox(preset, w, h)
        expect(checkCropBox(chosen, w, h).ok).toBe(true)
      }
    }
  })
})

describe('damaged and tiny pictures', () => {
  it('reads a 1 by 1 PNG header as a real picture of that size', () => {
    expect(pictureSize(pngBytes(1, 1))).toEqual({ type: 'png', width: 1, height: 1 })
  })

  it('gives null for a damaged or cut-off picture, so it is never cropped', () => {
    expect(pictureSize(Buffer.from('not a picture at all'))).toBeNull()
    expect(pictureSize(pngBytes(1, 1).subarray(0, 10))).toBeNull()
    expect(pictureSize(Buffer.alloc(0))).toBeNull()
  })
})

describe('crop then undo', () => {
  let root: string
  let games: string
  let drive: Drive
  const listPath = () => join(games, 'snes', 'gamelist.xml')

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'studio-crop-'))
    games = join(root, 'EASYROMS')
    await mkdir(join(games, 'snes', 'images'), { recursive: true })
    drive = {
      id: 'test-card',
      name: 'Test card',
      size: 32_000_000_000,
      bus: 'usb',
      removable: true,
      system: false,
      partitions: [{ label: 'EASYROMS', filesystem: 'exFAT', size: 32_000_000_000, mountPath: games }]
    }
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  const LIST = [
    '<?xml version="1.0"?>',
    '<gameList>',
    '\t<game>',
    '\t\t<path>./Zelda.zip</path>',
    '\t\t<name>Zelda</name>',
    '\t\t<image>./images/Zelda.png</image>',
    '\t</game>',
    '</gameList>',
    ''
  ].join('\n')

  it('a cropped picture saves through the one change, and undo leaves the card byte for byte as it was', async () => {
    await writeFile(listPath(), LIST, 'utf8')
    const oldPicture = pngBytes(800, 600, 'old')
    await writeFile(join(games, 'snes', 'images', 'Zelda.png'), oldPicture)
    const before = await readFile(listPath())
    const version = sha(before)
    const cropped = pngBytes(640, 480, 'cropped')

    const outcome = await applyPictureChange(drive, { gameId: 'snes/Zelda.zip', version }, cropped)
    expect(outcome.status).toBe('done')
    if (outcome.status !== 'done') return

    expect((await readdir(join(games, 'snes', 'images'))).length).toBe(2)
    const undone = await undoChange(drive, outcome.changeId)
    expect(undone.status).toBe('done')
    expect(await readFile(listPath())).toEqual(before)
    expect(await readFile(join(games, 'snes', 'images', 'Zelda.png'))).toEqual(oldPicture)
    expect((await readdir(join(games, 'snes', 'images'))).sort()).toEqual(['Zelda.png'])
  })

  it('a tiny 1 by 1 cropped picture saves and undo gives the same files', async () => {
    await writeFile(listPath(), LIST, 'utf8')
    await writeFile(join(games, 'snes', 'images', 'Zelda.png'), pngBytes(800, 600, 'old'))
    const before = await readFile(listPath())
    const outcome = await applyPictureChange(drive, { gameId: 'snes/Zelda.zip', version: sha(before) }, pngBytes(1, 1, 'tiny'))
    expect(outcome.status).toBe('done')
    if (outcome.status !== 'done') return
    expect((await undoChange(drive, outcome.changeId)).status).toBe('done')
    expect(await readFile(listPath())).toEqual(before)
  })
})
