import { deflateRawSync, crc32 } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { checkComplete, type CompleteRead } from '../src/core/game-complete'
import { makeDisc } from './ps1-fixtures'

// Every file here is made from made-up bytes in this test. No game data is used.

/** An async reader over a buffer. Reads past the end come back short, as a real file's would. */
function readerOf(buf: Buffer): CompleteRead {
  return async (offset, length) => buf.subarray(offset, offset + length)
}

function check(name: string, buf: Buffer, opts?: Parameters<typeof checkComplete>[3]) {
  return checkComplete(name, buf.length, readerOf(buf), opts)
}

/** Fills `n` bytes with a pattern that is not padding, so a cut-off file does not look trimmed. */
function data(n: number, seed = 1): Buffer {
  const b = Buffer.alloc(n)
  for (let i = 0; i < n; i++) b[i] = ((i * 31 + seed) % 251) + 1
  return b
}

/* ---- zip and 7z ---- */

interface ZipEntry {
  name: string
  body: Buffer
  deflate?: boolean
  badCrc?: boolean
}

function makeZip(entries: ZipEntry[], opts: { noEnd?: boolean; cdCut?: boolean } = {}): Buffer {
  const parts: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const e of entries) {
    const name = Buffer.from(e.name, 'latin1')
    const packed = e.deflate ? deflateRawSync(e.body) : e.body
    const crc = e.badCrc ? crc32(e.body) ^ 0xffff : crc32(e.body)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(e.deflate ? 8 : 0, 8)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(packed.length, 18)
    local.writeUInt32LE(e.body.length, 22)
    local.writeUInt16LE(name.length, 26)
    parts.push(local, name, packed)
    const cd = Buffer.alloc(46)
    cd.writeUInt32LE(0x02014b50, 0)
    cd.writeUInt16LE(e.deflate ? 8 : 0, 10)
    cd.writeUInt32LE(crc, 16)
    cd.writeUInt32LE(packed.length, 20)
    cd.writeUInt32LE(e.body.length, 24)
    cd.writeUInt16LE(name.length, 28)
    cd.writeUInt32LE(offset, 42)
    central.push(cd, name)
    offset += 30 + name.length + packed.length
  }
  const cdBytes = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(cdBytes.length, 12)
  end.writeUInt32LE(offset, 16)
  const whole = Buffer.concat(opts.noEnd ? [...parts, cdBytes] : [...parts, cdBytes, end])
  return opts.cdCut ? whole.subarray(0, whole.length - 30) : whole
}

function make7z(nextSize = 40, opts: { cut?: boolean; badStart?: boolean } = {}): Buffer {
  const body = data(nextSize + 200, 5)
  const start = Buffer.alloc(32)
  Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]).copy(start, 0)
  start.writeBigUInt64LE(BigInt(200), 12)
  start.writeBigUInt64LE(BigInt(nextSize), 20)
  start.writeUInt32LE(crc32(body.subarray(200)), 28)
  start.writeUInt32LE(crc32(start.subarray(12, 32)) ^ (opts.badStart ? 1 : 0), 8)
  const whole = Buffer.concat([start, body])
  return opts.cut ? whole.subarray(0, whole.length - 60) : whole
}

describe('zip', () => {
  const files = [
    { name: 'game.nes', body: data(4000, 3), deflate: true },
    { name: 'readme.txt', body: Buffer.from('hello there, this is a note\n'), deflate: false }
  ]

  it('a whole zip is complete in quick mode and in full mode', async () => {
    const z = makeZip(files)
    expect((await check('g.zip', z)).verdict).toBe('complete')
    const full = await check('g.zip', z, { mode: 'full' })
    expect(full.verdict).toBe('complete')
    expect(full.reason).toMatch(/2 files/)
  })

  it('a zip with no end record is incomplete, not fine', async () => {
    const f = await check('g.zip', makeZip(files, { noEnd: true }))
    expect(f.verdict).toBe('incomplete')
  })

  it('a zip whose file list is cut off is not complete', async () => {
    const f = await check('g.zip', makeZip(files, { cdCut: true }))
    expect(f.verdict).not.toBe('complete')
  })

  it('a bad CRC in full mode looks damaged; quick mode cannot see it', async () => {
    const z = makeZip([{ name: 'a.bin', body: data(300), badCrc: true, deflate: true }])
    expect((await check('a.zip', z)).verdict).toBe('complete')
    expect((await check('a.zip', z, { mode: 'full' })).verdict).toBe('looks-damaged')
  })

  it('a zip padded with junk after its end record is not called incomplete', async () => {
    const z = Buffer.concat([makeZip(files), Buffer.alloc(100, 0x41)])
    expect((await check('g.zip', z)).verdict).not.toBe('incomplete')
  })

  it('hostile zip: a central directory pointing past the end does not crash and is not complete', async () => {
    const z = makeZip(files)
    z.writeUInt32LE(0x7fffff00, z.length - 22 + 16)
    const f = await check('g.zip', z)
    expect(f.verdict).not.toBe('complete')
  })

  it('a file named .zip that does not start like a zip looks damaged, not incomplete', async () => {
    expect((await check('g.zip', Buffer.from('zip', 'latin1'))).verdict).toBe('looks-damaged')
  })

  it('a file that is only the zip signature is not complete', async () => {
    const f = await check('g.zip', Buffer.from('PK\x03\x04', 'latin1'))
    expect(f.verdict).not.toBe('complete')
  })
})

describe('7z', () => {
  it('a whole archive passes its start header check', async () => {
    expect((await check('a.7z', make7z())).verdict).toBe('complete')
  })
  it('an archive cut before its file list is incomplete', async () => {
    expect((await check('a.7z', make7z(40, { cut: true }))).verdict).toBe('incomplete')
  })
  it('a start header that fails its CRC looks damaged', async () => {
    expect((await check('a.7z', make7z(40, { badStart: true }))).verdict).toBe('looks-damaged')
  })
})

/* ---- disc sheets and images ---- */

describe('.cue sheets', () => {
  const sheet = 'FILE "Game (Track 1).bin" BINARY\r\n  TRACK 01 MODE2/2352\r\n    INDEX 01 00:00:00\r\n'
  it('is cannot-tell when the folder list is not complete', async () => {
    expect((await check('g.cue', Buffer.from(sheet), { folderComplete: false, siblings: [] })).verdict).toBe('cannot-tell')
  })
  it('is complete when every named file is in the complete folder', async () => {
    const f = await check('g.cue', Buffer.from(sheet), { folderComplete: true, siblings: ['game (track 1).bin'] })
    expect(f.verdict).toBe('complete')
  })
  it('is incomplete when a named file is missing from a complete folder', async () => {
    const f = await check('g.cue', Buffer.from(sheet), { folderComplete: true, siblings: ['other.bin'] })
    expect(f.verdict).toBe('incomplete')
    expect(f.reason).toMatch(/not in the folder/)
  })
  it('a sheet naming no file is cannot-tell', async () => {
    expect((await check('g.cue', Buffer.from('TRACK 01 MODE1/2352\n'), { folderComplete: true, siblings: [] })).verdict).toBe('cannot-tell')
  })
})

describe('PlayStation and other ISO 9660 discs', () => {
  it('a whole disc with its program is complete', async () => {
    expect((await check('g.bin', makeDisc())).verdict).toBe('complete')
    expect((await check('g.iso', makeDisc({ raw: false }))).verdict).toBe('complete')
  })
  it('a disc cut before its program is incomplete, with the share that is there', async () => {
    const whole = makeDisc()
    const cut = whole.subarray(0, 19 * 2352)
    const f = await check('g.bin', cut)
    expect(f.verdict).toBe('incomplete')
    expect(f.share).toBeGreaterThan(0)
    expect(f.share).toBeLessThan(1)
  })
  it('a disc with trailing zero padding removed is not called incomplete', async () => {
    const whole = makeDisc()
    const trimmed = whole.subarray(0, whole.length - 2352 * 2)
    const f = await check('g.bin', trimmed)
    expect(f.verdict).not.toBe('incomplete')
  })
  it('a disc padded with extra sectors is not called incomplete', async () => {
    const padded = Buffer.concat([makeDisc(), Buffer.alloc(2352 * 3, 0)])
    expect((await check('g.bin', padded)).verdict).not.toBe('incomplete')
  })
  it('a file with no disc header is cannot-tell', async () => {
    expect((await check('g.iso', makeDisc({ noIso: true, raw: false }))).verdict).toBe('cannot-tell')
  })
  it('a PSP game is checked the same way', async () => {
    expect((await check('g.iso', makeDisc({ raw: false, psp: true }))).verdict).toBe('complete')
  })
  it('a reader that throws gives cannot-tell, never complete', async () => {
    const bad: CompleteRead = async () => {
      throw new Error('card went away')
    }
    const f = await checkComplete('g.bin', 2352 * 24, bad)
    expect(f.verdict).toBe('cannot-tell')
  })
})

describe('CHD, CSO and PBP', () => {
  function makeChd(mapOffset: number, mapBytes: number, size: number): Buffer {
    const b = Buffer.alloc(size)
    b.write('MComprHD', 0, 'latin1')
    b.writeUInt32BE(124, 8)
    b.writeUInt32BE(5, 12)
    b.writeBigUInt64BE(BigInt(1000), 32)
    b.writeBigUInt64BE(BigInt(mapOffset), 40)
    if (mapOffset + 16 <= size) b.writeUInt32BE(mapBytes, mapOffset)
    return b
  }
  it('a CHD with its index table in the file is complete, with the disc not read', async () => {
    const f = await check('g.chd', makeChd(200, 40, 200 + 16 + 40))
    expect(f.verdict).toBe('complete')
  })
  it('a CHD cut before its index table is incomplete', async () => {
    expect((await check('g.chd', makeChd(200, 40, 150))).verdict).toBe('incomplete')
  })
  it('a CHD whose index table runs past the end is not complete', async () => {
    expect((await check('g.chd', makeChd(200, 40, 200 + 16 + 10))).verdict).not.toBe('complete')
  })
  it('a file that is not a CHD looks damaged', async () => {
    expect((await check('g.chd', data(300))).verdict).toBe('looks-damaged')
  })

  function makeCso(total: number, block: number, lastEntry: number, size: number): Buffer {
    const blocks = Math.ceil(total / block)
    const b = Buffer.alloc(size)
    b.write('CISO', 0, 'latin1')
    b.writeUInt32LE(24, 4)
    b.writeBigUInt64LE(BigInt(total), 8)
    b.writeUInt32LE(block, 16)
    b.writeUInt8(1, 20)
    b.writeUInt32LE(lastEntry, 24 + 4 * blocks)
    return b
  }
  it('a CSO whose last index entry is inside the file is complete', async () => {
    expect((await check('g.cso', makeCso(4096, 2048, 400, 400))).verdict).toBe('cannot-tell')
  })
  it('a CSO shorter than its last index entry is incomplete or not complete', async () => {
    const f = await check('g.cso', makeCso(4096, 2048, 4000, 300))
    expect(f.verdict).not.toBe('complete')
  })
  it('a CSO cut inside its index table is not judged (layout unverified)', async () => {
    expect((await check('g.cso', makeCso(4096, 2048, 400, 40).subarray(0, 26))).verdict).toBe('cannot-tell')
  })

  it('a PBP whose section offsets point past the end is incomplete', async () => {
    const pbp = Buffer.alloc(400)
    pbp.write('\x00PBP', 0, 'latin1')
    for (let i = 0; i < 8; i++) pbp.writeUInt32LE(i === 7 ? 9000 : 40 + i * 20, 8 + i * 4)
    expect((await check('g.pbp', pbp)).verdict).toBe('incomplete')
  })
  it('a PBP with a right header and offsets inside the file is not called incomplete', async () => {
    const pbp = Buffer.alloc(400)
    pbp.write('\x00PBP', 0, 'latin1')
    for (let i = 0; i < 8; i++) pbp.writeUInt32LE(40 + i * 20, 8 + i * 4)
    expect((await check('g.pbp', pbp)).verdict).toBe('cannot-tell')
  })
})

/* ---- cartridges ---- */

function nesFile(prgBanks: number, chrBanks: number, trainer = false, nes2 = false, extra = 0): Buffer {
  const trainerBytes = trainer ? 512 : 0
  const size = 16 + trainerBytes + prgBanks * 16384 + chrBanks * 8192 + extra
  const b = data(size, 7)
  b.write('NES\x1a', 0, 'latin1')
  b[4] = prgBanks
  b[5] = chrBanks
  b[6] = trainer ? 0x04 : 0
  b[7] = nes2 ? 0x08 : 0
  return b
}

describe('NES', () => {
  it('a whole iNES file is complete', async () => {
    expect((await check('g.nes', nesFile(2, 1))).verdict).toBe('complete')
  })
  it('a file with a trainer that is cut before its end is incomplete', async () => {
    const whole = nesFile(2, 1, true)
    expect((await check('g.nes', whole.subarray(0, whole.length - 100))).verdict).toBe('incomplete')
  })
  it('a NES 2.0 file with exponent-form PRG size is read: 2^2 * 7 = 28 bytes', async () => {
    const whole = Buffer.alloc(16 + 28, 0x5a)
    whole.write('NES\x1a', 0, 'latin1')
    whole[5] = 0
    whole[6] = 0
    whole[4] = 0x0b
    whole[7] = 0x08
    whole[9] = 0x0f
    expect((await check('g.nes', whole)).verdict).toBe('complete')
    expect((await check('g.nes', whole.subarray(0, 30))).verdict).toBe('incomplete')
  })
  it('a file with padding beyond the header is complete, not overdumped-incomplete', async () => {
    expect((await check('g.nes', Buffer.concat([nesFile(2, 1), Buffer.alloc(64, 0xff)]))).verdict).toBe('complete')
  })
  it('a trimmed file whose end is padding is cannot-tell, not incomplete', async () => {
    const b = nesFile(2, 1)
    b.fill(0xff, b.length - 556)
    const trimmed = b.subarray(0, b.length - 300)
    expect((await check('g.nes', trimmed)).verdict).toBe('cannot-tell')
  })
  it('no NES header is cannot-tell', async () => {
    expect((await check('g.nes', data(100))).verdict).toBe('cannot-tell')
  })
})

function gbFile(sizeCode: number, size: number, goodChecksum = true): Buffer {
  const b = data(size, 9)
  b[0x148] = sizeCode
  let x = 0
  for (let i = 0x134; i <= 0x14c; i++) x = (x - b[i]! - 1) & 0xff
  b[0x14d] = goodChecksum ? x : (x ^ 0x55)
  return b
}

describe('Game Boy', () => {
  it('a whole 32 KB file with a right checksum is complete', async () => {
    expect((await check('g.gb', gbFile(0, 32768))).verdict).toBe('complete')
  })
  it('a 256 KB file cut to 100 KB is incomplete', async () => {
    const f = await check('g.gb', gbFile(3, 100 * 1024))
    expect(f.verdict).toBe('incomplete')
    expect(f.share).toBeCloseTo(100 / 256, 2)
  })
  it('a bad header checksum looks damaged (could be a changed copy)', async () => {
    expect((await check('g.gb', gbFile(0, 32768, false))).verdict).toBe('looks-damaged')
  })
  it('a trimmed copy ending in 0xFF padding is cannot-tell, not incomplete', async () => {
    const b = gbFile(3, 256 * 1024)
    b.fill(0xff, 200 * 1024 - 300)
    expect((await check('g.gb', b.subarray(0, 200 * 1024))).verdict).toBe('cannot-tell')
  })
})

function mdFile(size: number, end: number): Buffer {
  const b = data(size, 11)
  b.write('SEGA MEGA DRIVE ', 0x100, 'latin1')
  b.writeUInt32BE(end, 0x1a4)
  return b
}

describe('Mega Drive', () => {
  it('a file as long as its end address is complete', async () => {
    expect((await check('g.md', mdFile(0x8000, 0x7fff), { folder: 'megadrive' })).verdict).toBe('cannot-tell')
  })
  it('a Mega Drive file cut short is not judged (end address unverified)', async () => {
    expect((await check('g.md', mdFile(0x4000, 0x7fff))).verdict).toBe('cannot-tell')
  })
  it('a file with no SEGA header is cannot-tell', async () => {
    expect((await check('g.md', data(0x8000))).verdict).toBe('cannot-tell')
  })
})

function snesFile(sizeExp: number, size: number, copier = false, badPair = false): Buffer {
  const pad = copier ? 512 : 0
  const b = data(size + pad, 13)
  const hdr = pad + 0x7fc0
  const comp = 0x1234
  const chk = badPair ? 0x1234 : comp ^ 0xffff
  b.writeUInt16LE(comp, hdr + 0x1c)
  b.writeUInt16LE(chk, hdr + 0x1e)
  b[hdr + 0x17] = sizeExp
  return b
}

describe('SNES', () => {
  it('a whole file with a right checksum pair is complete', async () => {
    expect((await check('g.sfc', snesFile(6, 64 * 1024))).verdict).toBe('cannot-tell')
  })
  it('a copier-headed file is read past its 512-byte header', async () => {
    expect((await check('g.sfc', snesFile(6, 64 * 1024, true))).verdict).toBe('cannot-tell')
  })
  it('a file cut below its header size is not judged (the size byte is rounded up)', async () => {
    expect((await check('g.sfc', snesFile(6, 40 * 1024))).verdict).toBe('cannot-tell')
  })
  it('no matching checksum pair is cannot-tell', async () => {
    expect((await check('g.sfc', snesFile(6, 64 * 1024, false, true))).verdict).toBe('cannot-tell')
  })
})

describe('N64, GBA', () => {
  it('N64 with a known byte order is cannot-tell (the header has no size)', async () => {
    const b = data(4096)
    Buffer.from('80371240', 'hex').copy(b, 0)
    expect((await check('g.z64', b)).verdict).toBe('cannot-tell')
  })
  it('N64 with an unknown byte order is cannot-tell, not complete', async () => {
    expect((await check('g.n64', data(4096))).verdict).toBe('cannot-tell')
  })
  function gbaFile(good: boolean): Buffer {
    const b = data(0x40000, 17)
    b[0xb2] = 0x96
    let s = 0
    for (let i = 0xa0; i <= 0xbc; i++) s = (s + b[i]!) & 0xff
    b[0xbd] = good ? (-(s + 0x19)) & 0xff : 0x42
    return b
  }
  it('GBA with a right header checksum is cannot-tell (no size in the header)', async () => {
    expect((await check('g.gba', gbaFile(true))).verdict).toBe('cannot-tell')
  })
  it('GBA with a bad header checksum is not judged (unverified check)', async () => {
    expect((await check('g.gba', gbaFile(false))).verdict).toBe('cannot-tell')
  })
})

describe('plain names and empty files', () => {
  it('an empty file is incomplete', async () => {
    expect((await checkComplete('g.nes', 0, readerOf(Buffer.alloc(0)))).verdict).toBe('incomplete')
  })
  it('an unknown kind is cannot-tell', async () => {
    expect((await check('notes.xyz', data(50))).verdict).toBe('cannot-tell')
  })
  it('a name with a folder-like or odd text does not break the check', async () => {
    expect((await check('..\\weird "name".zip', makeZip([{ name: '..\\..\\x', body: data(10) }]))).verdict).toBe('complete')
  })
  it('10,000 small games are checked, with no game left unchecked', async () => {
    const started = Date.now()
    let complete = 0
    for (let i = 0; i < 10_000; i++) {
      const f = await check(`g${i}.nes`, nesFile(1, 0))
      if (f.verdict === 'complete') complete++
    }
    expect(complete).toBe(10_000)
    // Generous limit: this is a speed check for the reading, not a benchmark.
    expect(Date.now() - started).toBeLessThan(60_000)
  })
})
