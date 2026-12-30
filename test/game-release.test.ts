import { describe, expect, it } from 'vitest'
import { factLines, gameReleaseOf, nameFactsOf, releaseFactsOf } from '../src/core/game-release'
import { crc16, type ByteSource } from '../src/core/rom-header'

/*
 * Made-up headers, built here from the public layouts. Each one passes the header reader's own check; then one field
 * is broken to see the answer go to "not stated" rather than a guess. Names are examples in the No-Intro style.
 */

function source(bytes: Buffer): ByteSource {
  return {
    size: bytes.length,
    async read(offset, length) {
      return bytes.subarray(offset, offset + length)
    }
  }
}

const GB_LOGO = Buffer.from(
  'CEED6666CC0D000B03730083000C000D0008111F8889000EDCCC6EE6DDDDD999BBBB67636E0EECCCDDDC999FBBB9333E',
  'hex'
)

function gameBoy(destination: number, mask: number, size = 0x8000): Buffer {
  const b = Buffer.alloc(size)
  GB_LOGO.copy(b, 0x104)
  Buffer.from('TESTGAME', 'latin1').copy(b, 0x134)
  b[0x14a] = destination
  b[0x14c] = mask
  let sum = 0
  for (let i = 0x134; i <= 0x14c; i++) sum = (sum - b[i]! - 1) & 0xff
  b[0x14d] = sum
  return b
}

function gba(letter: string, software: number): Buffer {
  const b = Buffer.alloc(0x200)
  Buffer.from('TESTGAME', 'latin1').copy(b, 0xa0)
  Buffer.from(`ABC${letter}`, 'latin1').copy(b, 0xac)
  b[0xb2] = 0x96
  b[0xbc] = software
  let sum = 0
  for (let i = 0xa0; i <= 0xbc; i++) sum += b[i]!
  b[0xbd] = (-(sum + 0x19)) & 0xff
  return b
}

function snes(country: number, version: number, hirom = false, size = 0x10000): Buffer {
  const b = Buffer.alloc(size)
  const at = hirom ? 0xffc0 : 0x7fc0
  Buffer.from('TEST SNES GAME     ', 'latin1').copy(b, at)
  b[at + 0x15] = hirom ? 0x21 : 0x20
  b[at + 0x19] = country
  b[at + 0x1b] = version
  const checksum = 0x1234
  b.writeUInt16LE((0xffff - checksum) & 0xffff, at + 0x1c)
  b.writeUInt16LE(checksum, at + 0x1e)
  return b
}

function megaDrive(region: string, revision: number): Buffer {
  const b = Buffer.alloc(0x400)
  Buffer.from('SEGA MEGA DRIVE ', 'latin1').copy(b, 0x100)
  Buffer.from('(C)SEGA 2003.JUL ', 'latin1').copy(b, 0x110)
  Buffer.from(`GM 00001009-0${revision}`, 'latin1').copy(b, 0x180)
  Buffer.from(region, 'latin1').copy(b, 0x1f0)
  return b
}

function nds(version: number): Buffer {
  const b = Buffer.alloc(0x200)
  Buffer.from('TESTNDS', 'latin1').copy(b, 0)
  Buffer.from('ABCD', 'latin1').copy(b, 0x0c)
  Buffer.from('01', 'latin1').copy(b, 0x10)
  b[0x1e] = version
  b.writeUInt16LE(crc16(b.subarray(0, 0x15e)), 0x15e)
  return b
}

describe('name: languages', () => {
  it('reads two-letter codes in one group, in the order written', () => {
    expect(nameFactsOf('Game (USA) (En,Fr,De).zip').languages).toEqual(['English', 'French', 'German'])
  })

  it('reads a full language name', () => {
    expect(nameFactsOf('Game (Japan) (Japanese).zip').languages).toEqual(['Japanese'])
  })

  it('reads a translation tag as English and keeps it apart from the region', () => {
    const f = nameFactsOf('Game (Japan) [T+Eng].zip')
    expect(f.translation).toBe('English')
    expect(f.languages).toEqual(['English'])
    expect(f.regions).toEqual(['Japan'])
  })

  it('gives no language for a region alone', () => {
    const f = nameFactsOf('Game (USA).zip')
    expect(f.languages).toEqual([])
    expect(f.regions).toEqual(['USA'])
    expect(factLines(releaseFactsOf('Game (USA).zip', { region: null, revision: null, code: null })).language).toBe('not stated')
  })

  it('does not take a region word for a language', () => {
    expect(nameFactsOf('Game (Sweden) (Rev 1).zip').languages).toEqual([])
  })

  it('does not repeat a language', () => {
    expect(nameFactsOf('Game (En) (En,Fr) [T+Eng].zip').languages).toEqual(['English', 'French'])
  })
})

describe('name: version, revision, build, beta', () => {
  it('reads Rev, v, Build and Beta as written', () => {
    expect(nameFactsOf('Game (USA) (Rev 1).zip').revision).toBe('Rev 1')
    expect(nameFactsOf('Game (USA) (Rev A).zip').revision).toBe('Rev A')
    expect(nameFactsOf('Game (Europe) (v1.1).zip').version).toBe('v1.1')
    expect(nameFactsOf('Game (Japan) (Build 0412).zip').build).toBe('Build 0412')
    expect(nameFactsOf('Game (USA) (Beta 2).zip').beta).toBe('Beta 2')
    expect(nameFactsOf('Game (USA) (Beta).zip').beta).toBe('Beta')
  })

  it('reads nothing from a name that has none', () => {
    const f = nameFactsOf('Game (USA).zip')
    expect(f.revision).toBeNull()
    expect(f.version).toBeNull()
    expect(f.build).toBeNull()
    expect(f.beta).toBeNull()
  })

  it('does not read a hack tag as a revision', () => {
    expect(nameFactsOf('Game (USA) [h1].zip').revision).toBeNull()
  })
})

describe('game headers', () => {
  it('Game Boy: destination and mask version', async () => {
    expect(await gameReleaseOf('gb', source(gameBoy(0, 3)))).toEqual({ region: 'Japan', revision: 'Rev 3', code: null })
    expect((await gameReleaseOf('gbc', source(gameBoy(1, 0)))).region).toBe('Outside Japan')
  })

  it('Game Boy: a broken logo or checksum is "not read"', async () => {
    const logo = gameBoy(0, 3)
    logo[0x104] = 0x00
    expect(await gameReleaseOf('gb', source(logo))).toEqual({ region: null, revision: null, code: null })
    const sum = gameBoy(0, 3)
    sum[0x14d]! ^= 0xff
    expect((await gameReleaseOf('gb', source(sum))).revision).toBeNull()
  })

  it('Game Boy: a cut-off file is "not read"', async () => {
    expect((await gameReleaseOf('gb', source(gameBoy(0, 3).subarray(0, 0x120)))).region).toBeNull()
  })

  it('GBA: region letter in the game code and software version', async () => {
    expect(await gameReleaseOf('gba', source(gba('J', 2)))).toEqual({ region: 'Japan', revision: 'Rev 2', code: null })
    expect((await gameReleaseOf('gba', source(gba('E', 0)))).region).toBe('Europe')
    expect((await gameReleaseOf('gba', source(gba('Z', 0)))).region).toBeNull()
  })

  it('GBA: a broken check byte gives nothing', async () => {
    const bad = gba('J', 2)
    bad[0xbd]! ^= 0x01
    expect(await gameReleaseOf('gba', source(bad))).toEqual({ region: null, revision: null, code: null })
  })

  it('SNES: country and version from the one header that passes', async () => {
    expect(await gameReleaseOf('snes', source(snes(1, 0)))).toEqual({ region: 'USA and Canada', revision: 'Rev 0', code: null })
    expect((await gameReleaseOf('snes', source(snes(2, 3, true)))).revision).toBe('Rev 3')
  })

  it('SNES: a header with the wrong map bit is not taken', async () => {
    const wrong = snes(0, 1)
    wrong[0x7fc0 + 0x15] = 0x21
    expect(await gameReleaseOf('snes', source(wrong))).toEqual({ region: null, revision: null, code: null })
  })

  it('SNES: a low header with a good checksum but the wrong map bit is not taken for the high one', async () => {
    // Both places have a good checksum pair; only the high one has the map bit it should. The high one is the answer.
    const both = snes(2, 3, true, 0x10000)
    const low = snes(0, 7)
    low[0x7fc0 + 0x15] = 0x21
    low.copy(both, 0x7fc0, 0x7fc0, 0x7fe0)
    expect(await gameReleaseOf('snes', source(both))).toEqual({ region: 'Europe', revision: 'Rev 3', code: null })
  })

  it('Mega Drive: region letter and revision from the serial', async () => {
    expect(await gameReleaseOf('megadrive', source(megaDrive('U', 2)))).toEqual({
      region: 'USA',
      revision: 'Rev 2',
      code: '00001009'
    })
    expect((await gameReleaseOf('genesis', source(megaDrive('E', 1)))).region).toBe('Europe')
  })

  it('Mega Drive: an unknown region letter is not guessed', async () => {
    expect((await gameReleaseOf('megadrive', source(megaDrive('X', 0)))).region).toBeNull()
  })

  it('DS: version byte, with the header checksum', async () => {
    expect(await gameReleaseOf('nds', source(nds(4)))).toEqual({ region: null, revision: 'Rev 4', code: null })
    const bad = nds(4)
    bad[0x1e] = 9
    expect(await gameReleaseOf('nds', source(bad))).toEqual({ region: null, revision: null, code: null })
  })

  it('an unknown console gives nothing', async () => {
    expect(await gameReleaseOf('psx', source(Buffer.alloc(0x400)))).toEqual({ region: null, revision: null, code: null })
  })
})

describe('name and game together', () => {
  it('keeps both when they disagree, and shows both', () => {
    const facts = releaseFactsOf('Game (Japan) (Rev 1).gb', { region: 'Outside Japan', revision: 'Rev 3', code: null })
    expect(factLines(facts)).toEqual({
      language: 'not stated',
      region: 'Japan (from the name) · Outside Japan (from the game itself)',
      version: 'Rev 1 (from the name) · Rev 3 (from the game itself)'
    })
  })

  it('says "not stated" where nothing is known', () => {
    const facts = releaseFactsOf('Game.zip', { region: null, revision: null, code: null })
    expect(factLines(facts)).toEqual({ language: 'not stated', region: 'not stated', version: 'not stated' })
  })

  it('shows the words of the details, from the name when only the name says', () => {
    const facts = releaseFactsOf('Game (USA) (En,Fr) (v1.1).zip', { region: null, revision: null, code: null })
    expect(factLines(facts)).toEqual({
      language: 'English, French (from the name)',
      region: 'USA (from the name)',
      version: 'v1.1 (from the name)'
    })
  })

  it('uses the game revision only when the name has none', () => {
    const facts = releaseFactsOf('Game (USA).zip', { region: null, revision: 'Rev 2', code: null })
    expect(factLines(facts).version).toBe('Rev 2 (from the game itself)')
  })
})

describe('many names', () => {
  it('reads 10,000 names quickly', () => {
    const started = Date.now()
    let found = 0
    for (let i = 0; i < 10000; i++) {
      const f = nameFactsOf(`Game ${i} (USA) (En,Fr) (Rev ${i % 9}) [T+Eng].zip`)
      if (f.languages.length && f.revision) found++
    }
    expect(found).toBe(10000)
    expect(Date.now() - started).toBeLessThan(2000)
  })
})

describe('the details lines', () => {
  it('says "from the name and from the game itself" when both agree', () => {
    const facts = releaseFactsOf('Game (USA) (Rev 1).gba', { region: 'USA', revision: 'Rev 1', code: null })
    expect(factLines(facts)).toEqual({
      language: 'not stated',
      region: 'USA (from the name and from the game itself)',
      version: 'Rev 1 (from the name and from the game itself)'
    })
  })
})
