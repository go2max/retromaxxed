import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  buildCsv,
  buildHtml,
  cleanText,
  csvCell,
  escapeHtml,
  isOnCard,
  jsonForScript,
  readExportRows,
  writeExportFile,
  type ExportData,
  type ExportRow
} from '../src/core/library-export'
import type { Drive } from '../src/core/types'

const NONCE = 'dGVzdC1ub25jZQ=='
let root: string
let easy: string
let card: Drive

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-export-'))
  easy = join(root, 'card', 'EASYROMS')
  await mkdir(easy, { recursive: true })
  card = {
    id: 'test-card',
    name: 'Test card',
    size: 16 * 1024 * 1024 * 1024,
    bus: 'sd',
    removable: true,
    system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'vfat', size: null, mountPath: easy }]
  }
})

afterEach(() => rm(root, { recursive: true, force: true }))

async function put(rel: string, content: string | Buffer = `data:${rel}`) {
  const path = join(easy, ...rel.split('/'))
  await mkdir(join(path, '..'), { recursive: true })
  await writeFile(path, content)
}

function row(overrides: Partial<ExportRow> = {}): ExportRow {
  return {
    title: 'Plain title',
    console: 'Game Boy Advance',
    folder: 'gba',
    genre: 'Platform',
    year: '2001',
    rating: '0.8',
    fileName: 'plain.gba',
    ...overrides
  }
}

function dataOf(rows: ExportRow[]): ExportData {
  const folders = new Map<string, { folder: string; name: string; games: number }>()
  for (const r of rows) {
    const entry = folders.get(r.folder) ?? { folder: r.folder, name: r.console, games: 0 }
    entry.games++
    folders.set(r.folder, entry)
  }
  return { rows, consoles: [...folders.values()], warnings: [] }
}

/** The HTML data block, read back the way the page reads it. */
function embedded(html: string): unknown {
  const m = /<script type="application\/json" id="data">([\s\S]*?)<\/script>/.exec(html)
  if (!m) throw new Error('no data block')
  return JSON.parse(m[1]!)
}

describe('CSV', () => {
  it('starts with a byte order mark and uses CRLF line endings', () => {
    const text = buildCsv([row()])
    const bytes = Buffer.from(text, 'utf8')
    expect(bytes.subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]))
    expect(text.split('\r\n')).toEqual([
      '\uFEFFTitle,Console,Folder,Genre,Year,Rating (0 to 1),File name',
      'Plain title,Game Boy Advance,gba,Platform,2001,0.8,plain.gba',
      ''
    ])
    expect(text.includes('\n') && text.replace(/\r\n/g, '').includes('\n')).toBe(false)
  })

  it('keeps accents and Japanese titles intact through UTF-8', () => {
    const titles = ['Pokémon Crème Brûlée', 'ドラゴンクエスト', 'ゼルダの伝説 ＆ 夢']
    const bytes = Buffer.from(buildCsv(titles.map((title) => row({ title }))), 'utf8')
    const back = bytes.subarray(3).toString('utf8')
    for (const title of titles) expect(back).toContain(title)
  })

  it('quotes commas, quote marks and line breaks, and doubles quote marks', () => {
    expect(csvCell('Dragon, Quest')).toBe('"Dragon, Quest"')
    expect(csvCell('The "Best" one')).toBe('"The ""Best"" one"')
    expect(csvCell('Line one\nLine two')).toBe('"Line one\nLine two"')
    expect(csvCell('Plain')).toBe('Plain')
  })

  it('guards cells that spreadsheets would run as formulas, even after spaces or tabs', () => {
    for (const value of ['=HYPERLINK("http://x")', '+1+1', '-2+3', '@SUM(A1)', '  =cmd', '\t=cmd', ' +x']) {
      const cell = csvCell(value)
      expect(cell.replace(/^"/, '').startsWith("'")).toBe(true)
    }
    expect(csvCell('=1+1')).toBe("'=1+1")
    expect(csvCell('Ys -Oath')).toBe('Ys -Oath')
    expect(csvCell('a=b')).toBe('a=b')
  })

  it('writes a formula-looking file name as text, not as a formula', () => {
    const text = buildCsv([row({ fileName: '=evil.gba', title: '@title' })])
    expect(text).toContain(",'=evil.gba\r\n")
    expect(text).toContain("'@title,")
  })
})

describe('HTML', () => {
  it('has one strict Content-Security-Policy and loads nothing from outside', () => {
    const html = buildHtml(dataOf([row()]), 'Made today', NONCE)
    const csp = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(html)![1]!
    expect(csp).toContain("default-src 'none'")
    expect(csp).toContain(`script-src 'nonce-${NONCE}'`)
    expect(csp).toContain(`style-src 'nonce-${NONCE}'`)
    expect(csp).not.toContain('unsafe')
    expect(csp).not.toContain('*')
    expect(html).not.toMatch(/https?:\/\//)
    expect(html).not.toMatch(/\son[a-z]+\s*=/i)
    expect(html).not.toMatch(/<link\b/i)
    expect(html).not.toMatch(/<script\b(?![^>]*nonce=)(?![^>]*application\/json)/i)
  })

  it('keeps "</script>" and "<!--" in titles from breaking out of the data', () => {
    const hostile = [
      '</script><script>alert(1)</script>',
      '<!-- hidden',
      '</SCRIPT >',
      'a \u2028 b \u2029 & "quotes" \'single\''
    ]
    const html = buildHtml(dataOf(hostile.map((title) => row({ title }))), 'Made today', NONCE)
    expect(html.match(/<\/script/gi)).toHaveLength(2)
    expect(html).not.toContain('<!--')
    const data = embedded(html) as { rows: string[][] }
    expect(data.rows.map((r) => r[0])).toEqual(hostile)
  })

  it('escapes markup in warnings and the header text', () => {
    const data: ExportData = { ...dataOf([row()]), warnings: ['<img src=x onerror=alert(1)> broke'] }
    const html = buildHtml(data, 'Made <b>today</b>', NONCE)
    expect(html).toContain('&#60;img src=x onerror=alert(1)&#62; broke')
    expect(html).not.toContain('<img')
    expect(html).toContain('Made &#60;b&#62;today&#60;/b&#62;')
  })

  it('has the search, console filter and a live count, with the list built from text only', () => {
    const html = buildHtml(dataOf([row()]), 'Made today', NONCE)
    expect(html).toContain('<input id="q" type="search"')
    expect(html).toContain('<select id="console">')
    expect(html).toContain('id="count" class="muted" aria-live="polite"')
    expect(html).toContain('textContent')
    expect(html).not.toContain('innerHTML')
    expect(html).toContain('light-dark(')
  })

  it('lists each console once in the filter, with its count', () => {
    const html = buildHtml(dataOf([row(), row({ title: 'Other' }), row({ folder: 'nes', console: 'NES', title: 'N' })]), 'x', NONCE)
    expect(html).toContain('<option value="gba">Game Boy Advance (2)</option>')
    expect(html).toContain('<option value="nes">NES (1)</option>')
  })

  it('stays readable with odd input: an empty list still builds a page', () => {
    const html = buildHtml({ rows: [], consoles: [], warnings: [] }, 'Made today', NONCE)
    expect(embedded(html)).toEqual({ rows: [], consoles: [], warnings: [] })
  })

  it('escapes HTML text helpers and JSON for scripts', () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe('&#60;a href=&#34;x&#34;&#62;&#39;&#38;&#39;&#60;/a&#62;')
    expect(jsonForScript({ t: '</script>' })).toBe('{"t":"\\u003c/script\\u003e"}')
  })
})

describe('cleanText', () => {
  it('turns control characters into spaces, collapses runs and trims', () => {
    expect(cleanText('  Line one\r\nLine\ttwo\u0007  ')).toBe('Line one Line two')
  })

  it('cuts very long text and adds an ellipsis', () => {
    const cut = cleanText('x'.repeat(1000), 20)
    expect(cut).toHaveLength(20)
    expect(cut.endsWith('…')).toBe(true)
  })
})

describe('reading the card', () => {
  it('takes genre, year and rating from gamelist.xml and the file name otherwise', async () => {
    await put('gba/Star Racer.gba')
    await put('gba/Quiet.gba')
    await put(
      'gba/gamelist.xml',
      [
        '<?xml version="1.0"?>',
        '<gameList>',
        '  <game>',
        '    <path>./Star Racer.gba</path>',
        '    <name>Star Racer, Deluxe</name>',
        '    <genre>Racing</genre>',
        '    <releasedate>20010315T000000</releasedate>',
        '    <rating>0.75</rating>',
        '  </game>',
        '</gameList>'
      ].join('\n')
    )
    const data = await readExportRows(card)
    expect(data.warnings).toEqual([])
    const star = data.rows.find((r) => r.fileName === 'Star Racer.gba')!
    expect(star).toMatchObject({ title: 'Star Racer, Deluxe', genre: 'Racing', year: '2001', rating: '0.75', folder: 'gba', console: 'Game Boy Advance' })
    const quiet = data.rows.find((r) => r.fileName === 'Quiet.gba')!
    expect(quiet).toMatchObject({ title: 'Quiet', genre: '', year: '', rating: '' })
  })

  it('ignores ratings out of range and dates that are not years', async () => {
    await put('gba/A.gba')
    await put(
      'gba/gamelist.xml',
      '<gameList><game><path>./A.gba</path><name>A</name><rating>7</rating><releasedate>soon</releasedate></game></gameList>'
    )
    const [a] = (await readExportRows(card)).rows
    expect(a).toMatchObject({ rating: '', year: '' })
  })

  it('lists a console with a damaged game list by file name, with a warning', async () => {
    await put('gba/Damaged Game.gba')
    await put('gba/gamelist.xml', 'this is not a game list <<<')
    await put('nes/Good.nes')
    const data = await readExportRows(card)
    expect(data.rows.find((r) => r.fileName === 'Damaged Game.gba')).toMatchObject({ title: 'Damaged Game', genre: '' })
    expect(data.rows.some((r) => r.fileName === 'Good.nes')).toBe(true)
    expect(data.warnings).toEqual(["The game list for Game Boy Advance couldn't be read, so file names are shown."])
  })

  it('refuses a game list with entity declarations and still lists the games', async () => {
    await put('nes/Ok.nes')
    await put('nes/gamelist.xml', '<!DOCTYPE x [<!ENTITY a "b">]><gameList><game><path>./Ok.nes</path><name>&a;</name></game></gameList>')
    const data = await readExportRows(card)
    expect(data.rows).toHaveLength(1)
    expect(data.rows[0]!.title).toBe('Ok')
    expect(data.warnings).toEqual(["The game list for Nintendo (NES) couldn't be read, so file names are shown."])
  })

  it('keeps titles with commas, quotes, script tags and Japanese text as plain text in both files', async () => {
    // File names avoid " < > : | ? * so the test runs on Windows too. The awkward characters go in the game list titles.
    const names = ['Comma, Game.gba', 'Quoted.gba', 'Scripted.gba', 'ドラゴン.gba']
    for (const name of names) await put(`gba/${name}`)
    await put(
      'gba/gamelist.xml',
      [
        '<gameList>',
        '  <game><path>./Comma, Game.gba</path><name>Comma, Game</name></game>',
        '  <game><path>./Quoted.gba</path><name>Quote &quot;Q&quot;</name></game>',
        '  <game><path>./Scripted.gba</path><name>Scr&lt;script&gt;alert 1&lt;script&gt;</name></game>',
        '</gameList>'
      ].join('\n')
    )
    const data = await readExportRows(card)
    const csv = buildCsv(data.rows)
    expect(csv).toContain('"Comma, Game"')
    expect(csv).toContain('"Quote ""Q"""')
    expect(csv).toContain('Scr<script>alert 1<script>')
    expect(csv).toContain('ドラゴン')
    const html = buildHtml(data, 'Made today', NONCE)
    const rows = (embedded(html) as { rows: string[][] }).rows
    expect(rows.map((r) => r[0]).sort()).toEqual(
      ['Comma, Game', 'Quote "Q"', 'Scr<script>alert 1<script>', 'ドラゴン'].sort()
    )
  })

  it('reports a missing games partition with no rows', async () => {
    const data = await readExportRows({ ...card, partitions: card.partitions.map((p) => ({ ...p, mountPath: null })) })
    expect(data.rows).toEqual([])
    expect(data.warnings).toEqual([
      'No readable games partition was found. On a two-card handheld, games may be on the other card.'
    ])
  })

  it('changes nothing on the card', async () => {
    await put('gba/Game.gba')
    await put('gba/gamelist.xml', '<gameList><game><path>./Game.gba</path><name>Game</name></game></gameList>')
    await put('nes/Broken.nes')
    await put('nes/gamelist.xml', '<gameList><game>')
    const before = await snapshot(join(root, 'card'))
    expect(before.size).toBeGreaterThan(3)
    const data = await readExportRows(card)
    buildCsv(data.rows)
    buildHtml(data, 'Made today', NONCE)
    expect(await snapshot(join(root, 'card'))).toEqual(before)
  })
})

describe('where a file may be saved', () => {
  it('refuses any place inside a card partition, and accepts places outside', () => {
    expect(isOnCard(join(easy, 'list.csv'), card)).toBe(true)
    expect(isOnCard(join(easy, 'deep', 'list.html'), card)).toBe(true)
    expect(isOnCard(join(root, 'computer', 'list.csv'), card)).toBe(false)
    expect(isOnCard(join(root, 'card', 'EASYROMS-copy', 'list.csv'), card)).toBe(false)
  })

  it('writes the file, replaces an old one and leaves no temporary file behind', async () => {
    const folder = join(root, 'computer')
    await mkdir(folder)
    const target = join(folder, 'game-list.csv')
    await writeFile(target, 'old')
    await writeExportFile(target, Buffer.from(buildCsv([row()]), 'utf8'))
    expect(await readFile(target, 'utf8')).toBe(buildCsv([row()]))
    expect(await readdir(folder)).toEqual(['game-list.csv'])
  })

  it('leaves the old file alone when the new one cannot be written', async () => {
    const target = join(root, 'missing-folder', 'game-list.csv')
    await expect(writeExportFile(target, Buffer.from('x'))).rejects.toThrow()
    await expect(stat(target)).rejects.toThrow()
  })
})

describe('10,000 games', () => {
  it('builds both files quickly and keeps every game', () => {
    const rows: ExportRow[] = Array.from({ length: 10_000 }, (_, i) =>
      row({
        title: `Game ${i}, "part" <b>${i}</b>`,
        folder: i % 2 ? 'gba' : 'nes',
        console: i % 2 ? 'Game Boy Advance' : 'NES',
        fileName: `game-${i}.zip`
      })
    )
    const csv = buildCsv(rows)
    expect(csv.split('\r\n')).toHaveLength(10_000 + 2)
    const html = buildHtml(dataOf(rows), 'Made today', NONCE)
    expect((embedded(html) as { rows: unknown[] }).rows).toHaveLength(10_000)
    expect(html).not.toMatch(/https?:\/\//)
  }, 60_000)
})

async function snapshot(folder: string): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  for (const name of (await readdir(folder, { recursive: true })).sort()) {
    const path = join(folder, name)
    const info = await stat(path).catch(() => null)
    if (!info) out.set(name, 'missing')
    else if (info.isFile()) out.set(name, `${(await readFile(path)).toString('base64')} mtime ${info.mtimeMs}`)
    else out.set(name, 'dir')
  }
  return out
}

describe('the save action', () => {
  // Runs the tool's action with a fake context: the save dialog is replaced by a given path or null.
  async function run(action: 'preview' | 'save', args: unknown, chosen: string | null, signal = new AbortController().signal) {
    const { tool } = await import('../src/main/tools/library-export')
    const context = {
      drive: card,
      vault: root,
      signal,
      progress() {},
      change: async () => {
        throw new Error('the export never changes the card')
      },
      record: async () => {
        throw new Error('the export never records a change')
      },
      askSave: async () => chosen,
      askOpen: async () => []
    }
    return tool.actions[action]!(context as never, args)
  }

  it('saves a CSV the person chose, replacing nothing else, and tells the window only counts', async () => {
    await put('gba/One.gba')
    await put('gba/Two, Three.gba')
    const folder = join(root, 'computer')
    await mkdir(folder)
    const target = join(folder, 'list.csv')
    const result = (await run('save', { format: 'csv' }, target)) as Record<string, unknown>
    expect(result).toEqual({ status: 'saved', games: 2, warnings: [] })
    expect(JSON.stringify(result)).not.toContain(root)
    const text = await readFile(target, 'utf8')
    expect(text.startsWith('\uFEFFTitle,')).toBe(true)
    expect(text).toContain('"Two, Three"')
    expect(await readdir(folder)).toEqual(['list.csv'])
  })

  it('saves an HTML page that makes no requests', async () => {
    await put('gba/One.gba')
    const folder = join(root, 'computer')
    await mkdir(folder)
    const target = join(folder, 'list.html')
    expect(await run('save', { format: 'html' }, target)).toMatchObject({ status: 'saved', games: 1 })
    const html = await readFile(target, 'utf8')
    expect(html).toContain('<!DOCTYPE html>')
    expect(html).not.toMatch(/https?:\/\//)
  })

  it('refuses a format it does not know, and anything that is not an object with a format', async () => {
    for (const args of [undefined, null, 'csv', { format: 'xlsx' }, { format: ['csv'] }, { format: '../../x' }]) {
      expect(await run('save', args, join(root, 'x.csv')), JSON.stringify(args)).toEqual({ status: 'failed', reason: 'invalid' })
    }
  })

  it('does nothing when the person cancels the save dialog', async () => {
    await put('gba/One.gba')
    expect(await run('save', { format: 'csv' }, null)).toEqual({ status: 'cancelled' })
  })

  it('refuses to save onto the card', async () => {
    await put('gba/One.gba')
    expect(await run('save', { format: 'csv' }, join(easy, 'list.csv'))).toEqual({ status: 'failed', reason: 'on-card' })
    await expect(stat(join(easy, 'list.csv'))).rejects.toThrow()
  })

  it('says there is nothing to save when the card has no games', async () => {
    expect(await run('save', { format: 'csv' }, join(root, 'list.csv'))).toEqual({ status: 'nothing', warnings: [] })
  })

  it('previews the counts without writing anything', async () => {
    await put('gba/One.gba')
    await put('nes/Two.nes')
    const preview = (await run('preview', undefined, null)) as Record<string, unknown>
    expect(preview).toMatchObject({ status: 'ok', games: 2, warnings: [] })
    expect(preview.consoles).toEqual([
      { name: 'Game Boy Advance', games: 1 },
      { name: 'Nintendo (NES)', games: 1 }
    ])
  })
})
