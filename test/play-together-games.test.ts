import { describe, expect, it } from 'vitest'
import { parseReportedGames } from '../src/core/play-together-games'
import { ROUTES } from '../src/core/play-together-steps'

const good = {
  title: 'Example Fighter',
  system: 'gba',
  players: 2,
  notes: 'Played without lag on the hotspot.',
  devices: 'R36S, built-in Wi-Fi, dArkOS',
  sources: [{ title: 'A post', url: 'https://example.com/post' }]
}

describe('reported games list', () => {
  it('an empty list is a list with nothing in it', () => {
    expect(parseReportedGames({ games: [] })).toEqual({ games: [], leftOut: 0 })
  })

  it('a whole entry is kept', () => {
    expect(parseReportedGames({ games: [good] }).games).toHaveLength(1)
  })

  it('an entry without a device list is left out, not shown as tested', () => {
    const out = parseReportedGames({ games: [{ ...good, devices: '' }] })
    expect(out.games).toHaveLength(0)
    expect(out.leftOut).toBe(1)
  })

  it('a source that is not https is left out', () => {
    expect(parseReportedGames({ games: [{ ...good, sources: [{ title: 'x', url: 'http://example.com' }] }] }).leftOut).toBe(1)
    expect(parseReportedGames({ games: [{ ...good, sources: [{ title: 'x', url: 'javascript:alert(1)' }] }] }).leftOut).toBe(1)
    expect(parseReportedGames({ games: [{ ...good, sources: [{ title: 'x', url: 'not a url' }] }] }).leftOut).toBe(1)
  })

  it('only two-player entries count', () => {
    expect(parseReportedGames({ games: [{ ...good, players: 4 }] }).leftOut).toBe(1)
  })

  it('a system folder with a slash or dots is refused', () => {
    expect(parseReportedGames({ games: [{ ...good, system: '../etc' }] }).leftOut).toBe(1)
    expect(parseReportedGames({ games: [{ ...good, system: 'gba/x' }] }).leftOut).toBe(1)
  })

  it('control characters in text are refused', () => {
    expect(parseReportedGames({ games: [{ ...good, notes: 'bad\u0007' }] }).leftOut).toBe(1)
  })

  it('damaged input is "no list", never a guess', () => {
    expect(parseReportedGames(null)).toEqual({ games: [], leftOut: 0 })
    expect(parseReportedGames({ games: 'nope' })).toEqual({ games: [], leftOut: 0 })
    expect(parseReportedGames({ games: [null, 3, 'x'] })).toEqual({ games: [], leftOut: 3 })
  })
})

describe('steps', () => {
  it('both routes say they were not tried on two handhelds', () => {
    for (const route of ROUTES) expect(route.note).toContain('Not tried on two handhelds yet.')
  })

  it('the hotspot route uses the exact dArkOS menu names', () => {
    const hotspot = ROUTES.find((r) => r.id === 'hotspot')!
    const all = [...hotspot.host, ...hotspot.guest].map((s) => s.text).join('\n')
    expect(all).toContain('"Host an adhoc Netplay Session"')
    expect(all).toContain('"Connect to an adhoc Netplay Session"')
    expect(all).toContain('"Spectate an adhoc Netplay Session"')
    expect(hotspot.source).toBe('dArkOS menu')
  })

  it('the router route is marked as coming from the RetroArch guide, not from dArkOS', () => {
    const router = ROUTES.find((r) => r.id === 'router')!
    expect(router.source).toBe('RetroArch guide only')
    expect(router.note).toContain("dArkOS's scripts have no router route")
  })
})
