import { describe, expect, it } from 'vitest'
import { compareCore, compareGame, compareWifi, type SideReading } from '../src/core/play-together'
import { NO_ANSWER, readHandheldSide } from '../src/core/play-together-remote'
import { parseEmulators } from '../src/core/emulator-file'
import { FakeHandheld, sha } from './handheld-compare-fake'

// A connected handheld, read over the Wi-Fi saves link. The fake holds the same files the handheld app writes.
const GAME = Buffer.from('made-up game bytes')
const CHOICE = { system: 'gba', file: 'Mario.gba' }
const SUM = 'f'.repeat(64)
const LIST = `format=1\ntime=2026-12-30T10:00:00Z\nretroarch program found 9 ${SUM} RetroArch 1.19.0\ngpsp core found 4 ${SUM} -\n`
const NONE = new AbortController().signal

function handheld(opts: { list?: string | null; game?: Buffer | null; roms2?: boolean; wifi?: string | null; helper?: string | null } = {}): FakeHandheld {
  const hh = new FakeHandheld()
  const list = opts.list === undefined ? LIST : opts.list
  if (list !== null) hh.set('/roms', 'rk3326-studio/state/emulators.txt', Buffer.from(list))
  const wifi = opts.wifi === undefined ? 'format=1\nstate=built-in\ntime=2026-12-30T10:00:00Z\nmodel=TestModel\n' : opts.wifi
  if (wifi !== null) hh.set('/roms', 'rk3326-studio/wifi-check.txt', Buffer.from(wifi))
  const helper = opts.helper === undefined ? '{"time":"2026-12-29T00:00:00Z"}' : opts.helper
  if (helper !== null) hh.set('/roms', 'rk3326-studio/helper.json', Buffer.from(helper))
  const game = opts.game === undefined ? GAME : opts.game
  if (game !== null) hh.set(opts.roms2 ? '/roms2' : '/roms', 'gba/Mario.gba', game)
  return hh
}

describe('a connected handheld, read over SSH', () => {
  it('reads its emulator list, Wi-Fi and game in one pass', async () => {
    const out = await readHandheldSide(handheld(), CHOICE, NONE)
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.side.game).toEqual({ kind: 'hash', sha256: sha(GAME) })
    expect(out.side.system).toEqual({ kind: 'known', folder: 'gba' })
    expect(out.side.wifi).toEqual({ kind: 'known', state: 'built-in' })
    expect(out.side.core.kind).toBe('file')
  })

  it('finds the game on the second games folder too', async () => {
    const out = await readHandheldSide(handheld({ roms2: true }), CHOICE, NONE)
    expect(out.ok && out.side.game.kind).toBe('hash')
  })

  it('a handheld with no game file says missing, not unreadable', async () => {
    const out = await readHandheldSide(handheld({ game: null }), CHOICE, NONE)
    expect(out.ok && out.side.game).toEqual({ kind: 'missing' })
  })

  it('no emulator list yet is "missing" on the handheld', async () => {
    const out = await readHandheldSide(handheld({ list: null }), CHOICE, NONE)
    expect(out.ok && out.side.core).toEqual({ kind: 'missing' })
  })

  it('a damaged emulator list is "unreadable", never a guess', async () => {
    const out = await readHandheldSide(handheld({ list: 'format=9\n' }), CHOICE, NONE)
    expect(out.ok && out.side.core).toEqual({ kind: 'unreadable' })
  })

  it('a Wi-Fi check older than the last start is not certain, so it is unknown', async () => {
    const out = await readHandheldSide(handheld({ helper: '{"time":"2027-01-01T00:00:00Z"}' }), CHOICE, NONE)
    expect(out.ok && out.side.wifi).toEqual({ kind: 'unknown' })
  })

  it('a handheld that does not answer gives one plain line with "try again"', async () => {
    const hh = handheld()
    hh.injectDrop({ op: 'read', at: 1, when: 'before' })
    const out = await readHandheldSide(hh, CHOICE, NONE)
    expect(out).toEqual({ ok: false, message: NO_ANSWER })
    expect(NO_ANSWER).toContain('try again')
  })

  it('a stopped read changes nothing and says so', async () => {
    const stopped = new AbortController()
    stopped.abort()
    const out = await readHandheldSide(handheld(), CHOICE, stopped.signal)
    expect(out.ok).toBe(false)
  })

  it('two copies of the same list are yes, and a different one is no', async () => {
    const remote = await readHandheldSide(handheld(), CHOICE, NONE)
    const card = await readHandheldSide(handheld(), CHOICE, NONE)
    expect(remote.ok && card.ok).toBe(true)
    if (!remote.ok || !card.ok) return
    expect(compareCore(card.side.core, remote.side.core).answer).toBe('yes')
    const other = await readHandheldSide(handheld({ list: LIST.replace(SUM, 'e'.repeat(64)) }), CHOICE, NONE)
    if (!other.ok) return
    expect(compareCore(card.side.core, other.side.core).answer).toBe('no')
  })

  it('a card and a handheld mixed: the game and Wi-Fi compare the same way', async () => {
    const remote = await readHandheldSide(handheld(), CHOICE, NONE)
    if (!remote.ok) throw new Error('no side')
    const host: SideReading = { game: { kind: 'hash', sha256: sha(GAME) }, core: remote.side.core, system: remote.side.system, wifi: remote.side.wifi }
    expect(compareGame(host.game, remote.side.game).answer).toBe('yes')
    expect(compareWifi(host.wifi, remote.side.wifi).answer).toBe('yes')
  })

  it('the list the handheld writes is the one the card reader reads', () => {
    expect(parseEmulators(LIST).kind).toBe('file')
  })
})
