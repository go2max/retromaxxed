import { crc32 } from 'node:zlib'
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { checkArcadeSets, judgeSet, MOSTLY_WRONG, readZipFiles, type SetReport, type ZipFile } from '../src/core/arcade-sets'
import { ListError, parseSetList, type SetList } from '../src/core/set-list'

// Every zip in these tests is built here, by hand, from made-up bytes. No game data is used.

interface FileSpec {
  name: string
  data: Buffer
}

/** A zip with stored (uncompressed) entries, written byte by byte. */
function makeZip(files: FileSpec[]): Buffer {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const f of files) {
    const name = Buffer.from(f.name, 'utf8')
    const crc = crc32(f.data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(f.data.length, 18)
    local.writeUInt32LE(f.data.length, 22)
    local.writeUInt16LE(name.length, 26)
    locals.push(local, name, f.data)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(f.data.length, 20)
    central.writeUInt32LE(f.data.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt32LE(offset, 42)
    centrals.push(central, name)
    offset += 30 + name.length + f.data.length
  }
  const centralBytes = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(centralBytes.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, centralBytes, end])
}

const hexCrc = (data: Buffer) => (crc32(data) >>> 0).toString(16).padStart(8, '0')

interface SetSpec {
  name: string
  cloneOf?: string
  romOf?: string
  bios?: boolean
  roms: { name: string; data?: Buffer; merge?: string; nodump?: boolean; crc?: string; bios?: string; optional?: boolean }[]
}

/** A Logiqx XML list for the given sets. CRCs come from the bytes the test writes. */
function logiqx(sets: SetSpec[], version = '1.0'): string {
  const games = sets
    .map((s) => {
      const attrs = [`name="${s.name}"`, s.cloneOf ? `cloneof="${s.cloneOf}"` : '', s.romOf ? `romof="${s.romOf}"` : '', s.bios ? 'isbios="yes"' : '']
        .filter(Boolean)
        .join(' ')
      const roms = s.roms
        .map((r) => {
          const size = r.data ? ` size="${r.data.length}"` : ''
          const crc = r.nodump ? '' : ` crc="${r.crc ?? (r.data ? hexCrc(r.data) : '00000000')}"`
          const merge = r.merge ? ` merge="${r.merge}"` : ''
          const status = r.nodump ? ' status="nodump"' : ''
          const bios = r.bios ? ` bios="${r.bios}"` : ''
          const optional = r.optional ? ' optional="yes"' : ''
          return `<rom name="${r.name}"${size}${crc}${merge}${status}${bios}${optional}/>`
        })
        .join('')
      return `<game ${attrs}><description>${s.name}</description>${roms}</game>`
    })
    .join('\n')
  return `<?xml version="1.0"?>\n<datafile>\n<header><name>Test list</name><version>${version}</version></header>\n${games}\n</datafile>\n`
}

const bytes = (text: string) => Buffer.from(text, 'utf8')

let root: string
let games: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-sets-'))
  games = join(root, 'EASYROMS')
  await mkdir(join(games, 'arcade'), { recursive: true })
  await mkdir(join(games, 'neogeo'), { recursive: true })
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

const signal = () => new AbortController().signal

async function scan(list: SetList | null): Promise<SetReport> {
  return checkArcadeSets(games, list, { signal: signal() })
}

function rowFor(report: SetReport, file: string) {
  const row = report.rows.find((r) => r.file === file)
  if (!row) throw new Error(`no row for ${file}`)
  return row
}

// ---- Reading a list ----

describe('set lists', () => {
  it('reads a Logiqx list with clones, shared files and no-dump entries', () => {
    const text = logiqx(
      [
        { name: 'pac', roms: [{ name: 'p.bin', data: bytes('AAAA') }] },
        { name: 'pac2', cloneOf: 'pac', roms: [{ name: 'p.bin', data: bytes('AAAA'), merge: 'p.bin' }, { name: 'nd.bin', nodump: true }] }
      ],
      '1.2'
    )
    const list = parseSetList(text)
    expect(list.format).toBe('logiqx')
    expect(list.name).toBe('Test list')
    expect(list.version).toBe('1.2')
    expect(list.entryCount).toBe(2)
    const clone = list.entries.get('pac2')!
    expect(clone.cloneOf).toBe('pac')
    expect(clone.roms[0]!.merge).toBe('p.bin')
    expect(clone.roms[1]!.nodump).toBe(true)
    expect(list.entries.get('pac')!.roms[0]!.crc).toBe(hexCrc(bytes('AAAA')))
  })

  it('reads a MAME list with BIOS sets and the build as its version', () => {
    const text = `<?xml version="1.0"?>\n<mame build="0.999 (test)">\n<machine name="neogeo" isbios="yes"><rom name="sp.bin" size="2" crc="0000000a" status="baddump"/></machine>\n<machine name="game" romof="neogeo"><rom name="g.bin" size="3" crc="0000000b"/></machine>\n</mame>`
    const list = parseSetList(text)
    expect(list.format).toBe('mame')
    expect(list.version).toBe('0.999 (test)')
    expect(list.entries.get('neogeo')!.isBios).toBe(true)
    expect(list.entries.get('game')!.romOf).toBe('neogeo')
  })

  it('reads clrmamepro text', () => {
    const text = [
      'clrmamepro (',
      '\tname "FBNeo Test"',
      '\tversion "v9.9"',
      ')',
      'game (',
      '\tname "pac"',
      '\trom ( name "p.bin" size 4 crc AAAAAAAA )',
      ')',
      'game (',
      '\tname "pac2"',
      '\tcloneof "pac"',
      '\trom ( name "u.bin" size 2 crc CCCCCCCC )',
      '\trom ( name "p.bin" size 4 crc aaaaaaaa merge "p.bin" )',
      ')'
    ].join('\n')
    const list = parseSetList(text)
    expect(list.format).toBe('clrmamepro')
    expect(list.name).toBe('FBNeo Test')
    expect(list.version).toBe('v9.9')
    expect(list.entries.get('pac')!.roms[0]!.crc).toBe('aaaaaaaa')
    expect(list.entries.get('pac2')!.roms[1]!.merge).toBe('p.bin')
  })

  it('refuses XML that declares entities, so nothing can expand', () => {
    const bomb = `<?xml version="1.0"?>\n<!DOCTYPE datafile [\n<!ENTITY a "aaaaaaaaaa">\n]>\n<datafile><game name="x"><rom name="&a;"/></game></datafile>`
    expect(() => parseSetList(bomb)).toThrow(ListError)
  })

  it('skips a MAME DOCTYPE block of ELEMENT and ATTLIST lines', () => {
    const text = [
      '<?xml version="1.0"?>',
      '<!DOCTYPE mame [',
      '<!ELEMENT mame (machine+)>',
      '<!ATTLIST mame build CDATA #IMPLIED>',
      '<!ELEMENT machine (description, rom*)>',
      '<!ATTLIST machine name CDATA #REQUIRED isbios (yes|no) "no">',
      ']>',
      '<mame build="0.262 (test)">',
      '<machine name="game"><description>Game</description><rom name="g.bin" size="3" crc="0000000b"/></machine>',
      '</mame>'
    ].join('\n')
    const list = parseSetList(text)
    expect(list.format).toBe('mame')
    expect(list.version).toBe('0.262 (test)')
    expect(list.entries.get('game')!.roms[0]!.name).toBe('g.bin')
  })

  it('finishes a 5 MB hostile list within two seconds', () => {
    const hostile = '<datafile><game name="g">' + '<rom name="'.repeat(400_000) + '<!---->'.repeat(200_000) + '<header'.repeat(100_000)
    expect(hostile.length).toBeGreaterThan(5_000_000)
    const started = performance.now()
    try {
      parseSetList(hostile)
    } catch (error) {
      expect(error).toBeInstanceOf(ListError)
    }
    expect(performance.now() - started).toBeLessThan(2000)
    const unclosed = '<datafile>' + '<!--'.repeat(300_000)
    expect(() => parseSetList(unclosed)).toThrow(ListError)
  })

  it('decodes only the standard entities in names', () => {
    const list = parseSetList(`<datafile><game name="a&amp;b&#x41;"><rom name="r&lt;1&gt;.bin"/></game></datafile>`)
    expect(list.entries.get('a&ba')!.roms[0]!.name).toBe('r<1>.bin')
  })

  it('says a text is not a game list', () => {
    expect(() => parseSetList('hello there, this is not a list')).toThrow(ListError)
    expect(() => parseSetList('<html><body>nothing</body></html>')).toThrow(ListError)
  })

  it('keeps the first of repeated sets and counts the rest', () => {
    const list = parseSetList(logiqx([{ name: 'a', roms: [] }, { name: 'a', roms: [{ name: 'x.bin', data: bytes('1') }] }]))
    expect(list.entryCount).toBe(1)
    expect(list.duplicates).toBe(1)
  })

  it('reads 40,000 entries', () => {
    const sets: SetSpec[] = []
    for (let i = 0; i < 40_000; i++) sets.push({ name: `set${i}`, roms: [{ name: `r${i}.bin`, data: bytes(String(i)) }] })
    const list = parseSetList(logiqx(sets))
    expect(list.entryCount).toBe(40_000)
    expect(list.entries.get('set39999')!.roms[0]!.name).toBe('r39999.bin')
  })
})

// ---- Reading a zip's file list ----

describe('zip file lists', () => {
  it('reads names, sizes and CRCs without unpacking', async () => {
    const path = join(games, 'arcade', 'pac.zip')
    await writeFile(path, makeZip([{ name: 'p.bin', data: bytes('AAAA') }, { name: 'sub/', data: Buffer.alloc(0) }]))
    const read = await readZipFiles(path)
    expect(read.ok).toBe(true)
    if (!read.ok) return
    expect(read.files.map((f) => f.name)).toEqual(['p.bin', 'sub/'])
    expect(read.files[0]!.size).toBe(4)
    expect(read.files[0]!.crc).toBe(crc32(bytes('AAAA')))
    expect(read.files[1]!.dir).toBe(true)
  })

  it('reports damaged zips in plain words', async () => {
    const good = makeZip([{ name: 'p.bin', data: bytes('AAAA') }])
    const cut = join(games, 'arcade', 'cut.zip')
    await writeFile(cut, good.subarray(0, good.length - 30))
    const empty = join(games, 'arcade', 'empty.zip')
    await writeFile(empty, Buffer.alloc(0))
    const junk = join(games, 'arcade', 'junk.zip')
    await writeFile(junk, bytes('this is not a zip file at all, just some words in a file'))
    for (const path of [cut, empty, junk]) {
      const read = await readZipFiles(path)
      expect(read.ok).toBe(false)
    }
    expect(await readZipFiles(empty)).toEqual({ ok: false, reason: 'The zip is empty (0 bytes).' })
  })
})

// ---- Judging sets on a card ----

describe('checking the arcade folders', () => {
  const pTxt = bytes('AAAA')
  const qTxt = bytes('BBB')
  const uTxt = bytes('UU')

  async function putZip(folder: string, name: string, files: FileSpec[]) {
    await writeFile(join(games, folder, name), makeZip(files))
  }

  it('reports each situation with the file names the person needs', async () => {
    await putZip('arcade', 'pac.zip', [{ name: 'p.bin', data: pTxt }, { name: 'q.bin', data: qTxt }])
    await putZip('arcade', 'pac2.zip', [{ name: 'u.bin', data: uTxt }])
    await putZip('arcade', 'pac3.zip', [{ name: 'u3.bin', data: bytes('3') }])
    await putZip('arcade', 'ngame.zip', [{ name: 'ng.bin', data: bytes('NG') }])
    await putZip('arcade', 'wrong.zip', [{ name: 'w.bin', data: bytes('WRONG') }])
    await putZip('arcade', 'short.zip', [{ name: 'm1.bin', data: bytes('one') }])
    await putZip('arcade', 'mixed.zip', [{ name: 'x.bin', data: bytes('x') }, { name: 'z.bin', data: bytes('z') }])
    await putZip('arcade', 'unknown.zip', [{ name: 'k.bin', data: bytes('k') }])
    await putZip('arcade', 'nd.zip', [{ name: 'only.bin', data: bytes('o') }])
    await writeFile(join(games, 'arcade', 'broken.zip'), bytes('not a zip'))
    await writeFile(join(games, 'arcade', 'empty.zip'), Buffer.alloc(0))

    const list = parseSetList(
      logiqx([
        { name: 'pac', roms: [{ name: 'p.bin', data: pTxt }, { name: 'q.bin', data: qTxt }] },
        { name: 'pac2', cloneOf: 'pac', roms: [{ name: 'u.bin', data: uTxt }, { name: 'p.bin', data: pTxt, merge: 'p.bin' }] },
        { name: 'pac3', cloneOf: 'gone', roms: [{ name: 'u3.bin', data: bytes('3') }, { name: 's.bin', data: bytes('S'), merge: 's.bin' }] },
        { name: 'neogeo', bios: true, roms: [{ name: 'sp.bin', data: bytes('SP') }] },
        { name: 'ngame', romOf: 'neogeo', roms: [{ name: 'ng.bin', data: bytes('NG') }] },
        { name: 'wrong', roms: [{ name: 'w.bin', data: bytes('RIGHT') }] },
        { name: 'short', roms: [{ name: 'm1.bin', data: bytes('one') }, { name: 'm2.bin', data: bytes('two') }] },
        { name: 'mixed', roms: [{ name: 'x.bin', data: bytes('x') }, { name: 'y.bin', data: bytes('y') }] },
        { name: 'nd', roms: [{ name: 'only.bin', data: bytes('o') }, { name: 'gone.bin', nodump: true }] },
        { name: 'broken', roms: [{ name: 'b.bin', data: bytes('b') }] },
        { name: 'empty', roms: [{ name: 'e.bin', data: bytes('e') }] }
      ])
    )
    const report = await scan(list)

    expect(report.list).toEqual({ name: 'Test list', version: '1.0', format: 'logiqx', entries: 11 })
    expect(rowFor(report, 'pac.zip').status).toBe('complete')
    expect(rowFor(report, 'pac2.zip').status).toBe('complete')

    const pac3 = rowFor(report, 'pac3.zip')
    expect(pac3.status).toBe('needs-file')
    expect(pac3.lines.join(' ')).toContain('gone.zip')

    const ngame = rowFor(report, 'ngame.zip')
    expect(ngame.status).toBe('needs-file')
    expect(ngame.lines.join(' ')).toContain('neogeo.zip')

    expect(rowFor(report, 'wrong.zip').status).toBe('wrong-version')
    expect(rowFor(report, 'wrong.zip').lines.join(' ')).toContain('may be a different version')

    expect(rowFor(report, 'short.zip').status).toBe('needs-file')
    expect(rowFor(report, 'short.zip').lines.join(' ')).toContain('m2.bin')

    expect(rowFor(report, 'mixed.zip').status).toBe('wrong-version')
    expect(rowFor(report, 'mixed.zip').lines.join(' ')).toContain('z.bin')

    expect(rowFor(report, 'unknown.zip').status).toBe('not-on-list')
    expect(rowFor(report, 'nd.zip').status).toBe('complete')
    expect(rowFor(report, 'broken.zip').status).toBe('unreadable')
    expect(rowFor(report, 'empty.zip').status).toBe('unreadable')
    expect(report.counts.unreadable).toBe(2)
    expect(report.total).toBe(11)
  })

  it('finds the BIOS file in the neo geo folder and then the set is complete', async () => {
    await writeFile(join(games, 'neogeo', 'neogeo.zip'), makeZip([{ name: 'sp.bin', data: bytes('SP') }]))
    await putZip('arcade', 'ngame.zip', [{ name: 'ng.bin', data: bytes('NG') }])
    const list = parseSetList(
      logiqx([
        { name: 'neogeo', bios: true, roms: [{ name: 'sp.bin', data: bytes('SP') }] },
        { name: 'ngame', romOf: 'neogeo', roms: [{ name: 'ng.bin', data: bytes('NG') }] }
      ])
    )
    const report = await scan(list)
    expect(rowFor(report, 'ngame.zip').status).toBe('complete')
    expect(rowFor(report, 'neogeo.zip').status).toBe('complete')
  })

  it('reads the core from gamelist.xml per game, else the folder default', async () => {
    await putZip('arcade', 'pac.zip', [{ name: 'p.bin', data: pTxt }])
    await putZip('arcade', 'other.zip', [{ name: 'p.bin', data: pTxt }])
    await writeFile(
      join(games, 'arcade', 'gamelist.xml'),
      '<gameList><game><path>./pac.zip</path><name>Pac</name><core>mame2003_plus</core></game></gameList>'
    )
    const report = await scan(null)
    expect(rowFor(report, 'pac.zip').core).toBe('mame2003_plus')
    expect(rowFor(report, 'other.zip').core).toBe('fbneo')
  })

  it('without a list, reports only damaged zips and says the rest is not judged', async () => {
    await putZip('arcade', 'pac.zip', [{ name: 'p.bin', data: pTxt }])
    await writeFile(join(games, 'arcade', 'broken.zip'), bytes('junk'))
    const report = await scan(null)
    expect(report.list).toBeNull()
    expect(rowFor(report, 'pac.zip').status).toBe('unjudged')
    expect(rowFor(report, 'broken.zip').status).toBe('unreadable')
  })

  it('changes nothing on the card', async () => {
    await putZip('arcade', 'pac.zip', [{ name: 'p.bin', data: pTxt }])
    await writeFile(join(games, 'arcade', 'broken.zip'), bytes('junk'))
    const before = await snapshot(join(games, 'arcade'))
    const list = parseSetList(logiqx([{ name: 'pac', roms: [{ name: 'p.bin', data: pTxt }] }]))
    await scan(list)
    await scan(null)
    expect(await snapshot(join(games, 'arcade'))).toEqual(before)
  })

  it('stops when the person presses Stop', async () => {
    await putZip('arcade', 'pac.zip', [{ name: 'p.bin', data: pTxt }])
    const controller = new AbortController()
    controller.abort()
    await expect(checkArcadeSets(games, null, { signal: controller.signal })).rejects.toThrow()
  })
})

describe('shared files, parents and BIOS sets', () => {
  async function putZip(folder: string, name: string, files: FileSpec[]) {
    await writeFile(join(games, folder, name), makeZip(files))
  }

  async function gameStatus(list: SetList, file: string): Promise<SetReport['rows'][number]> {
    const report = await scan(list)
    const row = report.rows.find((r) => r.file === file)
    if (!row) throw new Error(`no row for ${file}`)
    return row
  }

  const SP = bytes('SP')
  const neoList = () =>
    parseSetList(
      logiqx([
        { name: 'neogeo', bios: true, roms: [{ name: 'sp.bin', data: SP }, { name: 'sp-alt.bin', data: bytes('ALT'), bios: 's1' }] },
        { name: 'ngame', romOf: 'neogeo', roms: [{ name: 'ng.bin', data: bytes('NG') }, { name: 'sp.bin', data: SP }] }
      ])
    )

  it('a Neo Geo style game with its BIOS in neogeo.zip is complete', async () => {
    await putZip('arcade', 'ngame.zip', [{ name: 'ng.bin', data: bytes('NG') }])
    await putZip('neogeo', 'neogeo.zip', [{ name: 'sp.bin', data: SP }])
    const row = await gameStatus(neoList(), 'ngame.zip')
    expect(row.status).toBe('complete')
  })

  it('the same game without neogeo.zip needs it, by file name', async () => {
    await putZip('arcade', 'ngame.zip', [{ name: 'ng.bin', data: bytes('NG') }])
    const row = await gameStatus(neoList(), 'ngame.zip')
    expect(row.status).toBe('needs-file')
    expect(row.lines.join(' ')).toContain('the BIOS file neogeo.zip')
  })

  it('an incomplete neogeo.zip is fine when the game does not list the missing files', async () => {
    const list = parseSetList(
      logiqx([
        { name: 'neogeo', bios: true, roms: [{ name: 'sp.bin', data: SP }, { name: 'sp2.bin', data: bytes('S2') }] },
        { name: 'ngame', romOf: 'neogeo', roms: [{ name: 'ng.bin', data: bytes('NG') }, { name: 'sp.bin', data: SP }] }
      ])
    )
    await putZip('arcade', 'ngame.zip', [{ name: 'ng.bin', data: bytes('NG') }])
    await putZip('neogeo', 'neogeo.zip', [{ name: 'sp.bin', data: SP }])
    expect((await gameStatus(list, 'ngame.zip')).status).toBe('complete')
  })

  it('a split clone takes its shared files from the parent zip', async () => {
    await putZip('arcade', 'pac.zip', [{ name: 'p.bin', data: bytes('AAAA') }])
    await putZip('arcade', 'pac2.zip', [{ name: 'u.bin', data: bytes('UU') }])
    const list = parseSetList(
      logiqx([
        { name: 'pac', roms: [{ name: 'p.bin', data: bytes('AAAA') }] },
        { name: 'pac2', cloneOf: 'pac', roms: [{ name: 'u.bin', data: bytes('UU') }, { name: 'p.bin', data: bytes('AAAA') }] }
      ])
    )
    expect((await gameStatus(list, 'pac2.zip')).status).toBe('complete')
  })

  it('a merged parent holding the clone files under their merge name is complete', async () => {
    await putZip('arcade', 'pacm.zip', [{ name: 'p.bin', data: bytes('AAAA') }, { name: 'c.bin', data: bytes('CC') }])
    await putZip('arcade', 'pacm2.zip', [{ name: 'u.bin', data: bytes('UU') }])
    const list = parseSetList(
      logiqx([
        { name: 'pacm', roms: [{ name: 'p.bin', data: bytes('AAAA') }, { name: 'c.bin', data: bytes('CC') }] },
        { name: 'pacm2', cloneOf: 'pacm', roms: [{ name: 'u.bin', data: bytes('UU') }, { name: 'c-alt.bin', data: bytes('CC'), merge: 'c.bin' }] }
      ])
    )
    expect((await gameStatus(list, 'pacm2.zip')).status).toBe('complete')
  })

  it('a clone of a clone finds its BIOS files down the chain', async () => {
    const list = parseSetList(
      logiqx([
        { name: 'bios', bios: true, roms: [{ name: 'bx.bin', data: bytes('BX') }] },
        { name: 'par', romOf: 'bios', roms: [{ name: 'p.bin', data: bytes('P') }] },
        { name: 'kid', cloneOf: 'par', romOf: 'bios', roms: [{ name: 'k.bin', data: bytes('K') }] },
        { name: 'grand', cloneOf: 'kid', romOf: 'bios', roms: [{ name: 'g.bin', data: bytes('G') }, { name: 'bx.bin', data: bytes('BX') }] }
      ])
    )
    await putZip('arcade', 'grand.zip', [{ name: 'g.bin', data: bytes('G') }])
    await putZip('arcade', 'kid.zip', [{ name: 'k.bin', data: bytes('K') }])
    await putZip('arcade', 'par.zip', [{ name: 'p.bin', data: bytes('P') }])

    const absent = await gameStatus(list, 'grand.zip')
    expect(absent.status).toBe('needs-file')
    expect(absent.lines.join(' ')).toContain('the BIOS file bios.zip')

    await putZip('neogeo', 'bios.zip', [{ name: 'bx.bin', data: bytes('BX') }])
    expect((await gameStatus(list, 'grand.zip')).status).toBe('complete')
  })

  it('judges a set on its own list entry, not on the file names it happens to hold', () => {
    const list = parseSetList(logiqx([{ name: 'a', roms: [{ name: 'x.bin', data: bytes('1') }] }]))
    const judged = judgeSet('a', [{ name: 'renamed.bin', size: 1, crc: crc32(bytes('1')), dir: false }], list, new Map())
    expect(judged.status).toBe('complete')
  })
})

describe('report order and notice', () => {
  it('keeps problems ahead of complete sets when the row cap applies', async () => {
    await writeFile(join(games, 'arcade', 'a-ok.zip'), makeZip([{ name: 'a.bin', data: bytes('A') }]))
    await writeFile(join(games, 'arcade', 'b-ok.zip'), makeZip([{ name: 'b.bin', data: bytes('B') }]))
    await writeFile(join(games, 'arcade', 'c-bad.zip'), makeZip([{ name: 'c.bin', data: bytes('WRONG') }]))
    const list = parseSetList(
      logiqx([
        { name: 'a-ok', roms: [{ name: 'a.bin', data: bytes('A') }] },
        { name: 'b-ok', roms: [{ name: 'b.bin', data: bytes('B') }] },
        { name: 'c-bad', roms: [{ name: 'c.bin', data: bytes('RIGHT') }] }
      ])
    )
    const report = await checkArcadeSets(games, list, { signal: signal(), rowLimit: 1 })
    expect(report.rows).toHaveLength(1)
    expect(report.rows[0]!.file).toBe('c-bad.zip')
    expect(report.counts['complete']).toBe(2)
    expect(report.total).toBe(3)
  })

  it('says once that most sets do not match the list', async () => {
    for (const name of ['w1', 'w2', 'w3', 'ok']) await writeFile(join(games, 'arcade', `${name}.zip`), makeZip([{ name: 'f.bin', data: bytes(name) }]))
    const list = parseSetList(
      logiqx([
        { name: 'w1', roms: [{ name: 'f.bin', data: bytes('other') }] },
        { name: 'w2', roms: [{ name: 'f.bin', data: bytes('other') }] },
        { name: 'w3', roms: [{ name: 'f.bin', data: bytes('other') }] },
        { name: 'ok', roms: [{ name: 'f.bin', data: bytes('ok') }] }
      ])
    )
    expect((await checkArcadeSets(games, list, { signal: signal() })).notice).toBe(MOSTLY_WRONG)
    const fewer = parseSetList(
      logiqx([
        { name: 'w1', roms: [{ name: 'f.bin', data: bytes('w1') }] },
        { name: 'w2', roms: [{ name: 'f.bin', data: bytes('w2') }] },
        { name: 'w3', roms: [{ name: 'f.bin', data: bytes('other') }] },
        { name: 'ok', roms: [{ name: 'f.bin', data: bytes('ok') }] }
      ])
    )
    expect((await checkArcadeSets(games, fewer, { signal: signal() })).notice).toBeNull()
    expect((await checkArcadeSets(games, null, { signal: signal() })).notice).toBeNull()
  })
})

async function snapshot(folder: string): Promise<string[]> {
  const names = await readdir(folder)
  const out: string[] = []
  for (const name of names.sort()) {
    const info = await stat(join(folder, name))
    out.push(`${name}:${info.size}:${info.mtimeMs}`)
  }
  return out
}

// ---- Judging many sets quickly ----

describe('ten thousand sets', () => {
  it('judges 10,000 sets without reading any zip', () => {
    const sets: SetSpec[] = []
    const own = new Map<string, ZipFile[]>()
    for (let i = 0; i < 10_000; i++) {
      const data = bytes(`game ${i}`)
      sets.push({ name: `g${i}`, roms: [{ name: `g${i}.bin`, data }] })
      own.set(`g${i}`, [{ name: `g${i}.bin`, size: data.length, crc: crc32(data), dir: false }])
    }
    const list = parseSetList(logiqx(sets))
    let complete = 0
    for (const [stem, files] of own) {
      if (judgeSet(stem, files, list, new Map()).status === 'complete') complete++
    }
    expect(complete).toBe(10_000)
  })
})
