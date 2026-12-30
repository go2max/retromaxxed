import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import badgeJson from '../data/badges.json'
import type { Badge, PlayReport } from '../src/core/handheld-types'
import {
  badgeLines, formatDuration, loadBadgeDefs, parseGamesText, parsePlaysText, playReport, readPlays,
  regionsOf, startStates, suggestNext, suggestionLines, wrapLines, writeBadges, writeSuggestions,
  type BadgeDef, type PlayRead, type Suggestion
} from '../src/core/play'
import type { Drive } from '../src/core/types'
import { computerZone, knownZones } from '../src/core/clock-match'
import { HELPER_FILE } from '../src/core/handheld'

const NOW = Date.UTC(2026, 11, 27, 12, 0, 0) / 1000
const at = (iso: string) => Date.parse(iso) / 1000
const DAY = 86400

let root: string
const roots: string[] = []

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-play-'))
  roots.push(root)
})
afterAll(async () => {
  for (const r of roots) await rm(r, { recursive: true, force: true })
})

/** Whether this computer lets a test make a symbolic link (Windows often does not without rights). */
const canSymlink = await (async () => {
  const dir = await mkdtemp(join(tmpdir(), 'studio-link-probe-'))
  try {
    await writeFile(join(dir, 'target'), 'x')
    await symlink(join(dir, 'target'), join(dir, 'link'))
    return true
  } catch {
    return false
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})()

/** A card with one games partition per label. Each has console folders with the given game files. */
/**
 * The handheld's own report on the card: the app ("on"), the app with its clock not set ("clock-off"), or no app ("off").
 * The clock is set to this computer's zone when that zone is one the app knows, so the two agree.
 */
type HandheldMode = 'on' | 'off' | 'clock-off'

async function writeHandheld(dir: string, mode: HandheldMode): Promise<void> {
  if (mode === 'off') return
  const zone = computerZone()
  const zoneLine = zone && knownZones().includes(zone) ? zone : ''
  await mkdir(join(dir, 'tools'), { recursive: true })
  await mkdir(join(dir, 'rk3326-studio'), { recursive: true })
  await writeFile(join(dir, 'tools', HELPER_FILE), '#!/bin/sh\n# RK3326 Studio helper\n')
  const clock = mode === 'on' ? 'clock=1\n' : ''
  await writeFile(join(dir, 'rk3326-studio', 'settings.conf'), `format=1\ntimezone=${zoneLine}\n${clock}`)
}

async function makeCard(
  partitions: { label: string; games?: string[]; files?: Record<string, string> }[],
  handheld: HandheldMode = 'on'
): Promise<Drive> {
  const card = await mkdtemp(join(root, 'card-'))
  const parts: Drive['partitions'] = []
  for (const [index, p] of partitions.entries()) {
    const dir = join(card, p.label)
    await mkdir(dir, { recursive: true })
    if (index === 0) await writeHandheld(dir, handheld)
    for (const rel of p.games ?? []) {
      await mkdir(join(dir, rel.split('/')[0]!), { recursive: true })
      await writeFile(join(dir, rel), 'rom')
    }
    for (const [rel, text] of Object.entries(p.files ?? {})) {
      await mkdir(join(dir, 'rk3326-studio'), { recursive: true })
      await writeFile(join(dir, 'rk3326-studio', rel), text)
    }
    parts.push({ label: p.label, filesystem: 'ext4', size: null, mountPath: dir })
  }
  return { id: 'test-card', name: 'Test card', size: 8_000_000_000, bus: 'usb', removable: true, system: false, partitions: parts }
}

const line = (game: string, t: number | null, s: number) => JSON.stringify({ v: 1, game, t, s })

function game(report: PlayReport, id: string) {
  return report.games.find((g) => g.stats.game === id)
}

function card(report: PlayReport, id: string): Badge | undefined {
  return report.badges.find((b) => b.id === id)
}

function def(overrides: Partial<BadgeDef> & Pick<BadgeDef, 'measure' | 'goal'>): BadgeDef {
  return { id: 'test-badge', title: 'Test Badge', how: 'Do the test thing.', scope: 'card', ...overrides }
}

describe('parsing plays lines', () => {
  it('keeps good lines and skips bad ones without stopping', () => {
    const text = [
      line('snes/A.sfc', at('2026-12-01T10:00:00Z'), 600),
      '{"v":2,"game":"snes/B.sfc","t":null,"s":600}',
      line('snes/C.sfc', null, 19),
      line('snes/D.sfc', null, 86401),
      '{"v":1,"game":"snes/E.sfc","t":"yesterday","s":600}',
      '{"v":1,"game":"../escape.sfc","t":null,"s":600}',
      '{"v":1,"game":"snes/F.sfc","t":null,"s":60.5}',
      'not json at all',
      '[1,2,3]',
      'x'.repeat(2500),
      ''
    ].join('\n')
    const parsed = parsePlaysText(text, 'sessions', NOW)
    expect(parsed.sessions.map((s) => s.game)).toEqual(['snes/A.sfc'])
    expect(parsed.skipped).toBe(9)
  })

  it('turns a clearly wrong clock into a null time, and keeps the session', () => {
    const text = [line('gba/A.gba', 1000, 300), line('gba/B.gba', NOW + 10 * DAY, 300), line('gba/C.gba', NOW - DAY, 300)].join('\n')
    const { sessions } = parsePlaysText(text, 'sessions', NOW)
    expect(sessions.map((s) => s.start)).toEqual([null, null, NOW - DAY])
  })

  it('accepts CRLF line ends and a byte order mark', () => {
    const text = '\uFEFF' + line('gba/A.gba', null, 60) + '\r\n' + line('gba/B.gba', null, 60) + '\r\n'
    expect(parsePlaysText(text, 'sessions', NOW).sessions).toHaveLength(2)
  })

  it('validates totals lines', () => {
    const good = '{"v":1,"game":"gba/A.gba","s":3600,"n":4,"max":1800,"first":null,"last":null}'
    const bad = [
      '{"v":1,"game":"gba/A.gba","s":10,"n":4,"max":1800,"first":null,"last":null}',
      '{"v":1,"game":"gba/A.gba","s":3600,"n":0,"max":1800,"first":null,"last":null}',
      '{"v":1,"game":"gba/A.gba","s":3600,"n":4,"max":1800}'
    ].join('\n')
    const parsed = parsePlaysText(`${good}\n${bad}`, 'totals', NOW)
    expect(parsed.totals).toHaveLength(1)
    expect(parsed.skipped).toBe(3)
  })

  it('reads quick exits and clean starts, and works out which games recovered', () => {
    const gamesText = [
      '{"v":1,"t":1000,"game":"snes/Stuck.sfc","s":3}',
      '{"v":1,"game":"snes/Stuck.sfc","ok":true}',
      '{"v":1,"t":1100,"game":"snes/Dead.sfc","s":2}',
      '{"v":1,"t":1200,"game":"snes/Odd.sfc","s":2000}'
    ].join('\n')
    const outcomes = parseGamesText(gamesText, NOW).outcomes
    expect(outcomes).toHaveLength(4)
    const read: PlayRead = { recording: true, unreadable: false, wrongClock: 0, sessions: [], totals: [], outcomes, notes: [] }
    const states = startStates(read)
    expect(states.get('snes/Stuck.sfc')?.state).toBe('recovered')
    expect(states.get('snes/Dead.sfc')).toEqual({ state: 'not-starting', at: null })
  })
})

describe('reading the card', () => {
  it('prefixes game ids on each of two games partitions, the same as the library', async () => {
    const drive = await makeCard([
      { label: 'EASYROMS', games: ['gba/A.gba'], files: { 'plays.jsonl': line('gba/A.gba', at('2026-12-01T10:00:00Z'), 600) } },
      { label: 'EEROMS', games: ['gba/A.gba'], files: { 'plays.jsonl': line('gba/A.gba', at('2026-12-01T11:00:00Z'), 900) } }
    ])
    const read = await readPlays(drive, NOW)
    expect(read.sessions.map((s) => s.game).sort()).toEqual(['EASYROMS/gba/A.gba', 'EEROMS/gba/A.gba'])
    expect(read.recording).toBe(true)
  })

  it('reports no recording when the card has no plays file', async () => {
    const drive = await makeCard([{ label: 'EASYROMS', games: ['gba/A.gba'] }])
    const read = await readPlays(drive, NOW)
    expect(read.recording).toBe(false)
    expect(read.sessions).toEqual([])
  })

  it('refuses a drive that is not a card', async () => {
    const drive = await makeCard([{ label: 'EASYROMS', files: { 'plays.jsonl': line('gba/A.gba', null, 60) } }])
    const read = await readPlays({ ...drive, system: true }, NOW)
    expect(read.sessions).toEqual([])
    expect(read.notes.length).toBeGreaterThan(0)
  })

  it.runIf(canSymlink)('skips a plays file that is a link, and says so', async () => {
    const drive = await makeCard([{ label: 'EASYROMS', games: ['gba/A.gba'] }])
    const folder = join(drive.partitions[0]!.mountPath!, 'rk3326-studio')
    await mkdir(folder, { recursive: true })
    await writeFile(join(root, 'outside.jsonl'), line('gba/A.gba', null, 60))
    await symlink(join(root, 'outside.jsonl'), join(folder, 'plays.jsonl'))
    const read = await readPlays(drive, NOW)
    expect(read.sessions).toEqual([])
    expect(read.notes.join(' ')).toMatch(/couldn't be read/)
  })

  it('leaves the card exactly as it was', async () => {
    const drive = await makeCard([{
      label: 'EASYROMS',
      games: ['gba/A (USA).gba', 'snes/B (Europe).sfc'],
      files: {
        'plays.jsonl': [line('gba/A (USA).gba', at('2026-12-01T10:00:00Z'), 600), line('snes/B (Europe).sfc', null, 900)].join('\n') + '\n',
        'plays-totals.jsonl': '{"v":1,"game":"gba/A (USA).gba","s":3600,"n":4,"max":1800,"first":null,"last":null}\n'
      }
    }])
    const snapshot = async () => {
      const out: string[] = []
      const walk = async (dir: string) => {
        for (const name of (await readdir(dir)).sort()) {
          const p = join(dir, name)
          const info = await stat(p)
          out.push(`${p}|${info.size}|${info.mtimeMs}|${info.isDirectory() ? '' : await readFile(p, 'latin1')}`)
          if (info.isDirectory()) await walk(p)
        }
      }
      await walk(drive.partitions[0]!.mountPath!)
      return out
    }
    const before = await snapshot()
    await playReport(drive, NOW, 'UTC')
    await readPlays(drive, NOW)
    expect(await snapshot()).toEqual(before)
  })

  it('reads 50,000 sessions without slowing down badly', async () => {
    const lines: string[] = []
    for (let i = 0; i < 50_000; i++) {
      lines.push(line(`gba/Game ${i % 300}.gba`, NOW - (i % 400) * 3 * DAY - (i % 86400), 20 + (i % 3000)))
    }
    const drive = await makeCard([{ label: 'EASYROMS', files: { 'plays.jsonl': lines.join('\n') + '\n' } }])
    const started = performance.now()
    const report = await playReport(drive, NOW, 'Europe/London')
    const elapsed = performance.now() - started
    expect(report.games.length).toBe(300)
    // It takes well under a second on an ordinary computer. The room is for busy test machines; reading that
    // slowed down with the square of the number of sessions would still go far past it.
    expect(elapsed).toBeLessThan(10_000)
  })
})

describe('boards', () => {
  it('formats durations like "3 h 20 min"', () => {
    expect(formatDuration(3 * 3600 + 20 * 60)).toBe('3 h 20 min')
    expect(formatDuration(45 * 60)).toBe('45 min')
    expect(formatDuration(2 * 3600)).toBe('2 h')
    expect(formatDuration(30)).toBe('30 s')
  })

  it('ranks games, orders ties by title, and keeps games no longer on the card marked', async () => {
    const drive = await makeCard([{
      label: 'EASYROMS',
      games: ['gba/Alpha (USA).gba', 'gba/Beta (USA).gba'],
      files: {
        'plays.jsonl': [
          line('gba/Alpha (USA).gba', null, 3600),
          line('gba/Beta (USA).gba', null, 3600),
          line('gba/Gone.gba', null, 7200)
        ].join('\n')
      }
    }])
    const report = await playReport(drive, NOW, 'UTC')
    const rows = report.boards.find((b) => b.id === 'longest-played')!.rows
    expect(rows.map((r) => r.title)).toEqual(['Gone (not on this card)', 'Alpha (USA)', 'Beta (USA)'])
    expect(rows[0]!.value).toBe('2 h')
    expect(rows[1]!.game).toBe('gba/Alpha (USA).gba')
    expect(rows[2]!.game).toBe('gba/Beta (USA).gba')
  })

  it('counts this week from Monday in the zone, and not from the totals', async () => {
    // 2026-12-27 is a Sunday. Monday 2026-12-21 00:00 in London is 2026-12-21T00:00:00Z.
    const drive = await makeCard([{
      label: 'EASYROMS',
      games: ['gba/A.gba'],
      files: {
        'plays.jsonl': [
          line('gba/A.gba', at('2026-12-20T23:30:00Z'), 600),
          line('gba/A.gba', at('2026-12-21T00:30:00Z'), 900)
        ].join('\n') + '\n',
        'plays-totals.jsonl': '{"v":1,"game":"gba/A.gba","s":5000,"n":3,"max":2000,"first":null,"last":null}\n'
      }
    }])
    const report = await playReport(drive, NOW, 'Europe/London')
    const week = report.boards.find((b) => b.id === 'this-week')!
    expect(week.rows).toHaveLength(1)
    expect(week.rows[0]!.value).toBe('15 min')
    expect(report.notes.join(' ')).toMatch(/plays-totals/)
  })

  it('lists games over an hour that have not been played for 30 days', async () => {
    const drive = await makeCard([{
      label: 'EASYROMS',
      games: ['gba/Old.gba', 'gba/New.gba'],
      files: {
        'plays.jsonl': [line('gba/Old.gba', at('2026-06-01T10:00:00Z'), 4000), line('gba/New.gba', at('2026-12-20T10:00:00Z'), 4000)].join('\n') + '\n'
      }
    }])
    const report = await playReport(drive, NOW, 'UTC')
    const waiting = report.boards.find((b) => b.id === 'waiting-for-you')!
    expect(waiting.rows.map((r) => r.game)).toEqual(['gba/Old.gba'])
  })
})

describe('time zones, daylight saving and midnight', () => {
  // 2026-03-08 in New York: clocks jump from 02:00 to 03:00 at 07:00 UTC.
  const dst = [line('gba/A.gba', at('2026-03-08T06:30:00Z'), 600), line('gba/A.gba', at('2026-03-08T07:30:00Z'), 600)]

  it('reads the local hour across a daylight saving change', async () => {
    const drive = await makeCard([{ label: 'EASYROMS', games: ['gba/A.gba'], files: { 'plays.jsonl': dst.join('\n') + '\n' } }])
    const report = await playReport(drive, NOW, 'America/New_York', [
      def({ id: 'one-am', measure: 'hour-of-day', from: 1, to: 2, goal: 1 }),
      def({ id: 'three-am', measure: 'hour-of-day', from: 3, to: 4, goal: 1 })
    ])
    expect(card(report, 'one-am')).toMatchObject({ earned: true, earnedAt: at('2026-03-08T06:30:00Z') })
    expect(card(report, 'three-am')).toMatchObject({ earned: true, earnedAt: at('2026-03-08T07:30:00Z') })
  })

  it('counts a session that starts before midnight under the start hour', async () => {
    // 23:50 in London in December is 23:50 UTC.
    const drive = await makeCard([{ label: 'EASYROMS', games: ['gba/A.gba'], files: { 'plays.jsonl': line('gba/A.gba', at('2026-12-26T23:50:00Z'), 3600) + '\n' } }])
    const report = await playReport(drive, NOW, 'Europe/London', [
      def({ id: 'late', measure: 'hour-of-day', from: 22, to: 0, goal: 1 }),
      def({ id: 'after', measure: 'hour-of-day', from: 0, to: 5, goal: 1 })
    ])
    expect(card(report, 'late')?.earned).toBe(true)
    expect(card(report, 'after')?.earned).toBe(false)
  })

  it('counts weekend sessions by local weekday', async () => {
    // Saturday 2026-12-26 at 01:00 in Tokyo is Friday 16:00 UTC: a Saturday in Tokyo, but Friday in UTC.
    const drive = await makeCard([{ label: 'EASYROMS', games: ['gba/A.gba'], files: { 'plays.jsonl': line('gba/A.gba', at('2026-12-25T16:00:00Z'), 600) + '\n' } }])
    const inTokyo = await playReport(drive, NOW, 'Asia/Tokyo', [def({ id: 'weekend', measure: 'weekend', goal: 1 })])
    const inUtc = await playReport(drive, NOW, 'UTC', [def({ id: 'weekend', measure: 'weekend', goal: 1 })])
    expect(card(inTokyo, 'weekend')?.earned).toBe(true)
    expect(card(inUtc, 'weekend')?.earned).toBe(false)
  })

  it('never lets a session with no known time earn a time-of-day or day badge', async () => {
    const drive = await makeCard([{ label: 'EASYROMS', games: ['gba/A.gba'], files: { 'plays.jsonl': [line('gba/A.gba', null, 600), line('gba/A.gba', null, 600)].join('\n') + '\n' } }])
    const report = await playReport(drive, NOW, 'UTC', [
      def({ id: 'hour', measure: 'hour-of-day', from: 0, to: 23, goal: 1 }),
      def({ id: 'days', measure: 'different-days', goal: 1 })
    ])
    expect(card(report, 'hour')?.earned).toBe(false)
    expect(card(report, 'days')?.earned).toBe(false)
    expect(card(report, 'days')?.progress.now).toBe(0)
  })

  it('counts clock-wrong sessions as plays but not as a time of day', async () => {
    const drive = await makeCard([{ label: 'EASYROMS', games: ['gba/A.gba'], files: { 'plays.jsonl': [line('gba/A.gba', 1000, 600), line('gba/A.gba', NOW + 30 * DAY, 600)].join('\n') + '\n' } }])
    const report = await playReport(drive, NOW, 'UTC')
    expect(game(report, 'gba/A.gba')?.stats.sessions).toBe(2)
    expect(card(report, 'first-game')?.earned).toBe(true)
    expect(card(report, 'first-game')?.earnedAt).toBeNull()
  })

  it('uses a fallback zone and says so when the zone is unknown', async () => {
    const drive = await makeCard([{ label: 'EASYROMS', games: ['gba/A.gba'], files: { 'plays.jsonl': line('gba/A.gba', null, 600) + '\n' } }])
    const report = await playReport(drive, NOW, 'Mars/Olympus')
    expect(report.notes.join(' ')).toMatch(/UTC is used/)
  })
})

describe('badge measures', () => {
  it('returned-after-others counts plays of other games by order, not dates', async () => {
    const drive = await makeCard([{
      label: 'EASYROMS',
      games: ['gba/A.gba', 'gba/B.gba'],
      files: {
        // The clock is wrong on purpose: order is what counts.
        'plays.jsonl': [
          line('gba/A.gba', 5, 600),
          ...Array.from({ length: 10 }, () => line('gba/B.gba', null, 600)),
          line('gba/A.gba', null, 600)
        ].join('\n') + '\n'
      }
    }])
    const report = await playReport(drive, NOW, 'UTC')
    expect(game(report, 'gba/A.gba')?.badges.find((b) => b.id === 'back-after-others')?.earned).toBe(true)
    expect(game(report, 'gba/B.gba')?.badges.find((b) => b.id === 'back-after-others')?.earned).toBe(false)
  })

  it('a game only shows its badges once it has been played', async () => {
    const drive = await makeCard([{ label: 'EASYROMS', games: ['gba/A.gba', 'gba/Never.gba'], files: { 'plays.jsonl': line('gba/A.gba', null, 600) + '\n' } }])
    const report = await playReport(drive, NOW, 'UTC')
    expect(report.games.map((g) => g.stats.game)).toEqual(['gba/A.gba'])
    expect(game(report, 'gba/A.gba')?.badges.find((b) => b.id === 'first-start')?.earned).toBe(true)
  })

  it('earns the number-of-games and consoles badges with progress', async () => {
    const drive = await makeCard([{
      label: 'EASYROMS',
      files: { 'plays.jsonl': ['gba/A.gba', 'snes/B.sfc', 'gb/C.gb'].map((g) => line(g, null, 600)).join('\n') + '\n' }
    }])
    const report = await playReport(drive, NOW, 'UTC')
    expect(card(report, 'three-systems')?.earned).toBe(true)
    expect(card(report, 'five-systems')).toMatchObject({ earned: false, progress: { now: 3, goal: 5 } })
    expect(card(report, 'console-explorer')?.progress).toEqual({ now: 3, goal: 20 })
    expect(card(report, 'pocket-collection')?.progress).toEqual({ now: 1, goal: 10 })
  })

  it('finds regions in brackets, only the known ones', () => {
    expect(regionsOf('Title (USA, Europe) (Rev 1).sfc')).toEqual(['Europe', 'USA'])
    expect(regionsOf('Title (Japan) [hack].sfc')).toEqual(['Japan'])
    expect(regionsOf('Title (Unknown Land).sfc')).toEqual([])
  })

  it('earns the three-regions badge from three known regions', async () => {
    const drive = await makeCard([{
      label: 'EASYROMS',
      games: ['gba/A (USA).gba', 'snes/B (Japan).sfc', 'gb/C (Europe).gb'],
      files: { 'plays.jsonl': ['gba/A (USA).gba', 'snes/B (Japan).sfc', 'gb/C (Europe).gb'].map((g) => line(g, null, 600)).join('\n') + '\n' }
    }])
    const report = await playReport(drive, NOW, 'UTC')
    expect(card(report, 'three-regions')?.earned).toBe(true)
  })

  it('a quick exit that later works earns back-in-action; a game that never works does not', async () => {
    const drive = await makeCard([{
      label: 'EASYROMS',
      games: ['snes/Stuck.sfc', 'snes/Dead.sfc'],
      files: {
        'games.jsonl': [
          '{"v":1,"t":1000,"game":"snes/Stuck.sfc","s":3}',
          '{"v":1,"t":1100,"game":"snes/Dead.sfc","s":2}',
          '{"v":1,"game":"snes/Stuck.sfc","ok":true}'
        ].join('\n') + '\n'
      }
    }])
    const report = await playReport(drive, NOW, 'UTC')
    expect(card(report, 'back-in-action')?.earned).toBe(true)
    const read = await readPlays(drive, NOW)
    expect(startStates(read).get('snes/Dead.sfc')?.state).toBe('not-starting')
  })

  it('one-series matches titles with a number in them', async () => {
    const drive = await makeCard([{
      label: 'EASYROMS',
      games: ['gba/Hero 2.gba', 'gba/Hero 3.gba', 'gba/Hero IV.gba'],
      files: { 'plays.jsonl': ['gba/Hero 2.gba', 'gba/Hero 3.gba', 'gba/Hero IV.gba'].map((g) => line(g, null, 600)).join('\n') + '\n' }
    }])
    const report = await playReport(drive, NOW, 'UTC')
    expect(card(report, 'sequel-fan')?.earned).toBe(true)
  })

  it('a badge earned by a play with a known time records that time', async () => {
    const drive = await makeCard([{ label: 'EASYROMS', games: ['gba/A.gba'], files: { 'plays.jsonl': [line('gba/A.gba', at('2026-11-02T10:00:00Z'), 600), line('gba/A.gba', at('2026-12-02T10:00:00Z'), 600)].join('\n') + '\n' } }])
    const report = await playReport(drive, NOW, 'UTC', [def({ id: 'two', measure: 'sessions', goal: 2 })])
    expect(card(report, 'two')?.earnedAt).toBe(at('2026-12-02T10:00:00Z'))
  })
})

describe('writing badges.txt', () => {
  it('writes newest first, within 40 columns and 200 lines, and reads back', async () => {
    const drive = await makeCard([{
      label: 'EASYROMS',
      games: ['gba/A (USA).gba'],
      files: { 'plays.jsonl': [line('gba/A (USA).gba', at('2026-11-01T10:00:00Z'), 600), line('gba/A (USA).gba', at('2026-12-01T10:00:00Z'), 600)].join('\n') + '\n' }
    }])
    const report = await playReport(drive, NOW, 'UTC')
    expect(await writeBadges(drive, report, 'UTC')).toEqual({ status: 'done' })
    const text = await readFile(join(drive.partitions[0]!.mountPath!, 'rk3326-studio', 'badges.txt'), 'utf8')
    expect(text.includes('\r')).toBe(false)
    const lines = text.split('\n')
    expect(lines[0]).toBe('[rk3326_studio] badges')
    expect(lines.length).toBeLessThanOrEqual(200)
    for (const l of lines) expect(Array.from(l).length).toBeLessThanOrEqual(40)
    const dates = lines.filter((l) => l.startsWith('  Earned: 20')).map((l) => l.slice(10))
    expect(dates).toEqual([...dates].sort().reverse())
  })

  it('caps the output at 200 lines and says how many were left out', () => {
    const badges: Badge[] = Array.from({ length: 300 }, (_, i) => ({
      id: `b${i}`, title: `Badge ${i}`, how: 'Earn this badge in a long way that wraps.', earned: true,
      earnedAt: NOW - i, progress: { now: 1, goal: 1 }
    }))
    const report: PlayReport = { recording: true, totalSeconds: 0, boards: [], badges, games: [], clock: 'unknown', appOnCard: true, notRecorded: { count: 0, reason: null, games: [] }, unreadable: false, notes: [] }
    const lines = badgeLines(report, 'UTC')
    expect(lines.length).toBeLessThanOrEqual(200)
    expect(lines.join('\n')).toMatch(/more not shown/)
  })

  it('refuses a card that is not a card', async () => {
    const drive = await makeCard([{ label: 'EASYROMS', games: ['gba/A.gba'] }])
    const report = await playReport(drive, NOW, 'UTC')
    expect(await writeBadges({ ...drive, system: true }, report, 'UTC')).toEqual({ status: 'failed', reason: 'invalid' })
  })

  it('does not replace a file that is not ours', async () => {
    const drive = await makeCard([{ label: 'EASYROMS', games: ['gba/A.gba'], files: { 'badges.txt': 'my own notes\n' } }])
    const report = await playReport(drive, NOW, 'UTC')
    expect(await writeBadges(drive, report, 'UTC')).toEqual({ status: 'failed', reason: 'other' })
    expect(await readFile(join(drive.partitions[0]!.mountPath!, 'rk3326-studio', 'badges.txt'), 'utf8')).toBe('my own notes\n')
  })

  it.runIf(canSymlink)('refuses to write through a link', async () => {
    const drive = await makeCard([{ label: 'EASYROMS', games: ['gba/A.gba'] }])
    const folder = join(drive.partitions[0]!.mountPath!, 'rk3326-studio')
    await mkdir(folder, { recursive: true })
    await writeFile(join(root, 'elsewhere.txt'), 'keep')
    await symlink(join(root, 'elsewhere.txt'), join(folder, 'badges.txt'))
    const report = await playReport(drive, NOW, 'UTC')
    expect(await writeBadges(drive, report, 'UTC')).toEqual({ status: 'failed', reason: 'other' })
    expect(await readFile(join(root, 'elsewhere.txt'), 'utf8')).toBe('keep')
  })
})

describe('What next?', () => {
  async function library() {
    return makeCard([{
      label: 'EASYROMS',
      games: [
        'gba/A (USA).gba', 'gba/B (USA).gba', 'gba/C (USA).gba', 'gba/D (USA).gba',
        'snes/E (Europe).sfc', 'snes/F (Europe).sfc', 'gb/G (World).gb', 'gb/H (World).gb',
        'ports/Port.sh', 'snes/Stuck.sfc'
      ],
      files: {
        'games.jsonl': '{"v":1,"t":1000,"game":"snes/Stuck.sfc","s":2}\n',
        'plays.jsonl': line('gba/A (USA).gba', null, 600) + '\n'
      }
    }])
  }

  it('is the same for the same seed, and leaves out ports, games not starting, and recent picks', async () => {
    const drive = await library()
    const plays = await readPlays(drive, NOW)
    const recent = ['gba/B (USA).gba']
    const first = await suggestNext(drive, plays, { count: 6, seed: 'monday', recent })
    const again = await suggestNext(drive, plays, { count: 6, seed: 'monday', recent })
    expect(again).toEqual(first)
    expect(first).toHaveLength(6)
    const ids = first.map((s) => s.id)
    expect(new Set(ids).size).toBe(6)
    for (const id of ids) {
      expect(id.startsWith('ports/')).toBe(false)
      expect(id).not.toBe('snes/Stuck.sfc')
      expect(id).not.toBe('gba/B (USA).gba')
    }
  })

  it('spreads picks across consoles and prefers games never played', async () => {
    const drive = await library()
    const plays = await readPlays(drive, NOW)
    const counts = new Map<string, number>()
    for (let i = 0; i < 200; i++) {
      const [s] = await suggestNext(drive, plays, { count: 1, seed: `seed-${i}`, recent: [] })
      counts.set(s!.console, (counts.get(s!.console) ?? 0) + 1)
    }
    expect([...counts.keys()].length).toBeGreaterThanOrEqual(3)
  })

  it('writes what-next.txt: marker first, one title and console per line, within 40 columns', async () => {
    const drive = await library()
    const picks: Suggestion[] = Array.from({ length: 60 }, (_, i) => ({
      id: `gba/Game ${i}.gba`, title: `A very long game title number ${i} that will not fit`, console: 'Game Boy Advance'
    }))
    expect(await writeSuggestions(drive, picks)).toEqual({ status: 'done' })
    const text = await readFile(join(drive.partitions[0]!.mountPath!, 'rk3326-studio', 'what-next.txt'), 'utf8')
    const lines = text.split('\n').filter((l) => l !== '')
    expect(lines[0]).toBe('[rk3326_studio] what next')
    expect(lines.length).toBe(51)
    for (const l of lines) expect(Array.from(l).length).toBeLessThanOrEqual(40)
    expect(lines[1]!.endsWith(' (Game Boy Advance)')).toBe(true)
  })

  it('shortens titles to fit the line', () => {
    const out = suggestionLines([{ id: 'x', title: 'T'.repeat(80), console: 'Game Boy' }])
    expect(out[1]!.length).toBeLessThanOrEqual(40)
    expect(out[1]!.endsWith('... (Game Boy)')).toBe(true)
  })
})

describe('wrapping', () => {
  it('wraps words and splits very long ones', () => {
    expect(wrapLines('one two three four', 9)).toEqual(['one two', 'three', 'four'])
    expect(wrapLines('abcdefghijkl', 5)).toEqual(['abcde', 'fghij', 'kl'])
    expect(wrapLines('go on', 10, '  ')).toEqual(['  go on'])
  })
})

describe('badges.json', () => {
  it('loads with no problems, unique ids and sensible sizes', () => {
    const { defs, problems } = loadBadgeDefs()
    expect(problems).toEqual([])
    expect(new Set(defs.map((d) => d.id)).size).toBe(defs.length)
    const cardCount = defs.filter((d) => d.scope === 'card').length
    const gameCount = defs.filter((d) => d.scope === 'game').length
    expect(cardCount).toBeGreaterThanOrEqual(18)
    expect(cardCount).toBeLessThanOrEqual(22)
    expect(gameCount).toBeGreaterThanOrEqual(6)
    expect(gameCount).toBeLessThanOrEqual(10)
    for (const d of defs) {
      expect(d.title.length).toBeLessThanOrEqual(30)
      expect(d.how.length).toBeLessThanOrEqual(90)
      expect(d.goal).toBeGreaterThan(0)
    }
  })

  it('has no badges that reward long unbroken play or streaks', () => {
    const text = JSON.stringify(badgeJson).toLowerCase()
    for (const word of ['streak', 'in a row', 'longest', 'session of', 'days running']) expect(text).not.toContain(word)
  })

  it('rejects bad entries and names the problem', () => {
    const { defs, problems } = loadBadgeDefs({
      badges: [
        { id: 'ok-one', title: 'Fine', how: 'Play something fine.', scope: 'card', measure: 'sessions', goal: 1 },
        { id: 'ok-one', title: 'Twin', how: 'Play something twice.', scope: 'card', measure: 'sessions', goal: 2 },
        { id: 'bad-goal', title: 'Zero', how: 'Play zero times.', scope: 'card', measure: 'sessions', goal: 0 },
        { id: 'bad-measure', title: 'Nope', how: 'Do a thing nobody has.', scope: 'card', measure: 'streak', goal: 2 },
        { id: 'game-only', title: 'Games', how: 'Count all the games.', scope: 'game', measure: 'number-of-games', goal: 2 },
        { id: 'stray-key', title: 'Stray', how: 'Play with a stray key.', scope: 'card', measure: 'sessions', goal: 2, gaol: 3 },
        { id: 'long-title', title: 'x'.repeat(40), how: 'Play with a long title.', scope: 'card', measure: 'sessions', goal: 2 }
      ]
    })
    expect(defs.map((d) => d.id)).toEqual(['ok-one'])
    expect(problems).toHaveLength(6)
    expect(problems.join(' ')).toMatch(/id is used twice/)
  })
})

describe("the handheld's clock, damaged records and the Play picture", () => {
  it('a card with no plays file is not unreadable: it is simply nothing recorded yet', async () => {
    const drive = await makeCard([{ label: 'EASYROMS', games: ['gba/A.gba'] }])
    const report = await playReport(drive, NOW, 'UTC')
    expect(report.recording).toBe(false)
    expect(report.unreadable).toBe(false)
    expect(report.games).toEqual([])
  })

  it("a plays file that can't be read is marked unreadable, with a note, and never shows as 0 minutes", async () => {
    // A folder where the plays file should be: the file cannot be read as a file.
    const drive = await makeCard([{ label: 'EASYROMS', games: ['gba/A.gba'] }])
    const folder = join(drive.partitions[0]!.mountPath!, 'rk3326-studio', 'plays.jsonl')
    await mkdir(folder, { recursive: true })
    const report = await playReport(drive, NOW, 'UTC')
    expect(report.unreadable).toBe(true)
    expect(report.games).toEqual([])
    expect(report.totalSeconds).toBe(0)
    expect(report.notes.join(' ')).toMatch(/couldn't be read/)
  })

  it('damaged lines, lines too long to read and absurd durations are skipped and counted, and the rest still counts', async () => {
    const huge = line('gba/Huge.gba', at('2026-12-01T10:00:00Z'), 600).replace('"gba/Huge.gba"', `"${'x'.repeat(2500)}"`)
    const drive = await makeCard([{
      label: 'EASYROMS',
      files: {
        'plays.jsonl': [
          line('gba/Good.gba', at('2026-12-01T10:00:00Z'), 600),
          '{"v":1,"game":"gba/Broken.gba","s":',
          huge,
          line('gba/Long.gba', at('2026-12-01T11:00:00Z'), 999_999_999),
          '\u0000\u0001 garbage'
        ].join('\n') + '\n'
      }
    }])
    const report = await playReport(drive, NOW, 'UTC')
    expect(report.unreadable).toBe(true)
    expect(report.games.map((g) => g.stats.game)).toEqual(['gba/Good.gba'])
    expect(report.totalSeconds).toBe(600)
    expect(report.notes.join(' ')).toMatch(/4 play lines couldn't be read/)
  })

  it('a wrong clock shows no days: the week board is empty and recently played says the day is not known', async () => {
    const drive = await makeCard([{
      label: 'EASYROMS',
      files: {
        'plays.jsonl': [
          line('gba/A.gba', at('2026-12-20T10:00:00Z'), 600),
          line('gba/B.gba', null, 900)
        ].join('\n') + '\n'
      }
    }])
    const report = await playReport(drive, NOW, 'Europe/London')
    expect(report.clock).toBe('wrong')
    expect(report.totalSeconds).toBe(1500)
    expect(report.boards.find((b) => b.id === 'this-week')!.rows).toEqual([])
    const recent = report.boards.find((b) => b.id === 'recently-played')!
    expect(recent.rows.map((r) => r.value)).toEqual(['day not known', 'day not known'])
    expect(report.notes.join(' ')).toMatch(/clock was wrong/)
  })

  it("days are not shown when the handheld's own clock report does not agree with this computer", async () => {
    const drive = await makeCard([{
      label: 'EASYROMS',
      files: { 'plays.jsonl': line('gba/A.gba', at('2026-12-20T10:00:00Z'), 600) + '\n' }
    }], 'clock-off')
    const report = await playReport(drive, NOW, 'Europe/London')
    expect(report.clock).toBe('handheld')
    expect(report.boards.find((b) => b.id === 'this-week')!.rows).toEqual([])
    expect(report.boards.find((b) => b.id === 'recently-played')!.rows[0]!.value).toBe('day not known')
    expect(report.notes.join(' ')).toMatch(/isn't set to match this computer/)
  })

  it('a card without the handheld app says the play times are not recorded yet, and lists its games as not recorded', async () => {
    const drive = await makeCard([{ label: 'EASYROMS', games: ['gba/A.gba', 'snes/B.sfc'] }], 'off')
    const report = await playReport(drive, NOW, 'UTC')
    expect(report.appOnCard).toBe(false)
    expect(report.notRecorded.count).toBe(2)
    expect(report.notRecorded.reason).toMatch(/isn't on the card yet/)
    expect(report.games).toEqual([])
    expect(report.totalSeconds).toBe(0)
  })

  it('a game with no play line is listed as not recorded, and a game with a line is not', async () => {
    const drive = await makeCard([{
      label: 'EASYROMS',
      games: ['gba/A.gba', 'gba/B.gba'],
      files: { 'plays.jsonl': line('gba/A.gba', at('2026-12-20T10:00:00Z'), 600) + '\n' }
    }])
    const report = await playReport(drive, NOW, 'Europe/London')
    expect(report.notRecorded.count).toBe(1)
    expect(report.notRecorded.games).toEqual([expect.objectContaining({ title: 'B' })])
    expect(report.notRecorded.reason).toMatch(/no play line/)
  })

  it('a trusted clock shows the real day in recently played', async () => {
    const drive = await makeCard([{
      label: 'EASYROMS',
      files: { 'plays.jsonl': line('gba/A.gba', at('2026-12-20T10:00:00Z'), 600) + '\n' }
    }])
    const report = await playReport(drive, NOW, 'Europe/London')
    expect(report.clock).toBe('trusted')
    expect(report.boards.find((b) => b.id === 'recently-played')!.rows[0]!.value).toMatch(/2026/)
    expect(report.notes.join(' ')).not.toMatch(/clock was wrong/)
  })

  it('10,000 records make a report quickly, with one row per game', async () => {
    const lines: string[] = []
    for (let i = 0; i < 10_000; i++) lines.push(line(`gba/Game ${i}.gba`, NOW - (i % 300) * DAY, 60 + (i % 500)))
    const drive = await makeCard([{ label: 'EASYROMS', files: { 'plays.jsonl': lines.join('\n') + '\n' } }])
    const started = performance.now()
    const report = await playReport(drive, NOW, 'Europe/London')
    expect(performance.now() - started).toBeLessThan(30_000)
    expect(report.games).toHaveLength(10_000)
    expect(report.clock).toBe('trusted')
  })
})
