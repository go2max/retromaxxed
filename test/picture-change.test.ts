import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { applyPictureEdits, undoChange } from '../src/core/changes'
import {
  applyPictureChange,
  checkSource,
  fitWithin,
  MAX_SIDE,
  MAX_SOURCE_BYTES,
  pictureSize,
  previewPictureChange
} from '../src/core/picture-change'
import type { Drive } from '../src/core/types'

// Pictures here are real headers with no pixel data. The change never decodes a picture, so that is enough.
function pngBytes(width: number, height: number, tail = 'data'): Buffer {
  const head = Buffer.alloc(24)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head, 0)
  head.writeUInt32BE(13, 8)
  head.write('IHDR', 12, 'latin1')
  head.writeUInt32BE(width, 16)
  head.writeUInt32BE(height, 20)
  return Buffer.concat([head, Buffer.from(tail)])
}

function jpegBytes(width: number, height: number): Buffer {
  const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0])
  const sof = Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08, 0, 0, 0, 0, 3, 1, 0x22, 0, 2, 0x11, 0, 3, 0x11, 0])
  sof.writeUInt16BE(height, 5)
  sof.writeUInt16BE(width, 7)
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, sof, Buffer.from([0xff, 0xd9])])
}

const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex')

let root: string
let games: string
let drive: Drive
const listPath = () => join(games, 'snes', 'gamelist.xml')

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-pictures-'))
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

/** A list with one game (Zelda) whose picture is images/Zelda.png, and one game (Mario) with no picture entry. */
const LIST = [
  '<?xml version="1.0"?>',
  '<gameList>',
  '\t<game>',
  '\t\t<path>./Zelda.zip</path>',
  '\t\t<name>Zelda</name>',
  '\t\t<image>./images/Zelda.png</image>',
  '\t</game>',
  '\t<game>',
  '\t\t<path>./Mario.zip</path>',
  '\t\t<name>Mario</name>',
  '\t</game>',
  '</gameList>',
  ''
].join('\n')

async function setUp(list = LIST, picture: Buffer | null = pngBytes(800, 600, 'old')) {
  await writeFile(listPath(), list, 'utf8')
  if (picture) await writeFile(join(games, 'snes', 'images', 'Zelda.png'), picture)
}

async function versionOf(): Promise<string> {
  return sha(await readFile(listPath()))
}

describe('picture headers', () => {
  it('reads the size of a PNG and a JPEG from the header', () => {
    expect(pictureSize(pngBytes(640, 480))).toEqual({ type: 'png', width: 640, height: 480 })
    expect(pictureSize(jpegBytes(300, 200))).toEqual({ type: 'jpeg', width: 300, height: 200 })
  })

  it('gives null for a file that is neither, a cut-off header, or zero size', () => {
    expect(pictureSize(Buffer.from('hello world, not a picture'))).toBeNull()
    expect(pictureSize(pngBytes(640, 480).subarray(0, 20))).toBeNull()
    expect(pictureSize(pngBytes(0, 480))).toBeNull()
    expect(pictureSize(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 2]))).toBeNull()
  })

  it('refuses a picture with too many pixels before anything is decoded', () => {
    const huge = checkSource(pngBytes(10_000, 10_000))
    expect(huge.ok).toBe(false)
    expect(checkSource(pngBytes(640, 480)).ok).toBe(true)
  })

  it('refuses a file over the size limit and a file that is not a picture', () => {
    expect(checkSource(Buffer.alloc(MAX_SOURCE_BYTES + 1)).ok).toBe(false)
    const notPicture = checkSource(Buffer.from('not a picture at all'))
    expect(notPicture).toEqual({ ok: false, reason: "This file isn't a PNG or JPEG picture." })
  })

  it('scales the longest side down and never up', () => {
    expect(fitWithin(4000, 3000)).toEqual({ width: MAX_SIDE, height: 768 })
    expect(fitWithin(300, 200)).toEqual({ width: 300, height: 200 })
  })
})

describe('changing a picture', () => {
  it('writes a new PNG, points the list at it, keeps the old picture, and undo restores both exactly', async () => {
    await setUp()
    const before = await readFile(listPath())
    const oldPicture = await readFile(join(games, 'snes', 'images', 'Zelda.png'))
    const version = await versionOf()
    const png = pngBytes(640, 480, 'new')

    const preview = await previewPictureChange(drive, { gameId: 'snes/Zelda.zip' }, png)
    expect(preview.ok).toBe(true)
    if (!preview.ok) return
    expect(preview.version).toBe(version)
    expect(preview.preview.old).toEqual({ width: 800, height: 600, bytes: oldPicture.length })
    expect(preview.preview.next).toEqual({ width: 640, height: 480, bytes: png.length })
    expect(preview.preview.sharedWith).toBe(0)

    const outcome = await applyPictureChange(drive, { gameId: 'snes/Zelda.zip', version }, png)
    expect(outcome.status).toBe('done')
    if (outcome.status !== 'done') return

    const list = await readFile(listPath(), 'utf8')
    const newName = /<image>\.\/images\/Zelda-new-[0-9a-f]{6}\.png<\/image>/.exec(list)?.[0]
    expect(newName).toBeTruthy()
    const created = join(games, 'snes', newName!.slice('<image>./'.length, -'</image>'.length))
    expect(await readFile(created)).toEqual(png)
    // The old picture is still there, byte for byte.
    expect(await readFile(join(games, 'snes', 'images', 'Zelda.png'))).toEqual(oldPicture)
    // Only the picture tag moved: the rest of the list is the same bytes.
    expect(list.replace(newName!, '<image>./images/Zelda.png</image>')).toBe(before.toString('utf8'))

    const undone = await undoChange(drive, outcome.changeId)
    expect(undone.status).toBe('done')
    expect(await readFile(listPath())).toEqual(before)
    expect((await readdir(join(games, 'snes', 'images'))).sort()).toEqual(['Zelda.png'])
  })

  it('adds a picture tag to a game that has none', async () => {
    await setUp()
    const version = await versionOf()
    const png = pngBytes(320, 240)
    const outcome = await applyPictureChange(drive, { gameId: 'snes/Mario.zip', version }, png)
    expect(outcome.status).toBe('done')
    const list = await readFile(listPath(), 'utf8')
    expect(list).toMatch(/<name>Mario<\/name>\n\t\t<image>\.\/images\/Mario-new-[0-9a-f]{6}\.png<\/image>\n\t<\/game>/)
  })

  it('says when other games in the list use the same old picture, and leaves it for them', async () => {
    const shared = LIST.replace('<name>Mario</name>', '<name>Mario</name>\n\t\t<image>./images/Zelda.png</image>')
    await setUp(shared)
    const preview = await previewPictureChange(drive, { gameId: 'snes/Zelda.zip' }, pngBytes(320, 240))
    expect(preview.ok && preview.preview.sharedWith).toBe(1)
    const version = await versionOf()
    const outcome = await applyPictureChange(drive, { gameId: 'snes/Zelda.zip', version }, pngBytes(320, 240))
    expect(outcome.status).toBe('done')
    const list = await readFile(listPath(), 'utf8')
    expect(list.match(/Zelda\.png/g)?.length).toBe(1)
  })

  it('shows a picture that is listed but missing on the card as missing, and still lets it be replaced', async () => {
    await setUp(LIST, null)
    const preview = await previewPictureChange(drive, { gameId: 'snes/Zelda.zip' }, pngBytes(320, 240))
    expect(preview.ok && preview.preview.oldMissing).toBe(true)
    expect(preview.ok && preview.oldImage).toBeNull()
    const outcome = await applyPictureChange(drive, { gameId: 'snes/Zelda.zip', version: await versionOf() }, pngBytes(320, 240))
    expect(outcome.status).toBe('done')
  })

  it('refuses when the list changed after the preview, and writes nothing', async () => {
    await setUp()
    const stale = await versionOf()
    await writeFile(listPath(), LIST + '\n', 'utf8')
    const outcome = await applyPictureChange(drive, { gameId: 'snes/Zelda.zip', version: stale }, pngBytes(320, 240))
    expect(outcome).toEqual({ status: 'changed' })
    expect((await readdir(join(games, 'snes', 'images'))).sort()).toEqual(['Zelda.png'])
  })

  it('reports a list with invalid XML and leaves it exactly as it was', async () => {
    const broken = '<gameList>\n\t<game>\n\t\t<path>./Zelda.zip</path>\n\t\t<image>./x.png</image>\n'
    await setUp(broken)
    const before = await readFile(listPath())
    const preview = await previewPictureChange(drive, { gameId: 'snes/Zelda.zip' }, pngBytes(320, 240))
    expect(preview).toEqual({ ok: false, reason: 'This game list is damaged, so it was left alone. Fix it first.' })
    const outcome = await applyPictureChange(drive, { gameId: 'snes/Zelda.zip', version: sha(before) }, pngBytes(320, 240))
    expect(outcome.status).toBe('failed')
    expect(await readFile(listPath())).toEqual(before)
  })

  it('refuses a picture path that climbs out of the console folder', async () => {
    await setUp(LIST.replace('./images/Zelda.png', './../../secret.png'))
    const preview = await previewPictureChange(drive, { gameId: 'snes/Zelda.zip' }, pngBytes(320, 240))
    expect(preview.ok).toBe(false)
  })

  it('refuses a game id that is not a console folder and file, or names a missing game', async () => {
    await setUp()
    for (const gameId of ['', 'snes', 'snes/../x', '../snes/Zelda.zip', 'snes/Nope.zip', 'no-such-folder/Zelda.zip']) {
      const result = await previewPictureChange(drive, { gameId }, pngBytes(320, 240))
      expect(result.ok).toBe(false)
    }
  })

  it('refuses a new picture that is not a PNG', async () => {
    await setUp()
    const outcome = await applyPictureChange(drive, { gameId: 'snes/Zelda.zip', version: await versionOf() }, Buffer.from('nope'))
    expect(outcome.status).toBe('failed')
    expect((await readdir(join(games, 'snes', 'images'))).sort()).toEqual(['Zelda.png'])
  })

  it('handles a list of 10,000 games quickly', async () => {
    const entries: string[] = []
    for (let i = 0; i < 10_000; i++) entries.push(`\t<game>\n\t\t<path>./Game ${i}.zip</path>\n\t\t<name>Game ${i}</name>\n\t\t<image>./images/Game ${i}.png</image>\n\t</game>`)
    await setUp(`<gameList>\n${entries.join('\n')}\n</gameList>\n`, null)
    await writeFile(join(games, 'snes', 'images', 'Game 9999.png'), pngBytes(100, 100))
    const started = Date.now()
    const preview = await previewPictureChange(drive, { gameId: 'snes/Game 9999.zip' }, pngBytes(320, 240))
    expect(preview.ok).toBe(true)
    expect(Date.now() - started).toBeLessThan(20_000)
  }, 30_000)
})

describe('write order', () => {
  it('writes the picture before the list, so a stop before the list leaves the list untouched', async () => {
    await setUp()
    const before = await readFile(listPath())
    const list = await versionOf()
    // The picture's folder is missing, so the first write (the picture) fails and the list is never reached.
    const outcome = await applyPictureEdits(drive, {
      label: 'EASYROMS',
      title: 'Order test',
      edits: [
        { path: 'snes/images-gone/Zelda-new-000000.png', next: pngBytes(320, 240), expectSha: null },
        { path: 'snes/gamelist.xml', next: Buffer.from(LIST.replace('Zelda', 'Changed'), 'utf8'), expectSha: list }
      ]
    })
    expect(outcome.status).toBe('failed')
    expect(await readFile(listPath())).toEqual(before)
  })
})
