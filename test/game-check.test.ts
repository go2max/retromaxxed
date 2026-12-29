import { crc32 } from 'node:zlib'
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { checkGames, checkGamesWithStats, emulatorChoices, inspectGame, rewriteSheet, sheetRefs } from '../src/core/game-check'
import { scanGameList, setGameTags } from '../src/core/gamelist-edit'
import type { Drive } from '../src/core/types'

let root: string
let games: string
let drive: Drive

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-check-'))
  games = join(root, 'EASYROMS')
  await mkdir(games, { recursive: true })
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

/** Random-looking bytes that carry no known signature. */
function noise(length: number, seed = 1): Buffer {
  const out = Buffer.alloc(length)
  let x = seed * 2654435761 + 12345
  for (let i = 0; i < length; i++) {
    x = (x * 1103515245 + 12345) & 0x7fffffff
    out[i] = 1 + (x % 254)
  }
  return out
}

async function put(folder: string, name: string, data: Buffer | string): Promise<void> {
  await mkdir(join(games, folder, name, '..'), { recursive: true })
  await writeFile(join(games, folder, name), data)
}

/** A stored (uncompressed) zip with the given entries. Written by hand so tests can damage it on purpose. */
function makeZip(entries: { name: string; data: Buffer }[], options: { encrypt?: boolean; cut?: boolean } = {}): Buffer {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const e of entries) {
    const name = Buffer.from(e.name)
    const crc = crc32(e.data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(options.encrypt ? 1 : 0, 6)
    local.writeUInt16LE(0, 8)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(e.data.length, 18)
    local.writeUInt32LE(e.data.length, 22)
    local.writeUInt16LE(name.length, 26)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(options.encrypt ? 1 : 0, 8)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(e.data.length, 20)
    central.writeUInt32LE(e.data.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt32LE(offset, 42)
    locals.push(local, name, e.data)
    centrals.push(central, name)
    offset += 30 + name.length + e.data.length
  }
  const cd = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(cd.length, 12)
  end.writeUInt32LE(offset, 16)
  const zip = Buffer.concat([...locals, cd, end])
  return options.cut ? zip.subarray(0, zip.length - 30) : zip
}

async function problemsOf(gameId: string) {
  const report = await checkGames(drive)
  return report.problems.find((p) => p.gameId === gameId)
}

describe('healthy and simple problems', () => {
  it('reports nothing for a healthy card of 300 varied games across 20 consoles, and changes nothing', async () => {
    const folders = ['nes', 'snes', 'gb', 'gba', 'gbc', 'genesis', 'mastersystem', 'n64', 'nds', 'psx', 'arcade', 'mame', 'c64', 'amiga', 'zxspectrum', 'atari2600', 'atari7800', 'atarilynx', 'pcengine', 'wonderswan']
    const exts: Record<string, string> = {
      nes: '.nes', snes: '.sfc', gb: '.gb', gba: '.gba', gbc: '.gbc', genesis: '.md', mastersystem: '.sms', n64: '.z64',
      nds: '.nds', psx: '.chd', arcade: '.zip', mame: '.zip', c64: '.d64', amiga: '.adf', zxspectrum: '.tzx',
      atari2600: '.a26', atari7800: '.a78', atarilynx: '.lnx', pcengine: '.pce', wonderswan: '.ws'
    }
    let n = 0
    for (const folder of folders) {
      for (let i = 0; i < 15; i++) {
        const name = `Game ${i}${exts[folder]}`
        if (folder === 'arcade' || folder === 'mame') {
          await put(folder, name, makeZip([{ name: 'game.rom', data: noise(4000, n) }]))
        } else if (folder === 'gba') {
          const data = noise(20000, n)
          data.set(Buffer.from([0x24, 0xff, 0xae, 0x51, 0x69, 0x9a, 0xa2, 0x21, 0x3d, 0x84, 0x82, 0x0a, 0x84, 0xe4, 0x09, 0xad]), 4)
          await put(folder, name, data)
        } else {
          await put(folder, name, noise(20000, n))
        }
        n++
      }
    }
    await put('bios', 'kick13.rom', noise(262144, 7))
    await put('bios', 'scph5501.bin', noise(524288, 9))
    // A valid cue and bin pair, and a valid sheet with its tracks.
    await put('psx', 'Track Game.bin', noise(9000, 99))
    await put('psx', 'Track Game.cue', 'FILE "Track Game.bin" BINARY\r\n  TRACK 01 MODE2/2352\r\n    INDEX 01 00:00:00\r\n')
    expect(n).toBe(300)

    const before = await snapshot(games)
    const report = await checkGames(drive)
    expect(report.checked).toBe(301)
    expect(report.problems).toEqual([])
    expect(await snapshot(games)).toEqual(before)
  })

  it('finds empty files: zero bytes, and files that are all zeros at both ends', async () => {
    await put('nes', 'Empty.nes', '')
    await put('nes', 'Blank.nes', Buffer.alloc(20000))
    await put('nes', 'Ok.nes', noise(20000))
    expect((await problemsOf('nes/Empty.nes'))?.kinds).toEqual(['empty'])
    expect((await problemsOf('nes/Blank.nes'))?.kinds).toEqual(['empty'])
    expect(await problemsOf('nes/Ok.nes')).toBeUndefined()
  })

  it('finds a web page, a picture and a Windows program saved as games', async () => {
    await put('snes', 'Page.sfc', '<!DOCTYPE html><html><body>Save as</body></html>' + 'x'.repeat(5000))
    await put('gba', 'Picture.gba', Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), noise(5000)]))
    const pe = Buffer.alloc(8000, 7)
    pe.write('MZ', 0, 'latin1')
    pe.writeUInt32LE(0x80, 0x3c)
    pe.write('PE\u0000\u0000', 0x80, 'latin1')
    await put('gb', 'Program.gb', pe)
    expect((await problemsOf('snes/Page.sfc'))?.kinds).toEqual(['wrong-type'])
    expect((await problemsOf('gba/Picture.gba'))?.details[0]).toContain('PNG picture')
    expect((await problemsOf('gb/Program.gb'))?.details[0]).toContain('Windows program')
  })

  it('finds a RAR archive named .zip', async () => {
    await put('nes', 'Named.zip', Buffer.concat([Buffer.from('Rar!\x1a\x07\x00', 'latin1'), noise(3000)]))
    expect((await problemsOf('nes/Named.zip'))?.kinds).toEqual(['wrong-type'])
  })
})

describe('archives', () => {
  it('finds a zip with no end record, and one whose file list is cut short', async () => {
    const good = makeZip([{ name: 'Game.nes', data: noise(5000) }])
    await put('nes', 'Cut.zip', good.subarray(0, good.length - 40))
    await put('nes', 'Cut2.zip', makeZip([{ name: 'Game.nes', data: noise(5000) }], { cut: true }))
    expect((await problemsOf('nes/Cut.zip'))?.kinds).toEqual(['damaged-archive'])
    expect((await problemsOf('nes/Cut2.zip'))?.kinds).toEqual(['damaged-archive'])
  })

  it('finds an encrypted entry, an archive with no usable file, and accepts a good one', async () => {
    await put('nes', 'Locked.zip', makeZip([{ name: 'Game.nes', data: noise(5000) }], { encrypt: true }))
    await put('nes', 'Docs.zip', makeZip([{ name: 'readme.txt', data: Buffer.from('hello') }]))
    await put('nes', 'Good.zip', makeZip([{ name: 'Game.nes', data: noise(5000) }]))
    expect((await problemsOf('nes/Locked.zip'))?.details[0]).toContain('password-protected')
    expect((await problemsOf('nes/Docs.zip'))?.details[0]).toContain('no game file')
    expect(await problemsOf('nes/Good.zip')).toBeUndefined()
  })

  it('checks CRCs only when deep is asked for', async () => {
    const zip = makeZip([{ name: 'Game.nes', data: noise(5000) }])
    zip[40 + 2] = zip[40 + 2]! ^ 0xff // damage the stored data (method 0): the header still reads fine
    await put('nes', 'Bad.zip', zip)
    expect(await problemsOf('nes/Bad.zip')).toBeUndefined()
    const deep = await checkGames(drive, { deep: true })
    expect(deep.problems.find((p) => p.gameId === 'nes/Bad.zip')?.kinds).toEqual(['damaged-archive'])
  })

  it('checks the 7z start header checksum', async () => {
    const header = Buffer.alloc(32)
    Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c, 0, 4]).copy(header)
    header.writeUInt32LE(0, 12)
    header.writeUInt32LE(16, 20)
    header.writeUInt32LE(0, 28)
    header.writeUInt32LE(crc32(header.subarray(12, 32)), 8)
    await put('nes', 'Ok.7z', Buffer.concat([header, noise(16)]))
    await put('nes', 'Broken.7z', Buffer.concat([header.map((b, i) => (i === 9 ? b ^ 1 : b)), noise(16)]))
    expect(await problemsOf('nes/Ok.7z')).toBeUndefined()
    expect((await problemsOf('nes/Broken.7z'))?.kinds).toEqual(['damaged-archive'])
  })
})

describe('headers and folders', () => {
  it('finds a Game Boy Advance game in the Game Boy folder and offers the move', async () => {
    const data = noise(20000)
    data.set(Buffer.from([0x24, 0xff, 0xae, 0x51, 0x69, 0x9a, 0xa2, 0x21, 0x3d, 0x84, 0x82, 0x0a, 0x84, 0xe4, 0x09, 0xad]), 4)
    await put('gb', 'Wrong.gb', data)
    await mkdir(join(games, 'gba'))
    const problem = await problemsOf('gb/Wrong.gb')
    expect(problem?.kinds).toEqual(['wrong-folder'])
    expect(problem?.details[0]).toContain('Game Boy Advance')
    expect(problem?.fixes.map((f) => f.kind)).toEqual(['move-to-folder', 'set-aside'])
  })

  it('finds a Mega Drive header in another folder, and does not offer a move to a folder that is not on the card', async () => {
    const data = noise(20000)
    data.write('SEGA MEGA DRIVE', 0x100, 'latin1')
    await put('atari2600', 'Sonic.bin', data)
    const problem = await problemsOf('atari2600/Sonic.bin')
    expect(problem?.kinds).toEqual(['wrong-folder'])
    expect(problem?.fixes.some((f) => f.kind === 'move-to-folder')).toBe(false)
  })

  it('accepts a Mega Drive game in the megadrive folder, which takes the same files', async () => {
    const data = noise(20000)
    data.write('SEGA GENESIS', 0x100, 'latin1')
    await put('megadrive', 'Sonic.md', data)
    await put('genesis', 'Sonic2.md', data)
    expect(await problemsOf('megadrive/Sonic.md')).toBeUndefined()
    expect(await problemsOf('genesis/Sonic2.md')).toBeUndefined()
  })
})

describe('sheets', () => {
  it('finds a cue whose track is missing, and offers no fix when nothing matches', async () => {
    await put('dreamcast', 'Lost.cue', 'FILE "Lost (Disc 1).bin" BINARY\r\n  TRACK 01 MODE2/2352\r\n')
    const problem = await problemsOf('dreamcast/Lost.cue')
    expect(problem?.kinds).toEqual(['missing-tracks'])
    expect(problem?.details[0]).toContain('Lost (Disc 1).bin')
    expect(problem?.fixes.map((f) => f.kind)).toEqual(['set-aside'])
  })

  it('offers a fix when the listed file sits in another folder, and rewrites only the sheet text', async () => {
    await put('dreamcast', 'Moved/Game.bin', noise(9000, 4))
    await put('dreamcast', 'Game.cue', 'FILE "Game.bin" BINARY\n  TRACK 01 MODE2/2352\n')
    const problem = await problemsOf('dreamcast/Game.cue')
    expect(problem?.kinds).toEqual(['missing-tracks'])
    expect(problem?.fixes.map((f) => f.kind)).toEqual(['fix-track-names', 'set-aside'])
    const fixed = sheetRefs('.cue', 'FILE "Game.bin" BINARY\n')
    expect(fixed[0]?.text).toBe('Game.bin')
    expect(rewriteSheet('.cue', 'FILE "Game.bin" BINARY\n', new Map([['Game.bin', 'Moved/Game.bin']]))).toBe(
      'FILE "Moved/Game.bin" BINARY\n'
    )
  })

  it('reads .gdi and .m3u names and keeps the rest of the text', () => {
    const gdi = '2\n1 0 4 2352 track01.bin 0\n2 450 0 2352 "track 02.raw" 0\n'
    expect(sheetRefs('.gdi', gdi).map((r) => r.text)).toEqual(['track01.bin', 'track 02.raw'])
    const m3u = 'disc1.chd\r\n  # comment\r\ndisc2.chd  \r\n'
    expect(sheetRefs('.m3u', m3u).map((r) => r.text)).toEqual(['disc1.chd', 'disc2.chd'])
    expect(rewriteSheet('.m3u', m3u, new Map([['disc2.chd', 'x/disc2.chd']]))).toBe('disc1.chd\r\n  # comment\r\nx/disc2.chd  \r\n')
  })
})

describe('bios', () => {
  it('reports a missing BIOS once per console on each game, and nothing once it is there', async () => {
    await put('segacd', 'Sonic CD.iso', noise(9000, 2))
    await put('segacd', 'Other CD.iso', noise(9000, 3))
    const missing = await checkGames(drive)
    expect(missing.problems.map((p) => p.kinds)).toEqual([['missing-bios'], ['missing-bios']])
    expect(missing.problems[0]?.details[0]).toContain('bios_CD_U.bin')

    await put('bios', 'bios_CD_E.bin', noise(131072, 5))
    expect((await checkGames(drive)).problems).toEqual([])
  })
})

describe('the handheld record', () => {
  async function writeRecords(lines: unknown[]): Promise<void> {
    await mkdir(join(games, 'rk3326-studio'), { recursive: true })
    await writeFile(join(games, 'rk3326-studio', 'games.jsonl'), lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n')
  }

  it('counts two quick exits as a likely fault, offers the next emulator, and one as "may have been closed"', async () => {
    await put('nes', 'Stuck.nes', noise(20000))
    await put('nes', 'Once.nes', noise(20000, 8))
    await writeRecords([
      { v: 1, t: 1700000000, game: 'nes/Stuck.nes', s: 2, oom: false, log: 'Failed to load content' },
      { v: 1, t: 1700000100, game: 'nes/Stuck.nes', s: 1, oom: false, log: '' },
      { v: 1, t: 1700000200, game: 'nes/Once.nes', s: 1, oom: false, log: '' }
    ])
    const report = await checkGames(drive)
    expect(report.recording).toBe(true)
    const stuck = report.problems.find((p) => p.gameId === 'nes/Stuck.nes')
    expect(stuck?.kinds).toEqual(['did-not-start'])
    expect(stuck?.quickExits).toBe(2)
    expect(stuck?.details.join(' ')).toContain('looks like a fault')
    expect(stuck?.details.join(' ')).toContain('could not load the game file')
    const choices = emulatorChoices('nes')
    expect(stuck?.fixes[0]).toMatchObject({ kind: 'switch-emulator', emulator: choices[1]!.emulator, core: choices[1]!.core })
    expect(report.problems.find((p) => p.gameId === 'nes/Once.nes')).toBeUndefined()
  })

  it('clears a game when a later line says it ran long enough', async () => {
    await put('nes', 'Fine.nes', noise(20000))
    await writeRecords([
      { v: 1, t: 1, game: 'nes/Fine.nes', s: 1, oom: false, log: '' },
      { v: 1, t: 2, game: 'nes/Fine.nes', s: 1, oom: false, log: '' },
      { v: 1, t: 3, game: 'nes/Fine.nes', ok: true },
      'not json',
      { v: 2, t: 4, game: 'nes/Fine.nes', s: 1 }
    ])
    expect(await problemsOf('nes/Fine.nes')).toBeUndefined()
  })

  it('reports the out-of-memory flag from the record', async () => {
    await put('nes', 'Big.nes', noise(20000))
    await writeRecords([
      { v: 1, t: 1, game: 'nes/Big.nes', s: 1, oom: true, log: 'out of memory' },
      { v: 1, t: 2, game: 'nes/Big.nes', s: 1, oom: true, log: '' }
    ])
    expect((await problemsOf('nes/Big.nes'))?.details.join(' ')).toContain('ran out of memory')
  })
})

describe('gamelist.xml reading', () => {
  it('finds entries and their tags, skipping comments and CDATA', () => {
    const text = [
      '<?xml version="1.0"?>',
      '<!-- <game><path>./fake.nes</path></game> -->',
      '<gameList>',
      '  <game><path>./Real.nes</path><emulator>retroarch</emulator><core><![CDATA[fceumm]]></core></game>',
      '  <folder><game>',
      '    <path>./Sub/Deep.nes</path>',
      '    <playcount>3</playcount>',
      '  </game></folder>',
      '</gameList>'
    ].join('\n')
    const entries = scanGameList(text)
    expect(entries.map((e) => e.path)).toEqual(['Real.nes', 'Sub/Deep.nes'])
    expect(entries[0]!.emulator?.value).toBe('retroarch')
    expect(entries[0]!.core?.value).toBe('fceumm')
    expect(entries[1]!.playcount?.value).toBe('3')
  })
})

/** Name, size and modified time of every file under a folder. Used to show nothing was changed. */
async function snapshot(dir: string): Promise<string[]> {
  const out: string[] = []
  const walk = async (rel: string) => {
    for (const name of await readdir(join(dir, rel))) {
      const path = join(dir, rel, name)
      const info = await stat(path)
      const key = rel ? `${rel}/${name}` : name
      out.push(`${key}:${info.size}:${info.mtimeMs}`)
      if (info.isDirectory()) await walk(key)
    }
  }
  await walk('')
  return out.sort()
}

describe('scale and reading', () => {
  it('checks 10,000 games in seconds, not minutes, and reports how much it read', async () => {
    const consoles = ['nes', 'snes', 'gb', 'gba', 'genesis', 'n64', 'nds', 'c64', 'amiga', 'pcengine', 'atari2600', 'atarilynx', 'wonderswan', 'mastersystem', 'gamegear', 'sfc', 'fds', 'virtualboy', 'ngp', 'pokemonmini']
    const ext: Record<string, string> = { nes: '.nes', snes: '.sfc', gb: '.gb', gba: '.gba', genesis: '.md', n64: '.z64', nds: '.nds', c64: '.d64', amiga: '.adf', pcengine: '.pce', atari2600: '.a26', atarilynx: '.lnx', wonderswan: '.ws', mastersystem: '.sms', gamegear: '.gg', sfc: '.sfc', fds: '.fds', virtualboy: '.vb', ngp: '.ngp', pokemonmini: '.min' }
    await put('bios', 'kick13.rom', noise(262144, 7))
    await put('bios', 'scph5501.bin', noise(524288, 9))
    let made = 0
    for (const folder of consoles) {
      await mkdir(join(games, folder), { recursive: true })
      for (let i = 0; i < 500; i++) {
        await writeFile(join(games, folder, `Game ${i}${ext[folder]}`), noise(3000, made))
        made++
      }
    }
    expect(made).toBe(10000)
    const start = performance.now()
    const { report, bytesRead } = await checkGamesWithStats(drive)
    const elapsed = performance.now() - start
    console.log(`checked ${report.checked} games in ${Math.round(elapsed)} ms, read ${bytesRead} bytes`)
    expect(report.checked).toBe(10000)
    expect(report.problems).toEqual([])
    // GitHub's Windows machines took from 0.9 to 5.1 s for the same code. This limit is for code that slows with the square of the games.
    expect(elapsed).toBeLessThan(15_000)
  }, 120_000)

  it('inspects one game on its own', async () => {
    await put('nes', 'Solo.nes', noise(20000))
    const found = await inspectGame(drive, 'nes/Solo.nes')
    expect(found?.problem).toBeNull()
    expect(found?.proposals).toEqual([])
  })

  it('sets a tag in a single entry', async () => {
    expect(setGameTags('<gameList><game><path>./A.nes</path></game></gameList>', 'A.nes', [{ tag: 'core', value: 'x' }])).toContain('<core>x</core>')
  })
})

describe('BIOS files that are only needed sometimes', () => {
  const kindsOf = async (id: string) => (await checkGames(drive)).problems.find((p) => p.gameId === id)?.kinds ?? []

  it('does not ask for one when the usual emulator has a built-in replacement', async () => {
    await put('psx', 'Disc Game.chd', noise(9000, 3))
    await put('amiga', 'Disk Game.adf', noise(9000, 4))
    expect(await kindsOf('psx/Disc Game.chd')).not.toContain('missing-bios')
    expect(await kindsOf('amiga/Disk Game.adf')).not.toContain('missing-bios')
  })

  it('asks for the Sega CD one for disc games only', async () => {
    await put('segacd', 'Disc Game.chd', noise(9000, 5))
    await put('segacd', 'Cartridge.gg', noise(9000, 6))
    expect(await kindsOf('segacd/Disc Game.chd')).toContain('missing-bios')
    expect(await kindsOf('segacd/Cartridge.gg')).not.toContain('missing-bios')
  })
})
