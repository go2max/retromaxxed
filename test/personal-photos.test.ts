/*
 * Personal photos. Made-up pictures only: headers are written by hand so the size or orientation can be made to lie.
 * The conversion through Electron's nativeImage is checked in a separate run (see the work log), not here.
 */
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crc32 } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { applyStreamedFiles, listChanges, undoChange, type StreamedFile } from '../src/core/changes'
import {
  carriesPrivateData,
  listPhotos,
  MAX_LISTED,
  MAX_SIDE,
  nextPhotoNumber,
  onBlackScreen,
  orientedSize,
  orientPixels,
  photoCardPath,
  photoViewingNote,
  placement,
  readPictureHeader,
  sizeRefusal,
  SCREEN_HEIGHT,
  SCREEN_WIDTH
} from '../src/core/personal-photos'
import { makePng } from '../src/core/sample'
import type { Drive } from '../src/core/types'

let root: string
let games: string
let drive: Drive

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-photos-'))
  games = join(root, 'EASYROMS')
  await mkdir(games, { recursive: true })
  drive = cardWith('exFAT')
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

function cardWith(filesystem: string, overrides: Partial<Drive> = {}): Drive {
  return {
    id: 'test-card',
    name: 'Test card',
    size: 32_000_000_000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [{ label: 'EASYROMS', filesystem, size: 32_000_000_000, mountPath: games }],
    ...overrides
  }
}

/** A JPEG that is only a header: start, optional EXIF block, and a frame with the size. Enough for the header reader. */
function jpegHeader(width: number, height: number, options: { orientation?: number; gps?: boolean } = {}): Buffer {
  const parts: Buffer[] = [Buffer.from([0xff, 0xd8])]
  if (options.orientation !== undefined || options.gps) {
    const tiff: number[] = [0x4d, 0x4d, 0x00, 0x2a, 0, 0, 0, 8]
    const entries: number[][] = []
    if (options.orientation !== undefined) entries.push([0x01, 0x12, 0x00, 0x03, 0, 0, 0, 1, 0, options.orientation, 0, 0])
    tiff.push(0, entries.length, ...entries.flat(), 0, 0, 0, 0)
    const gpsName = options.gps ? Buffer.from('GPSLatitudeRef') : Buffer.alloc(0)
    const body = Buffer.concat([Buffer.from([0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff]), gpsName])
    const len = body.length + 2
    parts.push(Buffer.from([0xff, 0xe1, len >> 8, len & 0xff]), body)
  }
  const sof = Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 0xff, width >> 8, width & 0xff, 0x03, 1, 0x22, 0, 2, 0x11, 0, 3, 0x11, 0])
  parts.push(sof, Buffer.from([0xff, 0xda, 0x00, 0x02]))
  return Buffer.concat(parts)
}

/** A PNG with an eXIf chunk holding the orientation. */
function pngWithOrientation(width: number, height: number, orientation: number): Buffer {
  const base = makePng(width, height, () => [10, 20, 30])
  const tiff = Buffer.from([0x4d, 0x4d, 0x00, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0x00, 0x03, 0, 0, 0, 1, 0, orientation, 0, 0, 0, 0, 0, 0])
  const chunk = chunkOf('eXIf', tiff)
  const iend = base.indexOf(Buffer.from('IEND')) - 4 // chunk starts 4 bytes before its name
  return Buffer.concat([base.subarray(0, iend), chunk, base.subarray(iend)])
}

function chunkOf(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const td = Buffer.concat([Buffer.from(type), data])
  const sum = Buffer.alloc(4)
  sum.writeUInt32BE(crc32(td))
  return Buffer.concat([len, td, sum])
}

/** Pixels as BGRA, with the given colour per pixel. */
function pixels(width: number, height: number, colour: (x: number, y: number) => [number, number, number, number]): Uint8Array {
  const out = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const [b, g, r, a] = colour(x, y)
      const i = (y * width + x) * 4
      out.set([b, g, r, a], i)
    }
  return out
}

describe('reading a picture header', () => {
  it('reads size and EXIF orientation from a JPEG without decoding it', () => {
    const h = readPictureHeader(jpegHeader(4032, 3024, { orientation: 6 }))
    expect(h).toEqual({ type: 'jpeg', width: 4032, height: 3024, orientation: 6 })
  })

  it('reads the orientation from a PNG eXIf chunk', () => {
    expect(readPictureHeader(pngWithOrientation(30, 20, 8))).toEqual({ type: 'png', width: 30, height: 20, orientation: 8 })
  })

  it('uses orientation 1 when there is none, or the value is out of range', () => {
    expect(readPictureHeader(jpegHeader(10, 10))).toMatchObject({ orientation: 1 })
    expect(readPictureHeader(jpegHeader(10, 10, { orientation: 9 }))).toMatchObject({ orientation: 1 })
  })

  it('refuses a picture whose header claims a size too big to decode', () => {
    expect(readPictureHeader(jpegHeader(20000, 20000))).toEqual({ refused: 'is too large to use' })
    expect(readPictureHeader(jpegHeader(MAX_SIDE + 1, 1))).toEqual({ refused: 'is too large to use' })
  })

  it('refuses a zero size', () => {
    expect(readPictureHeader(jpegHeader(0, 10))).toEqual({ refused: 'has no picture in it' })
  })

  it('returns null for damaged or unknown bytes', () => {
    expect(readPictureHeader(Buffer.from('this is not a picture at all'))).toBeNull()
    expect(readPictureHeader(jpegHeader(100, 100).subarray(0, 12))).toBeNull()
    expect(readPictureHeader(Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff, 0, 0]))).toBeNull()
  })

  it('does not trust a bad EXIF block to crash the reader', () => {
    const bad = Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x0a, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00, 0x00, 0x00, 0xff, 0xc0, 0, 0x11, 8, 0, 5, 0, 7])
    expect(readPictureHeader(bad)).toBeNull()
  })

  it('sizeRefusal allows a phone photo and refuses a huge pixel count', () => {
    expect(sizeRefusal(4032, 3024)).toBeNull()
    expect(sizeRefusal(6000, 6000)).toBe('is too large to use')
  })
})

describe('turning a picture upright', () => {
  // A 2 by 1 picture: A on the left, B on the right.
  const A: [number, number, number, number] = [1, 2, 3, 255]
  const B: [number, number, number, number] = [4, 5, 6, 255]
  const two = () => pixels(2, 1, (x) => (x === 0 ? A : B))

  it('orientation 1 keeps the picture as it is', () => {
    const out = orientPixels(two(), 2, 1, 1)
    expect([out.width, out.height]).toEqual([2, 1])
    expect(Array.from(out.px)).toEqual(Array.from(two()))
  })

  it('orientation 6 turns the picture clockwise: left pixel ends on top', () => {
    const out = orientPixels(two(), 2, 1, 6)
    expect([out.width, out.height]).toEqual([1, 2])
    expect(Array.from(out.px.subarray(0, 4))).toEqual(A)
    expect(Array.from(out.px.subarray(4, 8))).toEqual(B)
  })

  it('orientation 8 turns the picture anticlockwise: left pixel ends at the bottom', () => {
    const out = orientPixels(two(), 2, 1, 8)
    expect(Array.from(out.px.subarray(0, 4))).toEqual(B)
    expect(Array.from(out.px.subarray(4, 8))).toEqual(A)
  })

  it('each orientation, applied with its opposite, gives the original back', () => {
    const img = pixels(3, 2, (x, y) => [x * 40, y * 90, 7, 255])
    const pairs: [number, number][] = [[2, 2], [3, 3], [4, 4], [5, 5], [6, 8], [8, 6], [7, 7]]
    for (const [first, second] of pairs) {
      const once = orientPixels(img, 3, 2, first)
      const back = orientPixels(once.px, once.width, once.height, second)
      expect(back.width).toBe(3)
      expect(back.height).toBe(2)
      expect(Array.from(back.px)).toEqual(Array.from(img))
    }
  })

  it('orientations 5 to 8 swap width and height', () => {
    expect(orientedSize(4032, 3024, 6)).toEqual({ width: 3024, height: 4032 })
    expect(orientedSize(4032, 3024, 3)).toEqual({ width: 4032, height: 3024 })
  })
})

describe('fitting to the screen', () => {
  it('fit keeps the whole picture inside and centres it', () => {
    expect(placement(1280, 960, 'fit')).toEqual({ width: 640, height: 480, x: 0, y: 0 })
    expect(placement(320, 480, 'fit')).toEqual({ width: 320, height: 480, x: 160, y: 0 })
  })

  it('fill covers the screen and cuts the overflow from the middle', () => {
    expect(placement(320, 480, 'fill')).toEqual({ width: 640, height: 960, x: 0, y: -240 })
  })

  it('a transparent pixel becomes black, and the screen is always full size', () => {
    const place = placement(2, 2, 'fit')
    const out = onBlackScreen(pixels(place.width, place.height, () => [200, 200, 200, 0]), place)
    expect(out.length).toBe(SCREEN_WIDTH * SCREEN_HEIGHT * 4)
    expect([out[0], out[1], out[2], out[3]]).toEqual([0, 0, 0, 255])
  })

  it('a picture placed off the screen is cut, not written outside', () => {
    const place = placement(320, 480, 'fill')
    const out = onBlackScreen(pixels(place.width, place.height, () => [9, 9, 9, 255]), place)
    expect(out.length).toBe(SCREEN_WIDTH * SCREEN_HEIGHT * 4)
    expect(out[0]).toBe(9)
  })
})

describe('camera and location data', () => {
  it('finds a GPS block in a JPEG', () => {
    expect(carriesPrivateData(jpegHeader(10, 10, { gps: true }))).toBe(true)
  })

  it('finds an EXIF block and an XMP block', () => {
    expect(carriesPrivateData(jpegHeader(10, 10, { orientation: 6 }))).toBe(true)
    expect(carriesPrivateData(Buffer.from('xx http://ns.adobe.com/xap/1.0/ xx'))).toBe(true)
  })

  it('finds an eXIf chunk in a PNG', () => {
    expect(carriesPrivateData(pngWithOrientation(4, 4, 6))).toBe(true)
  })

  it('a plain picture with no extra blocks is clean', () => {
    expect(carriesPrivateData(makePng(8, 8, () => [1, 2, 3]))).toBe(false)
  })
})

describe('copy names', () => {
  it('uses forward slashes and three digits', () => {
    expect(photoCardPath(1)).toBe('photos/rk-photo-001.jpg')
    expect(photoCardPath(1234)).toBe('photos/rk-photo-1234.jpg')
  })

  it('numbers after the highest copy and ignores other files', () => {
    expect(nextPhotoNumber([])).toBe(1)
    expect(nextPhotoNumber(['rk-photo-001.jpg', 'rk-photo-007.jpg', 'holiday.jpg', 'rk-photo-x.jpg'])).toBe(8)
    expect(nextPhotoNumber(['RK-PHOTO-002.JPG'])).toBe(3)
  })
})

describe('listing the copies on the card', () => {
  it('says there is no folder yet, rather than showing an empty one', async () => {
    const result = await listPhotos(drive)
    expect(result.state).toBe('no-folder')
  })

  it('lists only copies this app made and counts the rest', async () => {
    await mkdir(join(games, 'photos'))
    await writeFile(join(games, 'photos', 'rk-photo-001.jpg'), 'a')
    await writeFile(join(games, 'photos', 'rk-photo-002.jpg'), 'bb')
    await writeFile(join(games, 'photos', 'family.jpg'), 'x')
    const result = await listPhotos(drive)
    expect(result.state).toBe('ok')
    expect(result.photos.map((p) => p.name)).toEqual(['rk-photo-001.jpg', 'rk-photo-002.jpg'])
    expect(result.otherFiles).toBe(1)
  })

  it('says a folder that is not a folder could not be read', async () => {
    await writeFile(join(games, 'photos'), 'not a folder')
    expect((await listPhotos(drive)).state).toBe('unreadable')
  })

  it('does not follow a link named photos', async () => {
    const elsewhere = join(root, 'elsewhere')
    await mkdir(elsewhere)
    await symlink(elsewhere, join(games, 'photos'))
    expect((await listPhotos(drive)).state).toBe('unreadable')
  })

  it('refuses a card that is not allowed', async () => {
    const system = cardWith('exFAT', { system: true })
    expect((await listPhotos(system)).state).toBe('refused')
  })

  it('cuts a long list and says so', async () => {
    await mkdir(join(games, 'photos'))
    for (let i = 1; i <= MAX_LISTED + 5; i++) await writeFile(join(games, 'photos', `rk-photo-${String(i).padStart(4, '0')}.jpg`), 'x')
    const result = await listPhotos(drive)
    expect(result.photos.length).toBe(MAX_LISTED)
    expect(result.cut).toBe(true)
  })
})

describe('copying through the change record', () => {
  function copyOf(bytes: Buffer): StreamedFile {
    return {
      path: 'photos/rk-photo-001.jpg',
      bytes: bytes.length,
      crc32: crc32(bytes),
      open: async () =>
        (async function* () {
          yield bytes
        })()
    }
  }

  it('writes a new copy and undo removes it, leaving the card as it was', async () => {
    const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(500, 3)])
    const outcome = await applyStreamedFiles(drive, [copyOf(jpg)], 'Copy a picture', () => {})
    expect(outcome.status).toBe('done')
    expect(await readFile(join(games, 'photos', 'rk-photo-001.jpg'))).toEqual(jpg)
    const changes = await listChanges(drive)
    expect(changes.length).toBe(1)
    const undone = await undoChange(drive, changes[0]!.id)
    expect(undone.status).toBe('done')
    expect((await listPhotos(drive)).photos).toEqual([])
  })

  it('never overwrites an existing copy', async () => {
    await mkdir(join(games, 'photos'))
    await writeFile(join(games, 'photos', 'rk-photo-001.jpg'), 'keep me')
    const outcome = await applyStreamedFiles(drive, [copyOf(Buffer.from('new'))], 'Copy a picture', () => {})
    expect(outcome.status).toBe('failed')
    expect(await readFile(join(games, 'photos', 'rk-photo-001.jpg'), 'utf8')).toBe('keep me')
  })
})

describe('viewing note on the photos page', () => {
  // No step is checked on a real handheld yet, so every family gets no steps and a plain sentence saying so.
  it('ArkOS-family card: says no checked steps exist, names the photos folder', () => {
    const note = photoViewingNote('arkos-family')
    expect(note.family).toBe('arkos-family')
    expect(note.folder).toBe('photos/')
    expect(note.steps).toEqual([])
    expect(note.lines.join(' ')).toMatch(/ArkOS-family system\. We have no checked steps/)
    expect(note.lines.join(' ')).toMatch(/not checked on a real handheld/)
  })

  it('EmuELEC-type card: says no checked steps exist', () => {
    const note = photoViewingNote('emuelec-family')
    expect(note.steps).toEqual([])
    expect(note.lines.join(' ')).toMatch(/EmuELEC-type system\. We have no checked steps/)
  })

  it('unknown card: says it could not tell the system, and gives no steps', () => {
    const note = photoViewingNote('unknown')
    expect(note.steps).toEqual([])
    expect(note.lines.join(' ')).toMatch(/could not tell which system/)
    expect(note.lines.join(' ')).not.toMatch(/ArkOS|EmuELEC/)
  })

  it('every family uses forward slashes in the folder, never a Windows separator', () => {
    for (const family of ['arkos-family', 'emuelec-family', 'unknown'] as const) {
      const note = photoViewingNote(family)
      expect(note.folder).not.toMatch(/\\/)
      expect(note.lines[0]).toContain('photos/ folder')
    }
  })
})
