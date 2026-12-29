import { describe, expect, it } from 'vitest'
import { makeDisc, RAW } from './ps1-fixtures'
import { assessContainer, assessImage, matchNames, readContainer, readCue, readImage, readM3u, type Reader } from '../src/core/ps1-disc'

// Discs are made here from a few made-up sectors. Nothing is read from a real game.

function readerOf(buf: Buffer): Reader {
  return (offset, length) => buf.subarray(offset, offset + length)
}

describe('reading a disc image', () => {
  it('finds a raw disc whose program is on the disc: fine', () => {
    const disc = makeDisc()
    const image = readImage(readerOf(disc), disc.length)
    expect(image.sector).toBe(RAW)
    expect(image.isoHeader).toBe(true)
    expect(image.bootName).toBe('SLUS_000.01')
    expect(image.bootFound).toBe(true)
    expect(assessImage(image).verdict).toBe('fine')
  })

  it('finds a plain 2048-byte disc: fine, and says it read it as plain', () => {
    const disc = makeDisc({ raw: false })
    const image = readImage(readerOf(disc), disc.length)
    expect(image.sector).toBe(2048)
    expect(image.reasons.join(' ')).toMatch(/plain 2048-byte sectors/)
    expect(assessImage(image).verdict).toBe('fine')
  })

  it('says the console will most likely show its menu when SYSTEM.CNF is missing', () => {
    const disc = makeDisc({ boot: null })
    const finding = assessImage(readImage(readerOf(disc), disc.length))
    expect(finding.verdict).toBe('likely-menu')
    expect(finding.reasons.join(' ')).toMatch(/no SYSTEM.CNF/)
  })

  it('says the menu is likely when SYSTEM.CNF names a program that is not on the disc', () => {
    const disc = makeDisc({ boot: 'SLUS_123.45', bootOnDisc: false })
    const image = readImage(readerOf(disc), disc.length)
    expect(image.bootFound).toBe(false)
    expect(assessImage(image).verdict).toBe('likely-menu')
  })

  it('says the file is cut off, not fine, when it is shorter than its volume', () => {
    const disc = makeDisc({ cut: true })
    const image = readImage(readerOf(disc), disc.length)
    expect(image.cutOff).toBe(true)
    expect(assessImage(image).verdict).toBe('likely-menu')
    expect(assessImage(image).reasons.join(' ')).toMatch(/cut off/)
  })

  it('says it can\'t tell when there is no ISO header, never fine', () => {
    const disc = makeDisc({ noIso: true })
    const finding = assessImage(readImage(readerOf(disc), disc.length))
    expect(finding.verdict).toBe('cannot-tell')
  })

  it('reads a disc that is too short for its own header without a crash', () => {
    const tiny = Buffer.alloc(100, 1)
    expect(() => assessImage(readImage(readerOf(tiny), tiny.length))).not.toThrow()
  })
})

describe('reading a sheet and names', () => {
  it('reads each FILE and track of a sheet', () => {
    const cue = readCue('FILE "Game (Disc 1).bin" BINARY\r\n  TRACK 01 MODE2/2352\r\n    INDEX 01 00:00:00\r\n')
    expect(cue.files.map((f) => f.name)).toEqual(['Game (Disc 1).bin'])
    expect(cue.tracks).toEqual([{ number: 1, type: 'MODE2/2352' }])
    expect(cue.problems).toEqual([])
  })

  it('says when a sheet starts with a hidden byte order mark, or names a file with a folder in it', () => {
    const cue = readCue('\uFEFFFILE "x\\Game.bin" BINARY\nTRACK 01 MODE1/2352\n')
    expect(cue.problems.join(' ')).toMatch(/byte order mark/)
    expect(cue.problems.join(' ')).toMatch(/folder/)
  })

  it('says a sheet that names no file is wrong', () => {
    expect(readCue('TRACK 01 MODE1/2352\n').problems.join(' ')).toMatch(/names no file/)
  })

  it('matches names exactly, with other capitals, or as missing', () => {
    const result = matchNames(['Game.bin', 'Other.BIN', 'Gone.bin'], ['Game.bin', 'other.bin'])
    expect(result.map((r) => r.status)).toEqual(['exact', 'case', 'missing'])
    expect(result[1]!.actual).toBe('other.bin')
    expect(result[2]!.actual).toBeNull()
  })

  it('reads a playlist: names only, no blanks, no comments', () => {
    expect(readM3u('\uFEFF# discs\r\nDisc 1.cue\r\n\r\nDisc 2.cue\r\n')).toEqual(['Disc 1.cue', 'Disc 2.cue'])
  })
})

describe('containers', () => {
  it('reads a CHD header and says the disc inside is not checked', () => {
    const head = Buffer.from('MComprHD' + '\0'.repeat(56), 'latin1')
    const container = readContainer(head, 1000)
    expect(container.kind).toBe('chd')
    expect(assessContainer(container).verdict).toBe('cannot-tell')
    expect(container.reasons.join(' ')).toMatch(/not checked/)
  })

  it('says a PBP cut off when its table of contents points past the end', () => {
    const head = Buffer.alloc(40)
    Buffer.from([0x00, 0x50, 0x42, 0x50]).copy(head, 0)
    head.writeUInt32LE(0x1000, 8)
    head.writeUInt32LE(0x5000, 12)
    const container = readContainer(head, 0x2000)
    expect(container.cutOff).toBe(true)
    expect(assessContainer(container).verdict).toBe('likely-menu')
  })

  it('says a 7z file most likely will not start, and a zip is only identified', () => {
    const sevenZ = readContainer(Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c, 0, 0]), 100)
    expect(assessContainer(sevenZ).verdict).toBe('wont-start')
    const zip = readContainer(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0]), 100)
    expect(assessContainer(zip).verdict).toBe('cannot-tell')
  })

  it('says it does not know a file that matches no kind', () => {
    expect(readContainer(Buffer.from('hello world!!'), 13).kind).toBe('unknown')
  })
})
