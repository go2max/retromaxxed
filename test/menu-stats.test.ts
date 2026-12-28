import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { consoleName } from '../src/core/consoles'
import { buildMenuCsv, readMenuStats } from '../src/core/menu-stats'
import { mostStarted, recentlyStarted, unreadableSentences, whyNoCounts, type MenuStats } from '../src/core/menu-counts'
import type { Drive } from '../src/core/types'

let root: string
let cardA: string
let cardB: string | null
let drive: Drive

/** A date in the menu's own format, `days` days from now (negative for the past). */
function menuDate(days: number): string {
  const d = new Date(Date.now() + days * 86_400_000)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}T${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`
}

function list(games: string[]): string {
  return `<?xml version="1.0"?>\n<gameList>\n${games.join('\n')}\n</gameList>\n`
}

function game(path: string, extra: Record<string, string> = {}): string {
  const tags = Object.entries(extra).map(([k, v]) => `    <${k}>${v}</${k}>`).join('\n')
  return `  <game>\n    <path>${path}</path>\n${tags}\n  </game>`
}

async function put(base: string, rel: string, content: string | Buffer): Promise<void> {
  const path = join(base, ...rel.split('/'))
  await mkdir(join(path, '..'), { recursive: true })
  await writeFile(path, content)
}

/** Every file's name and bytes under a folder, so a test can prove nothing changed. */
async function snapshot(dir: string): Promise<string> {
  const out: string[] = []
  async function walk(d: string, rel: string) {
    const names = await readdir(d, { withFileTypes: true })
    for (const e of names.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const r = rel ? `${rel}/${e.name}` : e.name
      if (e.isDirectory()) await walk(join(d, e.name), r)
      else out.push(`${r}:${createHash('sha256').update(await readFile(join(d, e.name))).digest('hex')}`)
    }
  }
  await walk(dir, '')
  return out.join('\n')
}

function cardDrive(partitions: { label: string; mountPath: string }[]): Drive {
  return {
    id: 'test-card',
    name: 'Test card',
    size: 16 * 1024 * 1024 * 1024,
    bus: 'sd',
    removable: true,
    system: false,
    partitions: partitions.map((p) => ({ label: p.label, filesystem: 'vfat', size: null, mountPath: p.mountPath }))
  }
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-menu-stats-'))
  cardA = join(root, 'card', 'EASYROMS')
  cardB = null
  await mkdir(cardA, { recursive: true })
  drive = cardDrive([{ label: 'EASYROMS', mountPath: cardA }])
})

afterEach(() => rm(root, { recursive: true, force: true }))

describe('readMenuStats: counts and dates from the menu', () => {
  it('reads starts and dates, and leaves out games the menu never started', async () => {
    await put(cardA, 'gba/gamelist.xml', list([
      game('./Zelda (USA).gba', { name: 'Zelda', playcount: '12', lastplayed: menuDate(-3) }),
      game('./Mario (Europe).gba', { playcount: '3', lastplayed: menuDate(-10) }),
      game('./Never.gba', { playcount: '0' })
    ]))
    const stats = await readMenuStats(drive) as MenuStats
    expect(stats.rows.map((r) => [r.title, r.starts]).sort()).toEqual([['Mario (Europe)', 3], ['Zelda', 12]])
    expect(stats.rows.find((r) => r.title === 'Zelda')?.console).toBe(consoleName('gba'))
    expect(stats.rows.find((r) => r.title === 'Zelda')?.lastStarted).not.toBeNull()
    expect(stats.noCounts).toBe(false)
  })

  it('sorts across consoles: most started by count, recently started by date', async () => {
    await put(cardA, 'gba/gamelist.xml', list([game('./A.gba', { playcount: '5', lastplayed: menuDate(-30) })]))
    await put(cardA, 'snes/gamelist.xml', list([game('./B.sfc', { playcount: '9', lastplayed: menuDate(-1) })]))
    const stats = await readMenuStats(drive) as MenuStats
    expect(mostStarted(stats).map((r) => r.fileName)).toEqual(['B.sfc', 'A.gba'])
    expect(recentlyStarted(stats).map((r) => r.fileName)).toEqual(['B.sfc', 'A.gba'])
    expect(mostStarted(stats, 'gba').map((r) => r.fileName)).toEqual(['A.gba'])
  })

  it('ignores future dates, wrong dates, damaged counts and repeated entries, and counts them', async () => {
    await put(cardA, 'gba/gamelist.xml', list([
      game('./Future.gba', { playcount: '2', lastplayed: menuDate(400) }),
      game('./Old.gba', { playcount: '2', lastplayed: '19500101T000000' }),
      game('./Junk.gba', { playcount: '2', lastplayed: 'yesterday' }),
      game('./Broken.gba', { playcount: 'many', lastplayed: menuDate(-1) }),
      game('./Negative.gba', { playcount: '-4' }),
      game('./Huge.gba', { playcount: '99999999999999' }),
      game('./Same.gba', { playcount: '4' }),
      game('./same.GBA', { playcount: '7' })
    ]))
    const stats = await readMenuStats(drive) as MenuStats
    expect(stats.ignored).toEqual({ futureDates: 1, wrongDates: 2, damagedCounts: 3, duplicates: 1 })
    const future = stats.rows.find((r) => r.fileName === 'Future.gba')
    expect(future?.starts).toBe(2)
    expect(future?.lastStarted).toBeNull()
    expect(stats.rows.find((r) => r.fileName === 'Same.gba')?.starts).toBe(4)
  })

  it('names a list that cannot be read and still shows the other consoles', async () => {
    await put(cardA, 'gba/gamelist.xml', list([game('./Good.gba', { playcount: '1' })]))
    await put(cardA, 'snes/gamelist.xml', '<gameList><game><path>./Cut.sfc</path><playcount>2')
    await put(cardA, 'megadrive/gamelist.xml', '<!DOCTYPE x [<!ENTITY a "b">]><gameList></gameList>')
    const stats = await readMenuStats(drive) as MenuStats
    expect(stats.unreadable.map((u) => u.console).sort()).toEqual([consoleName('megadrive'), consoleName('snes')].sort())
    expect(stats.rows.map((r) => r.fileName)).toEqual(['Good.gba'])
    expect(unreadableSentences(stats).join(' ')).toContain(consoleName('snes'))
  })

  it('lists games from a second games card, kept apart by card, not by name', async () => {
    cardB = join(root, 'card', 'EEROMS')
    await mkdir(cardB, { recursive: true })
    drive = cardDrive([{ label: 'EASYROMS', mountPath: cardA }, { label: 'EEROMS', mountPath: cardB }])
    await put(cardA, 'gba/gamelist.xml', list([game('./Same.gba', { playcount: '1' })]))
    await put(cardB, 'gba/gamelist.xml', list([game('./Same.gba', { playcount: '6' })]))
    const stats = await readMenuStats(drive) as MenuStats
    expect(stats.twoCards).toBe(true)
    expect(stats.rows.map((r) => [r.card, r.starts]).sort()).toEqual([[0, 1], [1, 6]])
    expect(stats.ignored.duplicates).toBe(0)
  })
})

describe('whyNoCounts: plain reasons when there is nothing to show', () => {
  it('says a new card has no lists yet', async () => {
    const stats = await readMenuStats(drive) as MenuStats
    expect(whyNoCounts(stats)[0]).toContain('no game lists yet')
  })

  it('says the menu has not counted any starts yet', async () => {
    await put(cardA, 'gba/gamelist.xml', list([game('./New.gba', { playcount: '0' })]))
    const stats = await readMenuStats(drive) as MenuStats
    expect(stats.noCounts).toBe(true)
    expect(whyNoCounts(stats)[0]).toContain("hasn't counted")
  })

  it('gives no reason when there are counts', async () => {
    await put(cardA, 'gba/gamelist.xml', list([game('./A.gba', { playcount: '1' })]))
    expect(whyNoCounts(await readMenuStats(drive) as MenuStats)).toEqual([])
  })
})

describe('buildMenuCsv', () => {
  it('writes the exact bytes: byte order mark, CRLF, formulas made harmless, no paths or card names', async () => {
    await put(cardA, 'gba/gamelist.xml', list([
      game('./Plain.gba', { name: 'Plain, Title', playcount: '2', lastplayed: '20240102T030405' }),
      game('./=HYPERLINK.gba', { name: '=HYPERLINK("x")', playcount: '5' })
    ]))
    const stats = await readMenuStats(drive) as MenuStats
    const csv = buildMenuCsv(stats.rows)
    const gbaName = consoleName('gba')
    expect(csv).toBe(
      `\uFEFFTitle,Console,Times started (counted by the menu),"Last started (menu date, UTC)",File name\r\n` +
      `"'=HYPERLINK(""x"")",${gbaName},5,,'=HYPERLINK.gba\r\n` +
      `"Plain, Title",${gbaName},2,2024-01-02 03:04,Plain.gba\r\n`
    )
    expect(csv).not.toContain(cardA)
    expect(csv).not.toContain('EASYROMS')
  })
})

describe('the card is only read', () => {
  it('leaves every file byte for byte the same', async () => {
    await put(cardA, 'gba/gamelist.xml', list([game('./A.gba', { playcount: '3', lastplayed: menuDate(-2) })]))
    await put(cardA, 'gba/A.gba', 'rom bytes')
    await put(cardA, 'snes/gamelist.xml', '<gameList><game><path>./Cut.sfc</path>')
    const before = await snapshot(cardA)
    const stats = await readMenuStats(drive)
    buildMenuCsv((stats as MenuStats).rows)
    expect(await snapshot(cardA)).toBe(before)
  })

  it('refuses a drive that is not a card and reads nothing', async () => {
    await put(cardA, 'gba/gamelist.xml', list([game('./A.gba', { playcount: '3' })]))
    expect(await readMenuStats({ ...drive, removable: false })).toBeNull()
  })
})

describe('10,000 games', () => {
  it('lists the top rows and counts every game', async () => {
    const games: string[] = []
    for (let i = 0; i < 10_000; i++) {
      const days = i % 7 === 0 ? 1000 : -i
      games.push(game(`./Game ${i}.gba`, { name: `Game ${i}`, playcount: String((i % 50) + 1), lastplayed: menuDate(days) }))
    }
    await put(cardA, 'gba/gamelist.xml', list(games))
    const started = Date.now()
    const stats = await readMenuStats(drive) as MenuStats
    expect(Date.now() - started).toBeLessThan(60_000)
    expect(stats.rows.length).toBe(10_000)
    expect(stats.ignored.futureDates).toBe(Math.ceil(10_000 / 7))
    expect(mostStarted(stats)).toHaveLength(100)
    expect(recentlyStarted(stats)).toHaveLength(100)
    expect(mostStarted(stats)[0]?.starts).toBe(50)
    expect(buildMenuCsv(stats.rows).split('\r\n')).toHaveLength(10_000 + 2)
  })
})
