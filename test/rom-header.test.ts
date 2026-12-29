import { describe, expect, it } from 'vitest'
import {
  cleanText,
  crc16,
  n64ToBigEndian,
  readDs,
  readGameBoy,
  readGba,
  readInnerHeader,
  readMegaDrive,
  readN64,
  readSmsGg,
  readSnes,
  type ByteSource,
  type InnerResult
} from '../src/core/rom-header'

/*
 * Headers built here in the test, one layout per console, from the public layouts. Each header is made to pass its
 * own check, then a single field is broken to see the reader say "couldn't read", never a guess.
 */

const GB_LOGO = Buffer.from(
  'CEED6666CC0D000B03730083000C000D0008111F8889000EDCCC6EE6DDDDD999BBBB67636E0EECCCDDDC999FBBB9333E',
  'hex'
)

function source(bytes: Buffer): ByteSource {
  return {
    size: bytes.length,
    async read(offset, length) {
      return bytes.subarray(offset, offset + length)
    }
  }
}

function put(buf: Buffer, at: number, text: string | number[]) {
  const data = typeof text === 'string' ? Buffer.from(text, 'latin1') : Buffer.from(text)
  data.copy(buf, at)
}

function gbHeader(opts: { title?: string; cgb?: boolean; code?: string; region?: number } = {}): Buffer {
  const b = Buffer.alloc(0x150)
  GB_LOGO.copy(b, 0x104)
  put(b, 0x134, opts.title ?? 'TESTGAME')
  if (opts.cgb) {
    b[0x143] = 0x80
    put(b, 0x13f, opts.code ?? 'BXYZ')
  }
  b[0x14a] = opts.region ?? 1
  b[0x14b] = 0x01
  let x = 0
  for (let i = 0x134; i <= 0x14c; i++) x = (x - b[i]! - 1) & 0xff
  b[0x14d] = x
  return b
}

function gbaHeader(opts: { title?: string; code?: string; maker?: string; fixed?: number; check?: number } = {}): Buffer {
  const b = Buffer.alloc(0xc0)
  put(b, 0xa0, opts.title ?? 'GBA TEST')
  put(b, 0xac, opts.code ?? 'AXPE')
  put(b, 0xb0, opts.maker ?? '01')
  b[0xb2] = opts.fixed ?? 0x96
  let sum = 0
  for (let i = 0xa0; i <= 0xbc; i++) sum += b[i]!
  b[0xbd] = opts.check ?? ((-(sum + 0x19)) & 0xff)
  return b
}

function snesHeader(mapByte: number, title = 'SUPER TEST'): Buffer {
  const h = Buffer.alloc(0x20, 0x20)
  put(h, 0, title)
  h[0x15] = mapByte
  const checksum = 0x1234
  const complement = 0xffff - checksum
  h.writeUInt16LE(complement, 0x1c)
  h.writeUInt16LE(checksum, 0x1e)
  return h
}

describe('Game Boy and Game Boy Color', () => {
  it('reads the title, the region and the maker code, with the logo and checksum as proof', async () => {
    const r = await readGameBoy(source(gbHeader()))
    expect(r).toEqual({ state: 'read', header: { title: 'TESTGAME', code: null, maker: 'old 01', region: 'Overseas' } })
  })

  it('reads the Game Boy Color code from the CGB layout', async () => {
    const r = (await readGameBoy(source(gbHeader({ title: 'COLOR', cgb: true, code: 'BXYZ' })))) as Extract<InnerResult, { state: 'read' }>
    expect(r.header.title).toBe('COLOR')
    expect(r.header.code).toBe('BXYZ')
  })

  it('a wrong logo is "bad", not a guess', async () => {
    const b = gbHeader()
    b[0x104] = 0x00
    expect((await readGameBoy(source(b)))).toEqual({ state: 'bad' })
  })

  it('a wrong header checksum is "bad"', async () => {
    const b = gbHeader()
    b[0x14d] = (b[0x14d]! + 1) & 0xff
    expect(await readGameBoy(source(b))).toEqual({ state: 'bad' })
  })

  it('a cut-off file is "bad"', async () => {
    expect(await readGameBoy(source(gbHeader().subarray(0, 0x120)))).toEqual({ state: 'bad' })
  })
})

describe('Game Boy Advance', () => {
  it('reads the title, the game code (region is its fourth letter) and the maker', async () => {
    const r = await readGba(source(gbaHeader()))
    expect(r).toEqual({ state: 'read', header: { title: 'GBA TEST', code: 'AXPE', maker: '01', region: 'USA and Europe' } })
  })

  it('a wrong fixed byte or complement is "bad"', async () => {
    expect(await readGba(source(gbaHeader({ fixed: 0x00 })))).toEqual({ state: 'bad' })
    expect(await readGba(source(gbaHeader({ check: 0x00 })))).toEqual({ state: 'bad' })
  })
})

describe('SNES', () => {
  it('reads a LoROM title with its checksum pair as proof', async () => {
    const file = Buffer.alloc(0x8000, 0x20)
    snesHeader(0x20).copy(file, 0x7fc0)
    expect(await readSnes(source(file))).toEqual({ state: 'read', header: { title: 'SUPER TEST', code: null, maker: null, region: null } })
  })

  it('reads a HiROM title, and a copier header shifts the place by 512 bytes', async () => {
    const file = Buffer.alloc(0x10000 + 512, 0x20)
    snesHeader(0x21, 'HI ROM').copy(file, 512 + 0xffc0)
    expect(await readSnes(source(file))).toMatchObject({ state: 'read', header: { title: 'HI ROM' } })
  })

  it('a file with a copier header and a LoROM title is read at the shifted place', async () => {
    const file = Buffer.alloc(0x8000 + 512, 0x20)
    snesHeader(0x20, 'COPIER').copy(file, 512 + 0x7fc0)
    expect(await readSnes(source(file))).toMatchObject({ state: 'read', header: { title: 'COPIER' } })
  })

  it('a broken checksum pair is "bad"', async () => {
    const file = Buffer.alloc(0x8000, 0x20)
    const h = snesHeader(0x20)
    h[0x1e] = h[0x1e]! ^ 0xff
    h.copy(file, 0x7fc0)
    expect(await readSnes(source(file))).toEqual({ state: 'bad' })
  })

  it('a map byte that disagrees with the place is "bad"', async () => {
    const file = Buffer.alloc(0x8000, 0x20)
    snesHeader(0x21).copy(file, 0x7fc0)
    expect(await readSnes(source(file))).toEqual({ state: 'bad' })
  })

  it('a header that passes in both places is not a clear answer: "bad"', async () => {
    const file = Buffer.alloc(0x10000, 0x20)
    snesHeader(0x20).copy(file, 0x7fc0)
    snesHeader(0x21).copy(file, 0xffc0)
    expect(await readSnes(source(file))).toEqual({ state: 'bad' })
  })
})

describe('Mega Drive', () => {
  it('reads the overseas title, the serial and the region letters', async () => {
    const b = Buffer.alloc(0x200)
    put(b, 0x100, 'SEGA MEGA DRIVE')
    put(b, 0x150, 'TEST MD')
    put(b, 0x180, 'GM 00000000-00')
    put(b, 0x1f0, 'JUE')
    expect(await readMegaDrive(source(b))).toEqual({
      state: 'read',
      header: { title: 'TEST MD', code: 'GM 00000000-00', maker: null, region: 'JUE' }
    })
  })

  it('a missing SEGA word is "bad"', async () => {
    const b = Buffer.alloc(0x200)
    put(b, 0x100, 'NOPE')
    expect(await readMegaDrive(source(b))).toEqual({ state: 'bad' })
  })
})

describe('Nintendo DS', () => {
  it('reads the title, code and maker with the header CRC as proof', async () => {
    const b = Buffer.alloc(0x160)
    put(b, 0, 'NDSTEST')
    put(b, 0x0c, 'ABCD')
    put(b, 0x10, '01')
    b.writeUInt16LE(crc16(b.subarray(0, 0x15e)), 0x15e)
    expect(await readDs(source(b))).toEqual({ state: 'read', header: { title: 'NDSTEST', code: 'ABCD', maker: '01', region: null } })
  })

  it('a wrong CRC is "bad"', async () => {
    const b = Buffer.alloc(0x160)
    put(b, 0, 'NDSTEST')
    b.writeUInt16LE(0x1234, 0x15e)
    expect(await readDs(source(b))).toEqual({ state: 'bad' })
  })

  it('the CRC matches the published check value for "123456789"', () => {
    expect(crc16(Buffer.from('123456789'))).toBe(0x4b37)
  })
})

describe('N64 byte orders', () => {
  function n64File(order: 'z64' | 'v64' | 'n64'): Buffer {
    const be = Buffer.alloc(0x40)
    be.writeUInt32BE(0x80371240, 0)
    put(be, 0x20, 'N64 TEST')
    put(be, 0x3b, 'NABE')
    if (order === 'z64') return be
    const out = Buffer.from(be)
    if (order === 'v64') {
      for (let i = 0; i + 1 < out.length; i += 2) {
        const a = out[i]!
        out[i] = out[i + 1]!
        out[i + 1] = a
      }
    } else {
      for (let i = 0; i + 3 < out.length; i += 4) out.subarray(i, i + 4).reverse()
    }
    return out
  }

  it.each(['z64', 'v64', 'n64'] as const)('reads a %s file the same way', async (order) => {
    expect(await readN64(source(n64File(order)))).toEqual({
      state: 'read',
      header: { title: 'N64 TEST', code: 'NABE', maker: null, region: 'USA and Europe' }
    })
  })

  it('an unknown first word is "bad"', () => {
    expect(n64ToBigEndian(Buffer.alloc(8, 0x11))).toBeNull()
  })
})

describe('Master System and Game Gear', () => {
  function smsFile(region: number, bcd = [0x34, 0x12]): Buffer {
    const b = Buffer.alloc(0x8000)
    put(b, 0x7ff0, 'TMR SEGA')
    b[0x7ffa] = bcd[0]!
    b[0x7ffb] = bcd[1]!
    b[0x7fff] = region << 4
    return b
  }

  it('reads the product code and the region from the header', async () => {
    expect(await readSmsGg(source(smsFile(4)), false)).toEqual({ state: 'read', header: { title: null, code: '1234', maker: null, region: 'Export' } })
    expect(await readSmsGg(source(smsFile(7)), true)).toEqual({ state: 'read', header: { title: null, code: '1234', maker: null, region: 'International' } })
  })

  it('a product code that is not BCD is "bad"', async () => {
    expect(await readSmsGg(source(smsFile(4, [0xab, 0x12])), false)).toEqual({ state: 'bad' })
  })
})

describe('dispatch and text', () => {
  it('NES has no title inside, and unknown folders are skipped', async () => {
    expect(await readInnerHeader('nes', source(Buffer.from('NES\x1a')))).toEqual({ state: 'no-title' })
    expect(await readInnerHeader('pico', source(Buffer.alloc(4)))).toEqual({ state: 'skipped', why: 'folder' })
  })

  it('a folder in a different case still reads its header', async () => {
    expect(await readInnerHeader('GBA', source(gbaHeader()))).toMatchObject({ state: 'read' })
  })

  it('hostile bytes are cleaned: control characters and high bytes become spaces, the length is capped', () => {
    const bytes = Buffer.from([0x41, 0x00, 0x42, 0x1b, 0x80, 0xff, 0x43, ...Array(100).fill(0x44)])
    expect(cleanText(bytes)).toBe('A')
    expect(cleanText(Buffer.from('  A\t\x01B   C  ', 'latin1'))).toBe('A B C')
    expect(cleanText(Buffer.alloc(200, 0x45)).length).toBe(64)
  })

  it('a title that is only symbols is "couldn\'t read", not an empty title', async () => {
    const b = gbaHeader({ title: '???' })
    expect(await readGba(source(b))).toMatchObject({ state: 'read', header: { title: null } })
  })
})
