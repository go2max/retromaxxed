import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { undoChange } from '../src/core/changes'
import { applyPictureChange, MAX_SIDE, pictureSize, previewPictureChange } from '../src/core/picture-change'
import { readList } from '../src/core/edit-details'
import { artGeometry, parseArtMode, parseShotNumber } from '../src/core/screenshot-art'
import { findScreenshots, readShotBytes } from '../src/core/screenshots'
import type { Drive } from '../src/core/types'

// Same kind of pictures as picture-change.test.ts: real headers, no pixel data. Only sizes are read here.
function pngBytes(width: number, height: number, tail = 'data'): Buffer {
  const head = Buffer.alloc(24)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head, 0)
  head.writeUInt32BE(13, 8)
  head.write('IHDR', 12, 'latin1')
  head.writeUInt32BE(width, 16)
  head.writeUInt32BE(height, 20)
  return Buffer.concat([head, Buffer.from(tail)])
}

// Fault injection: while set, the rename that puts a gamelist.xml in place fails like a full card would.
const failListWrite = vi.hoisted(() => ({ on: false }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...real,
    rename: async (from: string, to: string) => {
      if (failListWrite.on && /gamelist\.xml$/i.test(to)) {
        const error = new Error('ENOSPC: no space left on device') as NodeJS.ErrnoException
        error.code = 'ENOSPC'
        throw error
      }
      return real.rename(from, to)
    }
  }
})

const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex')

let root: string
let games: string
let drive: Drive
const consoleDir = () => join(games, 'snes')
const listPath = () => join(consoleDir(), 'gamelist.xml')
const SHOT = 'Zelda-2024-01-02-18-33-51.png'

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-shot-art-'))
  games = join(root, 'EASYROMS')
  await mkdir(join(consoleDir(), 'images'), { recursive: true })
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
  '\t<game>',
  '\t\t<path>./Mario.zip</path>',
  '\t\t<name>Mario</name>',
  '\t</game>',
  '</gameList>',
  ''
].join('\n')

async function setUp() {
  await writeFile(listPath(), LIST, 'utf8')
  await writeFile(join(consoleDir(), 'images', 'Zelda.png'), pngBytes(800, 600, 'old'))
  await writeFile(join(consoleDir(), 'Zelda.zip'), 'not a real game, just a name')
  await writeFile(join(consoleDir(), SHOT), pngBytes(640, 480, 'screenshot'))
}

describe('how a screenshot is cut and sized', () => {
  it('whole picture keeps every pixel and only scales down when the longest side is too big', () => {
    expect(artGeometry(640, 480, 'whole')).toEqual({ crop: { x: 0, y: 0, width: 640, height: 480 }, to: { width: 640, height: 480 } })
    const big = artGeometry(4000, 3000, 'whole')
    expect(big.crop).toEqual({ x: 0, y: 0, width: 4000, height: 3000 })
    expect(big.to).toEqual({ width: MAX_SIDE, height: 768 })
  })

  it('fill the box cuts a square from the middle, so the cut is centred and never runs past the edge', () => {
    // A 640x480 screen: the square is 480 wide, centred, so 80 px are dropped from each side.
    expect(artGeometry(640, 480, 'fill')).toEqual({ crop: { x: 80, y: 0, width: 480, height: 480 }, to: { width: 480, height: 480 } })
    // A tall screenshot: the square is cut from the middle of the height.
    expect(artGeometry(480, 640, 'fill')).toEqual({ crop: { x: 0, y: 80, width: 480, height: 480 }, to: { width: 480, height: 480 } })
    // A square big screenshot is scaled to the same limit as any other picture.
    expect(artGeometry(3000, 3000, 'fill').to).toEqual({ width: MAX_SIDE, height: MAX_SIDE })
  })

  it('refuses any mode other than the two known ones, and any shot number that is not a whole number from the list', () => {
    expect(parseArtMode('whole')).toBe('whole')
    expect(parseArtMode('fill')).toBe('fill')
    for (const bad of ['crop', 'Fill', '', null, 1, { mode: 'fill' }]) expect(parseArtMode(bad)).toBeNull()
    expect(parseShotNumber(0)).toBe(0)
    expect(parseShotNumber(12)).toBe(12)
    for (const bad of [-1, 1.5, NaN, Infinity, '3', null, 2 ** 60]) expect(parseShotNumber(bad)).toBeNull()
  })
})

describe('a screenshot as a game picture', () => {
  it('reads the screenshot from the card as a real PNG, and refuses a file that only has the name', async () => {
    await setUp()
    const found = await findScreenshots(drive)
    expect(found.shots.length).toBe(1)
    const shot = found.shots[0]!
    expect(shot.matched).toBe(true)
    const bytes = await readShotBytes(drive, shot.path)
    expect(bytes).not.toBeNull()
    expect(pictureSize(bytes!)).toEqual({ type: 'png', width: 640, height: 480 })

    // A file with a screenshot-shaped name that is only text is not read.
    await writeFile(join(consoleDir(), 'Mario-2024-01-02-18-33-51.png'), 'this is text, not a picture')
    const listed = (await findScreenshots(drive)).shots.find((s) => s.name === 'Mario-2024-01-02-18-33-51.png')
    expect(listed).toBeDefined()
    expect(await readShotBytes(drive, listed!.path)).toBeNull()
  })

  it('makes the change, leaves the screenshot byte for byte the same, and deleting the screenshot leaves the artwork', async () => {
    await setUp()
    const shotPath = join(consoleDir(), SHOT)
    const shotBefore = sha(await readFile(shotPath))
    const version = sha(await readFile(listPath()))
    const picture = pngBytes(480, 480, 'fill') // what the main process makes from a 640x480 screenshot in fill mode

    const outcome = await applyPictureChange(drive, { gameId: 'snes/Zelda.zip', version }, picture)
    expect(outcome.status).toBe('done')
    expect(sha(await readFile(shotPath))).toBe(shotBefore)

    await unlink(shotPath)
    const list = await readFile(listPath(), 'utf8')
    const newRel = /<image>\.\/(images\/Zelda-new-[0-9a-f]{6}\.png)<\/image>/.exec(list)?.[1]
    expect(newRel).toBeDefined()
    expect(await readFile(join(consoleDir(), newRel!))).toEqual(picture)
  })

  it('undo puts back the old picture and the list exactly as they were', async () => {
    await setUp()
    const before = await readFile(listPath())
    const oldPicture = await readFile(join(consoleDir(), 'images', 'Zelda.png'))
    const version = sha(before)
    const outcome = await applyPictureChange(drive, { gameId: 'snes/Zelda.zip', version }, pngBytes(480, 480, 'fill'))
    expect(outcome.status).toBe('done')
    if (outcome.status !== 'done') return
    expect((await undoChange(drive, outcome.changeId)).status).toBe('done')
    expect(await readFile(listPath())).toEqual(before)
    expect(await readFile(join(consoleDir(), 'images', 'Zelda.png'))).toEqual(oldPicture)
    expect((await readdir(join(consoleDir(), 'images'))).sort()).toEqual(['Zelda.png'])
  })

  it('shows the old and new pictures in the preview, and the new one is the screenshot size it was made to be', async () => {
    await setUp()
    const preview = await previewPictureChange(drive, { gameId: 'snes/Zelda.zip' }, pngBytes(640, 480, 'whole'))
    expect(preview.ok).toBe(true)
    if (!preview.ok) return
    expect(preview.preview.old).toMatchObject({ width: 800, height: 600 })
    expect(preview.preview.next).toMatchObject({ width: 640, height: 480 })
    expect(preview.oldImage).not.toBeNull()
  })

  it('refuses a game that is not in the list, and leaves the card alone', async () => {
    await setUp()
    const before = await readFile(listPath())
    const version = sha(before)
    const outcome = await applyPictureChange(drive, { gameId: 'snes/Sonic.zip', version }, pngBytes(480, 480, 'fill'))
    expect(outcome.status).toBe('failed')
    expect(await readFile(listPath())).toEqual(before)
  })

  it('refuses when the list changed after the preview, and writes nothing', async () => {
    await setUp()
    const version = sha(await readFile(listPath()))
    await writeFile(listPath(), LIST.replace('Mario', 'Mario Bros'), 'utf8')
    const changed = await readFile(listPath())
    const outcome = await applyPictureChange(drive, { gameId: 'snes/Zelda.zip', version }, pngBytes(480, 480, 'fill'))
    expect(outcome.status).toBe('changed')
    expect(await readFile(listPath())).toEqual(changed)
    expect((await readdir(join(consoleDir(), 'images'))).sort()).toEqual(['Zelda.png'])
  })

  it('refuses a screenshot made into a picture that is not a PNG, and does not write', async () => {
    await setUp()
    const before = await readFile(listPath())
    const version = sha(before)
    const outcome = await applyPictureChange(drive, { gameId: 'snes/Zelda.zip', version }, Buffer.from('not a picture'))
    expect(outcome.status).toBe('failed')
    expect(await readFile(listPath())).toEqual(before)
  })

  it('a game with no entry in the list gets a minimal one (path, name, picture), and the other entries keep their bytes', async () => {
    await setUp()
    await writeFile(join(consoleDir(), 'Metroid.zip'), 'x')
    const before = await readFile(listPath(), 'utf8')
    const preview = await previewPictureChange(drive, { gameId: 'snes/Metroid.zip' }, pngBytes(480, 480, 'fill'))
    expect(preview.ok).toBe(true)
    if (!preview.ok) return
    expect(preview.preview.listed).toBe(false)
    const outcome = await applyPictureChange(drive, { gameId: 'snes/Metroid.zip', version: preview.version }, pngBytes(480, 480, 'fill'))
    expect(outcome.status).toBe('done')

    const after = await readFile(listPath(), 'utf8')
    const close = before.lastIndexOf('</gameList>')
    expect(after.startsWith(before.slice(0, close))).toBe(true)
    expect(after).toMatch(/<game>\n\t\t<path>\.\/Metroid\.zip<\/path>\n\t\t<name>Metroid<\/name>\n\t\t<image>\.\/images\/Metroid-new-[0-9a-f]{6}\.png<\/image>\n\t<\/game>\n<\/gameList>\n$/)
    const parsed = readList(after)
    expect(parsed?.entries.map((e) => e.path)).toEqual(['Zelda.zip', 'Mario.zip', 'Metroid.zip'])
  })

  it('undo of a new entry gives back the exact old list and removes only the new picture', async () => {
    await setUp()
    await writeFile(join(consoleDir(), 'Metroid.zip'), 'x')
    const before = await readFile(listPath())
    const version = sha(before)
    const outcome = await applyPictureChange(drive, { gameId: 'snes/Metroid.zip', version }, pngBytes(480, 480, 'fill'))
    expect(outcome.status).toBe('done')
    if (outcome.status !== 'done') return
    expect((await undoChange(drive, outcome.changeId)).status).toBe('done')
    expect(await readFile(listPath())).toEqual(before)
    expect((await readdir(join(consoleDir(), 'images'))).sort()).toEqual(['Zelda.png'])
  })

  it('a console with no gamelist.xml yet gets a valid list with one entry, and undo removes that list again', async () => {
    await mkdir(join(games, 'gba'), { recursive: true })
    await writeFile(join(games, 'gba', 'Pokemon.gba'), 'x')
    const drive2: Drive = { ...drive }
    const preview = await previewPictureChange(drive2, { gameId: 'gba/Pokemon.gba' }, pngBytes(480, 480, 'fill'))
    expect(preview.ok).toBe(true)
    if (!preview.ok) return
    const outcome = await applyPictureChange(drive2, { gameId: 'gba/Pokemon.gba', version: preview.version }, pngBytes(480, 480, 'fill'))
    expect(outcome.status).toBe('done')
    if (outcome.status !== 'done') return
    const list = await readFile(join(games, 'gba', 'gamelist.xml'), 'utf8')
    expect(list).toMatch(/^<\?xml version="1\.0"\?>\n<gameList>\n\t<game>\n\t\t<path>\.\/Pokemon\.gba<\/path>\n\t\t<name>Pokemon<\/name>\n\t\t<image>\.\/(images\/)?Pokemon-new-[0-9a-f]{6}\.png<\/image>\n\t<\/game>\n<\/gameList>\n$/)
    expect(readList(list)?.entries.map((e) => e.path)).toEqual(['Pokemon.gba'])
    expect((await undoChange(drive2, outcome.changeId)).status).toBe('done')
    await expect(readFile(join(games, 'gba', 'gamelist.xml'))).rejects.toThrow()
    expect(await readdir(join(games, 'gba'))).toEqual(['Pokemon.gba'])
  })

  it('a name with & and < in it is written as text, and reads back as the same name', async () => {
    await setUp()
    await writeFile(join(consoleDir(), 'Fish & Chips (Demo).zip'), 'x')
    const preview = await previewPictureChange(drive, { gameId: 'snes/Fish & Chips (Demo).zip' }, pngBytes(480, 480, 'fill'))
    expect(preview.ok).toBe(true)
    if (!preview.ok) return
    expect((await applyPictureChange(drive, { gameId: 'snes/Fish & Chips (Demo).zip', version: preview.version }, pngBytes(480, 480, 'fill'))).status).toBe('done')
    const list = await readFile(listPath(), 'utf8')
    expect(list).toContain('<path>./Fish &amp; Chips (Demo).zip</path>')
    expect(list).toContain('<name>Fish &amp; Chips (Demo)</name>')
    expect(readList(list)?.entries.map((e) => e.path)).toContain('Fish & Chips (Demo).zip')
  })

  it('a damaged list is refused with a reason, and the list and pictures are left exactly as they were', async () => {
    await setUp()
    const damaged = LIST.slice(0, LIST.indexOf('\t<game>', 40) + 10) // cut off in the middle of an entry
    await writeFile(listPath(), damaged, 'utf8')
    const before = await readFile(listPath())
    const preview = await previewPictureChange(drive, { gameId: 'snes/Zelda.zip' }, pngBytes(480, 480, 'fill'))
    expect(preview).toEqual({ ok: false, reason: 'This game list is damaged, so it was left alone. Fix it first.' })
    const outcome = await applyPictureChange(drive, { gameId: 'snes/Zelda.zip', version: sha(before) }, pngBytes(480, 480, 'fill'))
    expect(outcome.status).toBe('failed')
    expect(await readFile(listPath())).toEqual(before)
    expect((await readdir(join(consoleDir(), 'images'))).sort()).toEqual(['Zelda.png'])
  })

  it('a list that appears after the preview is refused, not used as if it were absent', async () => {
    await mkdir(join(games, 'gba'), { recursive: true })
    await writeFile(join(games, 'gba', 'Pokemon.gba'), 'x')
    const preview = await previewPictureChange(drive, { gameId: 'gba/Pokemon.gba' }, pngBytes(480, 480, 'fill'))
    expect(preview.ok).toBe(true)
    if (!preview.ok) return
    const other = '<gameList>\n</gameList>\n'
    await writeFile(join(games, 'gba', 'gamelist.xml'), other, 'utf8')
    const outcome = await applyPictureChange(drive, { gameId: 'gba/Pokemon.gba', version: preview.version }, pngBytes(480, 480, 'fill'))
    expect(outcome.status).toBe('changed')
    expect(await readFile(join(games, 'gba', 'gamelist.xml'), 'utf8')).toBe(other)
  })
})

describe('a write that fails part way', () => {
  it('when the list cannot be written after the picture, the picture is taken back and the old artwork stays', async () => {
    await setUp()
    const before = await readFile(listPath())
    const oldPicture = await readFile(join(consoleDir(), 'images', 'Zelda.png'))
    const version = sha(before)
    failListWrite.on = true
    const outcome = await applyPictureChange(drive, { gameId: 'snes/Zelda.zip', version }, pngBytes(480, 480, 'fill'))
    failListWrite.on = false
    expect(outcome.status).toBe('failed')
    expect(await readFile(listPath())).toEqual(before)
    expect(await readFile(join(consoleDir(), 'images', 'Zelda.png'))).toEqual(oldPicture)
    expect((await readdir(join(consoleDir(), 'images'))).sort()).toEqual(['Zelda.png'])
  })
})
