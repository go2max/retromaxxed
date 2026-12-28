import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crc32 } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ListError, parseChecksumListText, readChecksumList } from '../src/core/checksum-lists'

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-lists-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

function hashesOf(bytes: Buffer) {
  return {
    size: bytes.length,
    crc: (crc32(bytes) >>> 0).toString(16).padStart(8, '0'),
    md5: createHash('md5').update(bytes).digest('hex'),
    sha1: createHash('sha1').update(bytes).digest('hex')
  }
}

const XML_HEADER = `<?xml version="1.0"?>
<!DOCTYPE datafile PUBLIC "-//Logiqx//DTD ROM Management Datafile//EN" "http://www.logiqx.com/Dats/datafile.dtd">
<datafile>
\t<header>
\t\t<name>Example &amp; Friends - Nintendo</name>
\t\t<description>Example list</description>
\t\t<version>20260101-000000</version>
\t\t<date>2026-01-01</date>
\t</header>
`

describe('Logiqx XML', () => {
  it('reads the header and every rom with its checksums', () => {
    const a = hashesOf(Buffer.from('alpha'))
    const b = hashesOf(Buffer.from('beta'))
    const text = `${XML_HEADER}
\t<game name="Game &amp; Co (USA)">
\t\t<description>Game &amp; Co</description>
\t\t<rom name="Game &amp; Co (USA).nes" size="${a.size}" crc="${a.crc.toUpperCase()}" md5="${a.md5}" sha1="${a.sha1}"/>
\t</game>
\t<game name="Other">
\t\t<rom name="Other.nes" size="${b.size}" crc="${b.crc}" sha1="${b.sha1}" />
\t</game>
</datafile>
`
    const list = parseChecksumListText(text)
    expect(list.format).toBe('logiqx')
    expect(list.header).toEqual({
      name: 'Example & Friends - Nintendo',
      description: 'Example list',
      version: '20260101-000000',
      date: '2026-01-01'
    })
    expect(list.entries.map((e) => e.rom)).toEqual(['Game & Co (USA).nes', 'Other.nes'])
    expect(list.entries[0]).toMatchObject({ game: 'Game & Co (USA)', size: a.size, crc: a.crc, md5: a.md5, sha1: a.sha1 })
    expect(list.bySha1.get(b.sha1)?.[0]?.rom).toBe('Other.nes')
  })

  it('refuses entity declarations instead of expanding them', () => {
    const text = `<?xml version="1.0"?>
<!DOCTYPE datafile [ <!ENTITY boom "&boom;&boom;&boom;&boom;"> ]>
<datafile><game name="x"><rom name="x.nes" size="1" crc="00000001"/></game></datafile>`
    expect(() => parseChecksumListText(text)).toThrow(ListError)
  })

  it('ignores hex values of the wrong length rather than matching them', () => {
    const text = `<datafile><game name="g"><rom name="g.nes" size="4" crc="zz" sha1="1234"/></game></datafile>`
    expect(() => parseChecksumListText(text)).toThrow(/No files with checksums/)
  })
})

describe('ClrMamePro text', () => {
  it('reads the header and roms, including brackets inside quoted names', () => {
    const a = hashesOf(Buffer.from('one'))
    const text = `clrmamepro (
\tname "Example - Game Boy"
\tdescription "Example - Game Boy"
\tversion 2026.01
\tdate 2026-01-02
)

game (
\tname "Tetris (World) (Rev 1)"
\tdescription "Tetris"
\trom ( name "Tetris (World) (Rev 1).gb" size ${a.size} crc ${a.crc} md5 ${a.md5} sha1 ${a.sha1} )
)
`
    const list = parseChecksumListText(text)
    expect(list.format).toBe('clrmamepro')
    expect(list.header).toEqual({ name: 'Example - Game Boy', description: 'Example - Game Boy', version: '2026.01', date: '2026-01-02' })
    expect(list.entries).toHaveLength(1)
    expect(list.entries[0]).toMatchObject({ game: 'Tetris (World) (Rev 1)', rom: 'Tetris (World) (Rev 1).gb', size: a.size, crc: a.crc })
    expect(list.bySha1.get(a.sha1)).toHaveLength(1)
  })

  it('refuses a file that is neither format', () => {
    expect(() => parseChecksumListText('just some notes about games')).toThrow(ListError)
  })
})

describe('reading a list from a file', () => {
  it('reads a list far bigger than one piece, with entries split across piece edges', async () => {
    const lines: string[] = [XML_HEADER]
    const count = 20_000
    for (let i = 0; i < count; i++) {
      const bytes = Buffer.from(`rom number ${i}`)
      const h = hashesOf(bytes)
      lines.push(`\t<game name="Game ${i} (Test)"><rom name="Game ${i} (Test).nes" size="${h.size}" crc="${h.crc}" sha1="${h.sha1}"/></game>`)
    }
    lines.push('</datafile>')
    const path = join(root, 'big.dat')
    await writeFile(path, lines.join('\n'))
    const list = await readChecksumList(path)
    expect(list.entries).toHaveLength(count)
    expect(list.entries[count - 1]?.rom).toBe(`Game ${count - 1} (Test).nes`)
  })

  it('refuses an empty file', async () => {
    const path = join(root, 'empty.dat')
    await writeFile(path, '')
    await expect(readChecksumList(path)).rejects.toThrow(ListError)
  })

  it('refuses a file cut off in the middle of a tag', async () => {
    const path = join(root, 'cut.dat')
    await writeFile(path, '<datafile><game name="x"><rom name="x.nes" size="1" crc="0000000')
    await expect(readChecksumList(path)).rejects.toThrow(/damaged|ends/)
  })
})

describe('fifty thousand entries', () => {
  it('parses and indexes a large list', () => {
    const lines = ['<datafile>']
    for (let i = 0; i < 50_000; i++) {
      lines.push(`<game name="G${i}"><rom name="G${i}.nes" size="${i + 1}" crc="${(i * 2654435761 >>> 0).toString(16).padStart(8, '0')}"/></game>`)
    }
    lines.push('</datafile>')
    const list = parseChecksumListText(lines.join('\n'))
    expect(list.entries).toHaveLength(50_000)
    expect(list.byCrcSize.size).toBe(50_000)
  })
})
