import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Drive } from '../src/core/types'
import {
  estimateAfter,
  previewArt,
  findArtPictures,
  headerOfBytes,
  planArt,
  readHeader,
  refusalFor,
  runShrink,
  sampleEvenly,
  shrinkBytes,
  targetSize,
  type PictureCodec,
  type RunIo,
  type RunItem
} from '../src/core/art-shrink'

// Made-up pictures only. Headers are real; the pixels are not, so a fake codec stands in for the real one.

function pngBytes(width: number, height: number, opts: { colourType?: number; trns?: boolean; pad?: number } = {}): Buffer {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = opts.colourType ?? 2
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8)
    head.writeUInt32BE(data.length, 0)
    head.write(type, 4, 'ascii')
    return Buffer.concat([head, data, Buffer.alloc(4)])
  }
  const parts = [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr)]
  if (opts.trns) parts.push(chunk('tRNS', Buffer.from([0, 0])))
  parts.push(chunk('IDAT', Buffer.alloc(opts.pad ?? 64)), chunk('IEND', Buffer.alloc(0)))
  return Buffer.concat(parts)
}

function jpegBytes(width: number, height: number, opts: { orientation?: number; pad?: number } = {}): Buffer {
  const parts: Buffer[] = [Buffer.from([0xff, 0xd8])]
  if (opts.orientation !== undefined) {
    // APP1 with a little-endian TIFF block holding one orientation entry.
    const tiff = Buffer.alloc(8 + 2 + 12 + 4)
    tiff.write('II', 0, 'ascii')
    tiff.writeUInt16LE(42, 2)
    tiff.writeUInt32LE(8, 4)
    tiff.writeUInt16LE(1, 8)
    tiff.writeUInt16LE(0x0112, 10)
    tiff.writeUInt16LE(3, 12)
    tiff.writeUInt32LE(1, 14)
    tiff.writeUInt16LE(opts.orientation, 18)
    const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff])
    const len = Buffer.alloc(2)
    len.writeUInt16BE(body.length + 2, 0)
    parts.push(Buffer.from([0xff, 0xe1]), len, body)
  }
  if (opts.pad) {
    const len = Buffer.alloc(2)
    len.writeUInt16BE(opts.pad + 2, 0)
    parts.push(Buffer.from([0xff, 0xfe]), len, Buffer.alloc(opts.pad))
  }
  const sof = Buffer.alloc(19)
  sof[0] = 0xff
  sof[1] = 0xc0
  sof.writeUInt16BE(17, 2)
  sof[4] = 8
  sof.writeUInt16BE(height, 5)
  sof.writeUInt16BE(width, 7)
  sof[9] = 3
  parts.push(sof, Buffer.from([0xff, 0xd9]))
  return Buffer.concat(parts)
}

/** A stand-in codec: re-makes the picture at the new size with the same type and transparency. */
function fakeCodec(opts: { growBy?: number } = {}): PictureCodec {
  return {
    async decodeSize(bytes) {
      if (Buffer.from(bytes).includes('BAD!')) return null
      const h = await headerOfBytes(bytes)
      return h.ok ? { width: h.header.width, height: h.header.height } : null
    },
    async resize(bytes, type, width, height) {
      if (Buffer.from(bytes).includes('BAD!')) return null
      const h = await headerOfBytes(bytes)
      if (!h.ok) return null
      if (type === 'image/png') {
        return new Uint8Array(pngBytes(width, height, { colourType: h.header.transparent ? 6 : 2, trns: false, pad: 64 + (opts.growBy ?? 0) }))
      }
      return new Uint8Array(jpegBytes(width, height, { pad: 0 + (opts.growBy ?? 0) }))
    }
  }
}

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'studio-art-shrink-'))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

async function headerOf(bytes: Buffer) {
  return readHeader({ size: bytes.length, read: async (o, l) => bytes.subarray(o, o + l) })
}

describe('reading headers', () => {
  it('reads the size of a PNG and a JPEG without the pixels', async () => {
    const png = await headerOf(pngBytes(1200, 900, { pad: 5_000_000 }))
    expect(png).toMatchObject({ ok: true, header: { type: 'image/png', width: 1200, height: 900, transparent: false } })
    const jpg = await headerOf(jpegBytes(640, 480))
    expect(jpg).toMatchObject({ ok: true, header: { type: 'image/jpeg', width: 640, height: 480, orientation: null } })
  })

  it('notes transparency from the colour type or a tRNS chunk', async () => {
    expect(await headerOf(pngBytes(10, 10, { colourType: 6 }))).toMatchObject({ ok: true, header: { transparent: true } })
    expect(await headerOf(pngBytes(10, 10, { trns: true }))).toMatchObject({ ok: true, header: { transparent: true } })
  })

  it('reads the EXIF orientation of a JPEG', async () => {
    expect(await headerOf(jpegBytes(300, 200, { orientation: 6 }))).toMatchObject({ ok: true, header: { orientation: 6 } })
    expect(await headerOf(jpegBytes(300, 200, { orientation: 1 }))).toMatchObject({ ok: true, header: { orientation: 1 } })
  })

  it('reports a damaged or truncated file rather than throwing', async () => {
    const junk = Buffer.from('this is not a picture at all')
    expect(await headerOf(junk)).toMatchObject({ ok: false })
    expect(await headerOf(pngBytes(100, 100).subarray(0, 20))).toMatchObject({ ok: false })
    expect(await headerOf(jpegBytes(100, 100).subarray(0, 6))).toMatchObject({ ok: false })
  })
})

describe('sizes', () => {
  it('makes a 1200 px wide picture 480 px wide with the same proportions', () => {
    expect(targetSize(1200, 900, 480)).toEqual({ width: 480, height: 360 })
  })

  it('leaves a 200 px wide picture unchanged', () => {
    expect(targetSize(200, 150, 480)).toBeNull()
    expect(targetSize(200, 150, 320)).toBeNull()
  })

  it('applies the height limit to a tall picture and keeps its proportions', () => {
    expect(targetSize(300, 1200, 480)).toEqual({ width: 120, height: 480 })
  })

  it('never enlarges, even when the picture is smaller than the choice', () => {
    expect(targetSize(100, 100, 320)).toBeNull()
  })

  it('refuses pictures over 64 megapixels or 40 MB, with a plain reason', async () => {
    const big = await headerOf(pngBytes(9000, 8000))
    if (!big.ok) throw new Error('header')
    expect(refusalFor(1000, big.header)).toBe('Over 64 megapixels. Left as it is.')
    const small = await headerOf(pngBytes(10, 10))
    if (!small.ok) throw new Error('header')
    expect(refusalFor(41 * 1024 * 1024, small.header)).toBe('Over 40 MB. Left as it is.')
  })
})

describe('shrinking one picture', () => {
  it('shrinks a 1200 px picture to 480 px wide and keeps its type', async () => {
    const bytes = pngBytes(1200, 900, { pad: 2000 })
    const header = await headerOf(bytes)
    if (!header.ok) throw new Error('header')
    const out = await shrinkBytes(new Uint8Array(bytes), header.header, 480, fakeCodec())
    expect(out).toMatchObject({ status: 'shrunk', width: 480, height: 360 })
  })

  it('keeps transparency in a PNG', async () => {
    const bytes = pngBytes(900, 900, { colourType: 6, pad: 2000 })
    const header = await headerOf(bytes)
    if (!header.ok) throw new Error('header')
    const codec = fakeCodec()
    const out = await shrinkBytes(new Uint8Array(bytes), header.header, 480, codec)
    expect(out.status).toBe('shrunk')
    // A codec that drops the alpha channel is refused, so the original is kept.
    const flat: PictureCodec = {
      decodeSize: codec.decodeSize,
      resize: async (b, t, w, h) => new Uint8Array(pngBytes(w, h, { colourType: 2, pad: 10 }))
    }
    expect(await shrinkBytes(new Uint8Array(bytes), header.header, 480, flat)).toEqual({ status: 'skipped', reason: 'Transparency would be lost. Left as it is.' })
  })

  it('refuses a new picture that is not smaller than the old one', async () => {
    const bytes = pngBytes(1000, 800, { pad: 10 })
    const header = await headerOf(bytes)
    if (!header.ok) throw new Error('header')
    const out = await shrinkBytes(new Uint8Array(bytes), header.header, 480, fakeCodec({ growBy: 5000 }))
    expect(out).toEqual({ status: 'skipped', reason: "The new picture wouldn't be smaller. Left as it is." })
  })

  it('leaves a picture unchanged when it is already small', async () => {
    const bytes = pngBytes(200, 150)
    const header = await headerOf(bytes)
    if (!header.ok) throw new Error('header')
    expect(await shrinkBytes(new Uint8Array(bytes), header.header, 480, fakeCodec())).toEqual({ status: 'unchanged' })
  })
})

describe('finding and planning pictures on a card', () => {
  async function card(): Promise<string> {
    const games = join(dir, 'EASYROMS')
    await mkdir(join(games, 'gba', 'images'), { recursive: true })
    await mkdir(join(games, 'snes', 'images'), { recursive: true })
    await mkdir(join(games, 'gba', 'saves'), { recursive: true })
    await writeFile(join(games, 'gba', 'images', 'Big-image.png'), pngBytes(1200, 900, { pad: 3000 }))
    await writeFile(join(games, 'gba', 'images', 'Small-image.png'), pngBytes(200, 150))
    await writeFile(join(games, 'gba', 'images', 'Tall-image.png'), pngBytes(300, 1200, { pad: 3000 }))
    await writeFile(join(games, 'gba', 'images', 'Turned-image.jpg'), jpegBytes(1200, 900, { orientation: 6, pad: 3000 }))
    await writeFile(join(games, 'gba', 'images', 'Broken-image.png'), Buffer.from('not really a picture'))
    await writeFile(join(games, 'gba', 'saves', 'Save.png'), pngBytes(1200, 900))
    await writeFile(join(games, 'snes', 'images', 'Wide-image.jpg'), jpegBytes(1000, 500, { pad: 3000 }))
    return games
  }

  it('lists only pictures in known consoles\' images folders', async () => {
    const games = await card()
    await mkdir(join(games, 'themes', 'images'), { recursive: true })
    await writeFile(join(games, 'themes', 'images', 'Theme.png'), pngBytes(1200, 900))
    const found = await findArtPictures(games)
    const names = found.pictures.map((p) => p.name).sort()
    expect(names).toEqual([
      'gba/images/Big-image.png',
      'gba/images/Broken-image.png',
      'gba/images/Small-image.png',
      'gba/images/Tall-image.png',
      'gba/images/Turned-image.jpg',
      'snes/images/Wide-image.jpg'
    ])
  })

  it('does not follow symbolic links', async () => {
    const games = await card()
    try {
      await symlink(join(games, 'gba', 'images', 'Big-image.png'), join(games, 'gba', 'images', 'Link-image.png'))
    } catch {
      return // this computer may not allow links; the rule still holds in the code.
    }
    const found = await findArtPictures(games)
    expect(found.pictures.some((p) => p.name.includes('Link-image'))).toBe(false)
  })

  it('sorts pictures into shrink, unchanged and skipped, with a reason for each skip', async () => {
    const games = await card()
    const found = await findArtPictures(games)
    const plan = await planArt(found.pictures, 480)
    expect(plan.found).toBe(6)
    expect(plan.candidates.map((c) => c.name).sort()).toEqual(['gba/images/Big-image.png', 'gba/images/Tall-image.png', 'snes/images/Wide-image.jpg'].sort())
    expect(plan.unchanged).toBe(1)
    const reasons = Object.fromEntries(plan.skipped.map((s) => [s.name, s.reason]))
    expect(reasons['gba/images/Turned-image.jpg']).toMatch(/Rotated photo/)
    expect(reasons['gba/images/Broken-image.png']).toMatch(/Damaged/)
  })

  it('reports the picture size and a target for each candidate', async () => {
    const games = await card()
    const plan = await planArt((await findArtPictures(games)).pictures, 480)
    const tall = plan.candidates.find((c) => c.name === 'gba/images/Tall-image.png')
    expect(tall?.target).toEqual({ width: 120, height: 480 })
  })
})

describe('running over a set of pictures', () => {
  /** In-memory card: keeps each file's bytes, and the original until the change is accepted. */
  function memoryCard(files: Record<string, Buffer>) {
    const current = new Map<string, Uint8Array>(Object.entries(files).map(([k, v]) => [k, new Uint8Array(v)]))
    const originals = new Map<string, Uint8Array>()
    const io: RunIo = {
      async replace(item, bytes) {
        if (!originals.has(item.name)) originals.set(item.name, current.get(item.name)!)
        current.set(item.name, bytes)
        return current.get(item.name)!
      },
      async restore(item) {
        current.set(item.name, originals.get(item.name)!)
      }
    }
    return { current, originals, io }
  }

  async function itemsFor(files: Record<string, Buffer>): Promise<RunItem[]> {
    const items: RunItem[] = []
    for (const [name, bytes] of Object.entries(files)) {
      const header = await headerOf(bytes)
      if (!header.ok) continue
      items.push({ name, size: bytes.length, header: header.header, read: async () => new Uint8Array(bytes) })
    }
    return items
  }

  it('reports a damaged picture, leaves it as it is, and carries on with the rest', async () => {
    const files = {
      'gba/images/A-image.png': pngBytes(1200, 900, { pad: 2000 }),
      // Valid header, pixel data the codec cannot decode.
      'gba/images/Broken-image.png': pngBytes(1200, 900, { pad: 2000 }).fill(Buffer.from('BAD!'), 50, 54),
      'gba/images/C-image.png': pngBytes(1000, 800, { pad: 2000 })
    }
    const card = memoryCard(files)
    const report = await runShrink(await itemsFor(files), { maxWidth: 480, codec: fakeCodec(), io: card.io })
    expect(report.results.map((r) => r.status)).toEqual(['shrunk', 'damaged', 'shrunk'])
    expect(card.current.get('gba/images/Broken-image.png')).toEqual(new Uint8Array(files['gba/images/Broken-image.png']))
  })

  it('stops between pictures when cancelled, and keeps what was already done', async () => {
    const files = {
      'gba/images/A-image.png': pngBytes(1200, 900, { pad: 2000 }),
      'gba/images/B-image.png': pngBytes(1200, 900, { pad: 2000 })
    }
    const card = memoryCard(files)
    const controller = new AbortController()
    const report = await runShrink(await itemsFor(files), {
      maxWidth: 480,
      codec: fakeCodec(),
      io: card.io,
      signal: controller.signal,
      onProgress: (done) => {
        if (done === 1) controller.abort()
      }
    })
    expect(report.cancelled).toBe(true)
    expect(report.results.map((r) => r.status)).toEqual(['shrunk'])
    expect(card.current.get('gba/images/B-image.png')).toEqual(new Uint8Array(files['gba/images/B-image.png']))
  })

  it('restores the original when the saved picture does not read back at the expected size', async () => {
    const files = { 'gba/images/A-image.png': pngBytes(1200, 900, { pad: 2000 }) }
    const card = memoryCard(files)
    const badIo: RunIo = {
      replace: async (item, bytes) => {
        await card.io.replace(item, bytes)
        return pngBytes(10, 10) // what reads back is wrong
      },
      restore: card.io.restore
    }
    const report = await runShrink(await itemsFor(files), { maxWidth: 480, codec: fakeCodec(), io: badIo })
    expect(report.results[0]?.status).toBe('restored')
    expect(card.current.get('gba/images/A-image.png')).toEqual(new Uint8Array(files['gba/images/A-image.png']))
  })

  it('reports progress for each picture', async () => {
    const files = { 'gba/images/A-image.png': pngBytes(1200, 900, { pad: 2000 }), 'gba/images/B-image.png': pngBytes(200, 200) }
    const seen: number[][] = []
    await runShrink(await itemsFor(files), { maxWidth: 480, codec: fakeCodec(), io: memoryCard(files).io, onProgress: (d, t) => seen.push([d, t]) })
    expect(seen).toEqual([
      [1, 2],
      [2, 2]
    ])
  })
})

describe('estimates and samples', () => {
  it('estimates the total from measured samples and says it is an estimate by returning null when none', () => {
    expect(estimateAfter([{ before: 1000, after: 250 }], 4000)).toBe(1000)
    expect(estimateAfter([], 4000)).toBeNull()
  })

  it('samples evenly across the list', () => {
    expect(sampleEvenly([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 5)).toEqual([1, 3, 5, 7, 9])
    expect(sampleEvenly([1, 2], 8)).toEqual([1, 2])
  })
})

describe('the preview', () => {
  const cardDrive = (mountPath: string): Drive => ({
    id: 'card',
    name: 'SD card',
    size: 32_000_000_000,
    bus: 'sd',
    removable: true,
    system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'exfat', size: 31_000_000_000, mountPath }]
  })

  async function smallCard(): Promise<string> {
    const games = join(dir, 'EASYROMS')
    await mkdir(join(games, 'gba', 'images'), { recursive: true })
    await writeFile(join(games, 'gba', 'images', 'Big-image.png'), pngBytes(1200, 900, { pad: 3000 }))
    await writeFile(join(games, 'gba', 'images', 'Small-image.png'), pngBytes(200, 150))
    return games
  }

  const deps = (free: number | null) => ({ codec: fakeCodec(), freeSpace: async () => free })

  it('refuses a system drive and never looks at it', async () => {
    const games = await smallCard()
    const system: Drive = { ...cardDrive(games), system: true, removable: false, bus: 'nvme' }
    const result = await previewArt(system, 480, deps(10 ** 12))
    expect(result).toEqual({ ok: false, reason: 'This drive runs your computer.' })
  })

  it('refuses a drive that is not connected like a card', async () => {
    const games = await smallCard()
    const result = await previewArt({ ...cardDrive(games), bus: 'usb-hdd' }, 480, deps(10 ** 12))
    expect(result.ok).toBe(false)
  })

  it('counts the pictures, sizes, and the estimate, and says whether there is room', async () => {
    const games = await smallCard()
    const result = await previewArt(cardDrive(games), 480, deps(10 ** 9))
    if (!result.ok) throw new Error(result.reason)
    const p = result.preview
    expect(p.found).toBe(2)
    expect(p.shrinkCount).toBe(1)
    expect(p.unchangedCount).toBe(1)
    expect(p.shrinkBytes).toBeGreaterThan(0)
    expect(p.samples).toBe(1)
    expect(p.estimateAfterBytes).not.toBeNull()
    expect(p.enoughSpace).toBe(true)
  })

  it('says there is not enough room when the free space is smaller than the undo copies need', async () => {
    const games = await smallCard()
    const result = await previewArt(cardDrive(games), 480, deps(1000))
    if (!result.ok) throw new Error(result.reason)
    expect(result.preview.enoughSpace).toBe(false)
    expect(result.preview.neededBytes).toBeGreaterThan(1000)
  })

  it('gives no estimate and no space answer when nothing would shrink', async () => {
    const games = join(dir, 'EASYROMS')
    await mkdir(join(games, 'gba', 'images'), { recursive: true })
    await writeFile(join(games, 'gba', 'images', 'Small-image.png'), pngBytes(200, 150))
    const result = await previewArt(cardDrive(games), 320, deps(null))
    if (!result.ok) throw new Error(result.reason)
    expect(result.preview).toMatchObject({ shrinkCount: 0, estimateAfterBytes: null, enoughSpace: null })
  })
})
