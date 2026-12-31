import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { choiceRefusal, hashGame, listGamesOnCard, LIST_CAP, readSide } from '../src/core/play-together-card'
import type { Drive } from '../src/core/types'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'party-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

/** A made-up card: a removable USB drive whose games partition is EASYROMS and mounted in our test folder. */
function cardAt(root: string, id: string): Drive {
  return {
    id,
    name: 'Test card',
    size: 16_000_000_000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'vfat', size: 16_000_000_000, mountPath: root, device: `${id}1` }]
  }
}

function put(root: string, rel: string, text: string | Buffer) {
  const parts = rel.split('/')
  mkdirSync(join(root, ...parts.slice(0, -1)), { recursive: true })
  writeFileSync(join(root, ...parts), text)
}

const NEVER = new AbortController().signal

describe('choices from the window', () => {
  it('ordinary names are fine, with spaces and brackets', () => {
    expect(choiceRefusal({ system: 'gba', file: 'Zelda (USA) [!].gba' })).toBeNull()
    expect(choiceRefusal({ system: 'GBA', file: 'Game.gba' })).toBeNull()
  })
  it('a path in either style is refused', () => {
    expect(choiceRefusal({ system: 'gba', file: '../secret.gba' })).not.toBeNull()
    expect(choiceRefusal({ system: 'gba', file: 'a\\b.gba' })).not.toBeNull()
    expect(choiceRefusal({ system: '../gba', file: 'x.gba' })).not.toBeNull()
    expect(choiceRefusal({ system: 'gba', file: 'a/b.gba' })).not.toBeNull()
  })
  it('dots, empty names, hidden names and control characters are refused', () => {
    expect(choiceRefusal({ system: 'gba', file: '' })).not.toBeNull()
    expect(choiceRefusal({ system: 'gba', file: '.' })).not.toBeNull()
    expect(choiceRefusal({ system: 'gba', file: '..' })).not.toBeNull()
    expect(choiceRefusal({ system: 'gba', file: '.hidden' })).not.toBeNull()
    expect(choiceRefusal({ system: 'gba', file: 'bad\u0000.gba' })).not.toBeNull()
    expect(choiceRefusal({ system: 'gba', file: 'x'.repeat(201) })).not.toBeNull()
  })
})

describe('listing a card', () => {
  it('lists files in system folders only, skipping folders, hidden files and loose files', async () => {
    const root = join(dir, 'card')
    put(root, 'gba/B.gba', 'b')
    put(root, 'gba/A.gba', 'a')
    put(root, 'gba/sub/inside.gba', 'x')
    put(root, 'gba/.hidden.gba', 'h')
    put(root, 'snes/C.sfc', 'c')
    put(root, 'loose.txt', 'l')
    const list = await listGamesOnCard(cardAt(root, '/dev/t1'), NEVER)
    expect(list).toEqual({
      ok: true,
      truncated: false,
      games: [
        { system: 'gba', file: 'A.gba' },
        { system: 'gba', file: 'B.gba' },
        { system: 'snes', file: 'C.sfc' }
      ]
    })
  })

  it('a card with no games partition says why, and lists nothing', async () => {
    const drive = { ...cardAt(join(dir, 'x'), '/dev/t2'), partitions: [] }
    const list = await listGamesOnCard(drive, NEVER)
    expect(list.ok).toBe(false)
  })

  it('ten thousand games: the list stops at the cap and says so', async () => {
    const root = join(dir, 'big')
    mkdirSync(join(root, 'gba'), { recursive: true })
    for (let i = 0; i < LIST_CAP + 5; i++) writeFileSync(join(root, 'gba', `g${String(i).padStart(5, '0')}.gba`), '')
    const list = await listGamesOnCard(cardAt(root, '/dev/t3'), NEVER)
    expect(list.ok).toBe(true)
    if (list.ok) {
      expect(list.games).toHaveLength(LIST_CAP)
      expect(list.truncated).toBe(true)
    }
  }, 60_000)
})

describe('hashing a game', () => {
  const body = Buffer.from('same bytes on both cards')
  const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex')

  it('the same file on two cards gives the same checksum, and it is the real SHA-256', async () => {
    const a = join(dir, 'a')
    const b = join(dir, 'b')
    put(a, 'gba/G.gba', body)
    put(b, 'gba/G.gba', body)
    const choice = { system: 'gba', file: 'G.gba' }
    expect(await hashGame(cardAt(a, '/dev/a'), choice, NEVER)).toEqual({ kind: 'hash', sha256: sha(body) })
    expect(await hashGame(cardAt(b, '/dev/b'), choice, NEVER)).toEqual({ kind: 'hash', sha256: sha(body) })
  })

  it('one changed byte gives a different checksum', async () => {
    const a = join(dir, 'a')
    const b = join(dir, 'b')
    put(a, 'gba/G.gba', body)
    put(b, 'gba/G.gba', Buffer.concat([body.subarray(0, body.length - 1), Buffer.from('X')]))
    const choice = { system: 'gba', file: 'G.gba' }
    const ra = await hashGame(cardAt(a, '/dev/a'), choice, NEVER)
    const rb = await hashGame(cardAt(b, '/dev/b'), choice, NEVER)
    expect(ra).not.toEqual(rb)
  })

  it('a missing file is "missing", not "unreadable"', async () => {
    const a = join(dir, 'a')
    mkdirSync(join(a, 'gba'), { recursive: true })
    expect(await hashGame(cardAt(a, '/dev/a'), { system: 'gba', file: 'none.gba' }, NEVER)).toEqual({ kind: 'missing' })
  })

  it('a folder where the file should be is "unreadable"', async () => {
    const a = join(dir, 'a')
    mkdirSync(join(a, 'gba', 'G.gba'), { recursive: true })
    expect(await hashGame(cardAt(a, '/dev/a'), { system: 'gba', file: 'G.gba' }, NEVER)).toEqual({ kind: 'unreadable' })
  })

  it('a Stop before reading gives "unreadable", never a checksum', async () => {
    const a = join(dir, 'a')
    put(a, 'gba/G.gba', body)
    const stopped = new AbortController()
    stopped.abort()
    expect(await hashGame(cardAt(a, '/dev/a'), { system: 'gba', file: 'G.gba' }, stopped.signal)).toEqual({ kind: 'unreadable' })
  })
})

describe('one side of the check', () => {
  it('without a Wi-Fi check file the Wi-Fi is unknown, and the game is read', async () => {
    const a = join(dir, 'a')
    put(a, 'gba/G.gba', 'g')
    const side = await readSide(cardAt(a, '/dev/a'), { system: 'gba', file: 'G.gba' }, NEVER)
    expect(side.wifi).toEqual({ kind: 'unknown' })
    expect(side.core).toEqual({ kind: 'missing' })
    expect(side.system).toEqual({ kind: 'known', folder: 'gba' })
    expect(side.game.kind).toBe('hash')
  })
})

describe('the emulator list on a card', () => {
  const sum = 'c'.repeat(64)
  const list = `format=1\ntime=2026-12-30T10:00:00Z\nretroarch program found 9 ${sum} RetroArch 1.19.0\ngpsp core found 4 ${sum} -\nmgba core missing 0 - -\n`
  function withList(text: string | null | Buffer): Drive {
    const a = join(dir, 'e')
    put(a, 'gba/G.gba', 'g')
    if (text !== null) put(a, 'rk3326-studio/state/emulators.txt', text)
    return cardAt(a, '/dev/e')
  }
  it('a written list is read: program and cores, with the version the program said', async () => {
    const side = await readSide(withList(list), { system: 'gba', file: 'G.gba' }, NEVER)
    expect(side.core.kind).toBe('file')
    if (side.core.kind === 'file') {
      expect(side.core.entries.map((e) => [e.name, e.state, e.version])).toEqual([
        ['retroarch', 'found', 'RetroArch 1.19.0'],
        ['gpsp', 'found', null],
        ['mgba', 'missing', null]
      ])
    }
  })
  it('no list yet is "missing", never a guessed answer', async () => {
    expect((await readSide(withList(null), { system: 'gba', file: 'G.gba' }, NEVER)).core).toEqual({ kind: 'missing' })
  })
  it('a damaged list is "unreadable"', async () => {
    expect((await readSide(withList('format=2\n'), { system: 'gba', file: 'G.gba' }, NEVER)).core).toEqual({ kind: 'unreadable' })
  })
  it('a list that is too big is "unreadable"', async () => {
    expect((await readSide(withList('x'.repeat(9000)), { system: 'gba', file: 'G.gba' }, NEVER)).core).toEqual({ kind: 'unreadable' })
  })
})
