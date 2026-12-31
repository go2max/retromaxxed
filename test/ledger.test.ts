import { mkdtemp, mkdir, readdir, readFile, rm, symlink, truncate, writeFile, lstat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { addToLedger, readLedger, type LedgerEntry } from '../src/core/ledger'
import type { Drive } from '../src/core/types'

// Faults are injected through this object. `only` limits them to paths containing that text.
const faults = vi.hoisted(() => ({
  open: null as string | null,
  write: null as string | null,
  sync: null as string | null,
  readback: false,
  rename: null as string | null,
  only: '' as string
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  const fault = (code: string) => Object.assign(new Error(`injected ${code}`), { code })
  const targeted = (path: unknown) => faults.only === '' || String(path).includes(faults.only)
  return {
    ...real,
    open: async (...args: Parameters<typeof real.open>) => {
      if (faults.open && targeted(args[0])) throw fault(faults.open)
      const handle = await real.open(...args)
      if (!targeted(args[0]) || (!faults.write && !faults.sync)) return handle
      return new Proxy(handle, {
        get(target, key) {
          if (key === 'writeFile' && faults.write) return async () => { throw fault(faults.write!) }
          if (key === 'sync' && faults.sync) return async () => { throw fault(faults.sync!) }
          const value = Reflect.get(target, key)
          return typeof value === 'function' ? value.bind(target) : value
        }
      })
    },
    readFile: async (...args: Parameters<typeof real.readFile>) => {
      const path = String(args[0])
      if (faults.readback && basename(path).startsWith('.repairs-') && targeted(path)) {
        return Buffer.from('not what was written')
      }
      return real.readFile(...args)
    },
    rename: async (from: string, to: string) => {
      if (faults.rename && targeted(from)) throw fault(faults.rename)
      return real.rename(from, to)
    }
  }
})

const UTC_NOON = new Date(2026, 11, 28, 14, 5)

let root: string
let card: string
let games: string
let vault: string
let drive: Drive
let originalTz: string | undefined

function cardWith(partitions: { label: string | null; mountPath: string | null }[], id = 'disk-test'): Drive {
  return {
    id,
    name: 'SD Card Reader',
    size: 32_000_000_000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: partitions.map((p) => ({ ...p, filesystem: 'vfat', size: null }))
  }
}

function entry(overrides: Partial<LedgerEntry> = {}): LedgerEntry {
  return {
    when: UTC_NOON,
    action: 'repair',
    title: 'Switched emulator',
    items: [{ name: 'Super Game (USA)', console: 'snes' }, { name: 'emulator', from: 'snes9x2010', to: 'snes9x' }],
    reason: 'It dropped back to the menu 3 times.',
    result: 'done',
    undo: 'History in RetroMaxxed',
    appVersion: '0.1.0',
    ...overrides
  }
}

async function cardFile(): Promise<string> {
  return join(games, 'rk3326-studio', 'repairs.txt')
}

async function readText(path: string): Promise<string> {
  return (await readFile(path)).toString('utf8')
}

/** Every line break in the file is CRLF. */
function onlyCrlf(text: string): boolean {
  return !/(^|[^\r])\n/.test(text) && !/\r(?!\n)/.test(text)
}

beforeEach(async () => {
  originalTz = process.env.TZ
  process.env.TZ = 'UTC'
  faults.open = null
  faults.write = null
  faults.sync = null
  faults.readback = false
  faults.rename = null
  faults.only = ''
  root = await mkdtemp(join(tmpdir(), 'studio-ledger-'))
  card = join(root, 'card')
  games = join(card, 'EASYROMS')
  vault = join(root, 'vault')
  await mkdir(games, { recursive: true })
  drive = cardWith([{ label: 'EASYROMS', mountPath: games }])
})

afterEach(async () => {
  if (originalTz === undefined) delete process.env.TZ
  else process.env.TZ = originalTz
  faults.open = null
  faults.write = null
  faults.sync = null
  faults.readback = false
  faults.rename = null
  faults.only = ''
  await rm(root, { recursive: true, force: true })
})

describe('entry format', () => {
  it('writes the example layout, CRLF, with a checksum and a blank line', async () => {
    // The example is in UTC. Set it, then make the date, so the computer's own time zone doesn't matter.
    process.env.TZ = 'UTC'
    const result = await addToLedger(drive, vault, entry({ when: new Date(2026, 11, 28, 14, 5) }))
    expect(result).toEqual({ card: true, computer: true })
    const text = await readText(await cardFile())
    const lines = text.split('\r\n')
    expect(lines).toContain('[2026-12-28 14:05 +00:00] Repair: Switched emulator')
    expect(lines).toContain('    Game: Super Game (USA) (snes)')
    expect(lines).toContain('    Changed: emulator from snes9x2010 to snes9x')
    expect(lines).toContain('    Why: It dropped back to the menu 3 times.')
    expect(lines).toContain('    Result: Done. To undo: History in RetroMaxxed.')
    expect(lines).toContain('    Version: 0.1.0')
    expect(lines.some((line) => /^    #[0-9a-f]{8}$/.test(line))).toBe(true)
    expect(text.endsWith('\r\n\r\n')).toBe(true)
    expect(onlyCrlf(text)).toBe(true)
    expect(text.startsWith('\uFEFFRetroMaxxed repair ledger')).toBe(true)
  })

  it('shows the local time with its UTC offset', async () => {
    process.env.TZ = 'Asia/Kolkata'
    await addToLedger(drive, null, entry({ when: new Date(2026, 11, 28, 14, 5) }))
    expect(await readText(await cardFile())).toContain('[2026-12-28 14:05 +05:30] Repair:')
  })

  it('handles a negative half-hour offset and a date that crosses midnight', async () => {
    process.env.TZ = 'America/St_Johns'
    await addToLedger(drive, null, entry({ when: new Date(2026, 11, 28, 23, 59) }))
    expect(await readText(await cardFile())).toContain('[2026-12-28 23:59 -03:30] Repair:')
  })

  it('lists the first 200 items, then says how many more', async () => {
    const items = Array.from({ length: 250 }, (_, i) => ({ name: `Item ${i}` }))
    await addToLedger(drive, null, entry({ items }))
    const lines = (await readText(await cardFile())).split('\r\n')
    expect(lines.filter((line) => line.startsWith('    Item: ')).length).toBe(200)
    expect(lines).toContain('    and 50 more')
  })

  it('removes line breaks and control characters so one value cannot fake another entry', async () => {
    const fake = '\r\n[2020-01-01 00:00 +00:00] Repair: Fake entry\r\n    #00000000\u2028\u0085\u202e'
    await addToLedger(drive, null, entry({ title: `Real${fake}`, reason: `a\nb\r\n${fake}`, items: [{ name: `x${fake}` }] }))
    const text = await readText(await cardFile())
    // The fake text may appear inside a value, but never starts a line of its own.
    expect(text.split('\r\n').some((line) => line.startsWith('[2020-01-01'))).toBe(false)
    expect(text.split('\r\n').filter((line) => /^\[\d{4}-/.test(line)).length).toBe(1)
    expect(text).not.toContain('\u202e')
    expect(onlyCrlf(text)).toBe(true)
    const read = await readLedger(drive, null)
    expect(read?.entries).toBe(1)
    expect(read?.notes).toEqual([])
  })

  it('keeps computer paths, Wi-Fi details and cheat codes out of the file', async () => {
    const vaultPath = vault
    await addToLedger(drive, vault, {
      when: UTC_NOON,
      action: 'settings',
      title: 'Saved to C:\\Users\\Someone\\Documents\\RetroMaxxed\\note and /home/someone/roms/x.nes',
      items: [
        { name: 'Wi-Fi network', from: 'HomeNetwork', to: 'OtherNetwork' },
        { name: 'Startup volume', from: '40', to: '60' },
        { name: `Copied to ${vaultPath}/file` }
      ],
      reason: 'Wi-Fi password: hunter2 and psk=abc123',
      result: 'done',
      appVersion: '0.1.0'
    })
    await addToLedger(drive, vault, {
      when: UTC_NOON,
      action: 'cheats',
      title: 'Added code 80A5ED01+0004',
      items: [{ name: 'Infinite lives', from: 'AESILIAA', to: '80A5ED01+0004' }],
      result: 'done',
      appVersion: '0.1.0'
    })
    const text = await readText(await cardFile())
    expect(text).not.toContain('C:\\')
    expect(text).not.toContain('/home/')
    expect(text).not.toContain(vaultPath)
    expect(text).not.toContain('HomeNetwork')
    expect(text).not.toContain('hunter2')
    expect(text).not.toContain('abc123')
    expect(text).not.toContain('AESILIAA')
    expect(text).not.toContain('80A5ED01')
    expect(text).toContain('Startup volume from 40 to 60')
    expect(text).toContain('Infinite lives from [code removed] to [code removed]')
    const computer = await readText(join(vault, (await readdirFolder(vault))[0]!, 'repairs.txt'))
    expect(computer).not.toContain(vaultPath)
  })

  it('refuses an unknown action or result without writing anything', async () => {
    const bad = { ...entry(), action: 'nonsense' } as unknown as LedgerEntry
    expect(await addToLedger(drive, vault, bad)).toEqual({ card: false, computer: false })
    const badResult = { ...entry(), result: 'maybe' } as unknown as LedgerEntry
    expect(await addToLedger(drive, vault, badResult)).toEqual({ card: false, computer: false })
    expect(await readLedger(drive, vault)).toBeNull()
  })
})

describe('reading and appending', () => {
  it('appends oldest first and keeps every earlier byte', async () => {
    await addToLedger(drive, vault, entry({ title: 'First' }))
    const before = await readFile(await cardFile())
    await addToLedger(drive, vault, entry({ title: 'Second' }))
    const after = await readFile(await cardFile())
    expect(after.subarray(0, before.length).equals(before)).toBe(true)
    const text = after.toString('utf8')
    expect(text.indexOf('Repair: First')).toBeLessThan(text.indexOf('Repair: Second'))
  })

  it('reads back the same entries from the card and the computer', async () => {
    await addToLedger(drive, vault, entry())
    const read = await readLedger(drive, vault)
    expect(read).not.toBeNull()
    expect(read!.entries).toBe(1)
    expect(read!.source).toBe('card')
    expect(read!.differs).toBe(false)
    expect(read!.text).toBe(await readText(await cardFile()).then((t) => t.replace(/^\uFEFF/, '')))
  })

  it('keeps names with accents readable', async () => {
    await addToLedger(drive, vault, entry({ items: [{ name: 'Pokémon Red (USA)', console: 'gb' }] }))
    expect(await readText(await cardFile())).toContain('Game: Pokémon Red (USA) (gb)')
  })

  it('returns null when there is no ledger anywhere', async () => {
    expect(await readLedger(drive, vault)).toBeNull()
  })

  it('never throws on bad input', async () => {
    expect(await addToLedger(null as unknown as Drive, null, entry())).toEqual({ card: false, computer: false })
    expect(await readLedger(null as unknown as Drive, null)).toBeNull()
  })

  it('writes nothing to a drive that is not a handheld card', async () => {
    const system = { ...drive, system: true }
    expect(await addToLedger(system, vault, entry())).toEqual({ card: false, computer: false })
    await expect(lstat(join(games, 'rk3326-studio'))).rejects.toThrow()
  })
})

describe('failures leave the old file whole', () => {
  const steps: Array<[string, () => void]> = [
    ['opening the temporary file', () => (faults.open = 'EIO')],
    ['writing the temporary file', () => (faults.write = 'EIO')],
    ['syncing the temporary file', () => (faults.sync = 'EIO')],
    ['reading the temporary file back', () => (faults.readback = true)],
    ['renaming into place', () => (faults.rename = 'EIO')]
  ]

  for (const [label, arm] of steps) {
    it(`keeps the card copy whole when ${label} fails`, async () => {
      await addToLedger(drive, null, entry({ title: 'Before' }))
      const before = await readFile(await cardFile())
      faults.only = games
      arm()
      const result = await addToLedger(drive, null, entry({ title: 'During failure' }))
      faults.open = faults.write = faults.sync = faults.rename = null
      faults.readback = false
      expect(result.card).toBe(false)
      expect((await readFile(await cardFile())).equals(before)).toBe(true)
      const names = await readdir(join(games, 'rk3326-studio'))
      expect(names).toEqual(['repairs.txt'])
    })
  }

  it('reports a full card and keeps the computer copy', async () => {
    faults.only = games
    faults.write = 'ENOSPC'
    const result = await addToLedger(drive, vault, entry())
    faults.write = null
    expect(result).toEqual({ card: false, computer: true })
    const computerFile = await computerLedger()
    expect(computerFile).not.toBeNull()
  })

  it('reports a removed card and keeps the computer copy', async () => {
    await addToLedger(drive, vault, entry({ title: 'Before removal' }))
    await rm(games, { recursive: true, force: true })
    const result = await addToLedger(drive, vault, entry({ title: 'While removed' }))
    expect(result).toEqual({ card: false, computer: true })
    const text = await computerLedger()
    expect(text).toContain('Before removal')
    expect(text).toContain('While removed')
  })

  it('does not create a computer folder for a card it cannot see and does not know', async () => {
    await rm(games, { recursive: true, force: true })
    const fresh = cardWith([{ label: 'EASYROMS', mountPath: games }], 'never-seen')
    expect(await addToLedger(fresh, vault, entry())).toEqual({ card: false, computer: false })
    await expect(lstat(vault)).rejects.toThrow()
  })
})

describe('two copies', () => {
  it('uses the computer copy when the card copy is missing', async () => {
    await addToLedger(drive, vault, entry({ title: 'Kept on computer' }))
    await rm(join(games, 'rk3326-studio'), { recursive: true, force: true })
    const read = await readLedger(drive, vault)
    expect(read?.source).toBe('computer')
    expect(read?.text).toContain('Kept on computer')
    expect(read?.notes.join(' ')).toMatch(/computer copy/)
  })

  it('adds missing entries to a copy that is an exact beginning of the other', async () => {
    await addToLedger(drive, vault, entry({ title: 'One' }))
    await addToLedger(drive, null, entry({ title: 'Card only' }))
    expect(await readLedger(drive, vault)).toMatchObject({ source: 'card', differs: true })
    await addToLedger(drive, vault, entry({ title: 'Both now' }))
    const card = await readFile(await cardFile())
    const computer = await computerLedger()
    expect(computer).toBe(card.toString('utf8').replace(/^\uFEFF/, ''))
    expect((await readFile(join(vault, (await readdirFolder(vault))[0]!, 'repairs.txt'))).equals(card)).toBe(true)
    expect(computer).toContain('Card only')
    expect(computer).toContain('Both now')
  })

  it('leaves two diverged copies alone, keeps both new entries, and says so', async () => {
    await addToLedger(drive, vault, entry({ title: 'Shared' }))
    await addToLedger(drive, null, entry({ title: 'Only on card' }))
    const cardBefore = await readFile(await cardFile())
    await addToLedger(drive, null, entry({ title: 'Hand edit' }))
    // Make the computer copy different in the middle, so it is not a beginning of the card copy.
    const path = await computerPath()
    const computerBytes = await readFile(path)
    await writeFile(path, Buffer.concat([computerBytes.subarray(0, 60), Buffer.from('X'), computerBytes.subarray(61)]))
    const computerNow = await readFile(path)
    await addToLedger(drive, vault, entry({ title: 'Both sides' }))
    const cardAfter = await readFile(await cardFile())
    expect(cardAfter.subarray(0, cardBefore.length).equals(cardBefore)).toBe(true)
    expect(cardAfter.toString('utf8')).toContain('Both sides')
    const computerAfter = await readFile(path)
    expect(computerAfter.subarray(0, computerNow.length).equals(computerNow)).toBe(true)
    expect(computerAfter.toString('utf8')).toContain('Both sides')
    const read = await readLedger(drive, vault)
    expect(read?.differs).toBe(true)
    expect(read?.notes.join(' ')).toMatch(/different/)
  })

  it('shows the copy with more valid entries when they differ', async () => {
    await addToLedger(drive, vault, entry({ title: 'A' }))
    await addToLedger(drive, vault, entry({ title: 'B' }))
    // The card loses its last entry: it is now a beginning of the computer copy, so it is shorter but valid.
    const cardText = await readFile(await cardFile())
    const cut = cardText.indexOf(Buffer.from('Repair: B'))
    await truncate(await cardFile(), cut - 40)
    const read = await readLedger(drive, vault)
    expect(read?.source).toBe('computer')
    expect(read?.entries).toBe(2)
    expect(read?.differs).toBe(true)
  })
})

describe('damaged and hand-edited files', () => {
  it('counts an edited entry as damaged, keeps it, and adds after it', async () => {
    await addToLedger(drive, null, entry({ title: 'First' }))
    await addToLedger(drive, null, entry({ title: 'Second' }))
    const path = await cardFile()
    const original = await readFile(path)
    const edited = Buffer.from(original.toString('utf8').replace('It dropped back', 'It dropped back again'), 'utf8')
    await writeFile(path, edited)
    const read = await readLedger(drive, null)
    expect(read?.entries).toBe(1)
    expect(read?.notes.join(' ')).toMatch(/checksum/)

    await addToLedger(drive, null, entry({ title: 'Third' }))
    const after = await readFile(path)
    expect(after.subarray(0, edited.length).equals(edited)).toBe(true)
    expect(after.toString('utf8')).toContain('Repair: Third')
  })

  it('keeps a file cut short, starts a new line, and adds after it', async () => {
    await addToLedger(drive, null, entry({ title: 'Whole' }))
    const path = await cardFile()
    const size = (await readFile(path)).length
    await truncate(path, size - 30)
    const cutBytes = await readFile(path)
    await addToLedger(drive, null, entry({ title: 'After cut' }))
    const after = await readFile(path)
    expect(after.subarray(0, cutBytes.length).equals(cutBytes)).toBe(true)
    expect(after.toString('utf8')).toContain('Repair: After cut')
    expect(onlyCrlf(after.toString('utf8'))).toBe(true)
  })

  it('counts stray lines typed between entries and keeps them', async () => {
    await addToLedger(drive, null, entry({ title: 'Only' }))
    const path = await cardFile()
    const text = await readText(path)
    await writeFile(path, text + 'someone typed this here\r\n')
    const read = await readLedger(drive, null)
    expect(read?.entries).toBe(1)
    expect(read?.notes.join(' ')).toMatch(/outside any entry/)
  })
})

describe('rotation, sizes and volume', () => {
  it('moves a file over 2 MB to repairs-1.txt and starts a new one that says so', async () => {
    const big = entry({ title: 'Bulk', items: Array.from({ length: 200 }, (_, i) => ({ name: `${i}`.padEnd(200, 'x') })) })
    const archivePath = join(games, 'rk3326-studio', 'repairs-1.txt')
    await addToLedger(drive, null, entry({ title: 'Start' }))
    let before: Buffer | null = null
    for (let i = 0; i < 300; i++) {
      before = await readFile(await cardFile())
      await addToLedger(drive, null, big)
      if (await readFile(archivePath).then(() => true, () => false)) break
    }
    expect(before).not.toBeNull()
    expect(before!.length).toBeGreaterThan(1.9 * 1024 * 1024)
    expect(before!.length).toBeLessThanOrEqual(2 * 1024 * 1024)
    const archive = await readFile(archivePath)
    expect(archive.equals(before!)).toBe(true)
    await addToLedger(drive, null, entry({ title: 'After rotation' }))
    const fresh = await readText(await cardFile())
    expect(fresh).toContain('continues from repairs-1.txt')
    expect(fresh).toContain('Repair: After rotation')
    // The entry that caused the move starts the new file, then the next one follows it.
    expect(fresh.length).toBeLessThan(100_000)
    expect((await readLedger(drive, null))?.entries).toBe(2)
  }, 60_000)

  it('handles 500 entries quickly, none lost', async () => {
    const started = Date.now()
    const results = await Promise.all(
      Array.from({ length: 500 }, (_, i) => addToLedger(drive, vault, entry({ title: `Entry ${i}` })))
    )
    expect(results.every((r) => r.card && r.computer)).toBe(true)
    const read = await readLedger(drive, vault)
    expect(read?.entries).toBe(500)
    expect(read?.differs).toBe(false)
    expect(read?.notes).toEqual([])
    // Every entry is synced and read back in two places, so this measures the disk: about 5 s on Linux, 27 to 30 s on
    // GitHub's Windows machines, and over 60 s on a slow one of those. The limit only catches a real slowdown.
    expect(Date.now() - started).toBeLessThan(180_000)
  }, 200_000)
})

describe('two games partitions', () => {
  it('writes only to the first games partition', async () => {
    const second = join(card, 'EEROMS')
    await mkdir(second, { recursive: true })
    const two = cardWith([
      { label: 'EASYROMS', mountPath: games },
      { label: 'EEROMS', mountPath: second }
    ])
    expect(await addToLedger(two, null, entry())).toEqual({ card: true, computer: false })
    await expect(lstat(join(second, 'rk3326-studio'))).rejects.toThrow()
    expect(await readText(await cardFile())).toContain('Repair: Switched emulator')
  })
})

describe('the computer copy', () => {
  it('is created when the vault is missing', async () => {
    const missing = join(root, 'not', 'yet', 'there')
    expect(await addToLedger(drive, missing, entry())).toEqual({ card: true, computer: true })
    expect(await readdirFolder(missing)).toHaveLength(1)
  })

  it('is skipped when there is no vault', async () => {
    expect(await addToLedger(drive, null, entry())).toEqual({ card: true, computer: false })
    const read = await readLedger(drive, null)
    expect(read?.source).toBe('card')
  })

  it('is kept in a folder named after the card and its id', async () => {
    await addToLedger(drive, vault, entry())
    const folders = await readdirFolder(vault)
    expect(folders).toHaveLength(1)
    expect(folders[0]).toMatch(/^SD Card Reader [0-9a-f]{8}$/)
  })

  it('is not mixed up with a different card of the same name', async () => {
    await addToLedger(drive, vault, entry({ title: 'Card one' }))
    const otherCard = join(root, 'card-two')
    const otherGames = join(otherCard, 'EASYROMS')
    await mkdir(otherGames, { recursive: true })
    const other = cardWith([{ label: 'EASYROMS', mountPath: otherGames }], 'disk-other')
    await addToLedger(other, vault, entry({ title: 'Card two' }))
    expect(await readdirFolder(vault)).toHaveLength(2)
    const read = await readLedger(other, vault)
    expect(read?.text).toContain('Card two')
    expect(read?.text).not.toContain('Card one')
  })
})

describe('time zones', () => {
  for (const zone of ['UTC', 'Pacific/Chatham', 'Asia/Kolkata', 'America/Los_Angeles']) {
    it(`formats the time in ${zone} with that zone's offset`, async () => {
      process.env.TZ = zone
      const when = new Date(2026, 6, 4, 9, 30)
      await addToLedger(drive, null, entry({ when }))
      const offset = -when.getTimezoneOffset()
      const sign = offset >= 0 ? '+' : '-'
      const abs = Math.abs(offset)
      const pad = (n: number) => String(n).padStart(2, '0')
      const expected = `[2026-07-04 09:30 ${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}]`
      expect(await readText(await cardFile())).toContain(expected)
    })
  }
})

describe('symlinks', () => {
  it.skipIf(process.platform === 'win32')('does not write through a linked ledger folder', async () => {
    const elsewhere = join(root, 'elsewhere')
    await mkdir(elsewhere)
    await symlink(elsewhere, join(games, 'rk3326-studio'))
    expect(await addToLedger(drive, null, entry())).toEqual({ card: false, computer: false })
    expect(await readdir(elsewhere)).toEqual([])
  })

  it.skipIf(process.platform === 'win32')('does not write through a linked vault', async () => {
    const elsewhere = join(root, 'elsewhere')
    await mkdir(elsewhere)
    await symlink(elsewhere, vault)
    expect(await addToLedger(drive, vault, entry())).toEqual({ card: true, computer: false })
    expect(await readdir(elsewhere)).toEqual([])
  })
})

/* ---- helpers that read the computer copy ---- */

async function readdirFolder(path: string): Promise<string[]> {
  return readdir(path).catch(() => [])
}

async function computerPath(): Promise<string> {
  const folders = await readdirFolder(vault)
  const folder = folders[0]
  if (!folder) throw new Error('no computer copy folder')
  return join(vault, folder, 'repairs.txt')
}

async function computerLedger(): Promise<string | null> {
  const folders = await readdirFolder(vault)
  if (folders.length === 0) return null
  return readText(join(vault, folders[0]!, 'repairs.txt'))
    .then((text) => text.replace(/^\uFEFF/, ''))
    .catch(() => null)
}

describe('names that only look private', () => {
  it('keeps the details of games called Secret or WiFi, and a slash on its own', async () => {
    const { mkdtemp, mkdir, readFile, rm } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const root = await mkdtemp(join(tmpdir(), 'studio-ledger-names-'))
    try {
      await mkdir(join(root, 'games'))
      const drive = {
        id: 'names', name: 'Reader', size: 32e9, bus: 'usb', removable: true, system: false,
        partitions: [{ label: 'EASYROMS', filesystem: 'exFAT', size: 30e9, mountPath: join(root, 'games') }]
      }
      await addToLedger(drive, null, {
        when: new Date(), action: 'repair', title: 'Moved', result: 'done', appVersion: '1',
        items: [
          { name: 'Secret of Evermore (USA).sfc', from: 'nes/Secret of Evermore (USA).sfc', to: 'snes/Secret of Evermore (USA).sfc' },
          { name: 'emulator', from: 'retroarch32 / snes9x2002', to: 'retroarch / snes9x' },
          { name: 'Wi-Fi name', from: 'Blue House', to: 'Red House' }
        ]
      })
      const text = await readFile(join(root, 'games', 'rk3326-studio', 'repairs.txt'), 'utf8')
      expect(text).toContain('from nes/Secret of Evermore (USA).sfc to snes/Secret of Evermore (USA).sfc')
      expect(text).toContain('retroarch32 / snes9x2002')
      expect(text).not.toMatch(/Blue|Red House/)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

describe('a note kept on this computer only', () => {
  it('with onCard false, writes the computer copy and never creates the card ledger', async () => {
    const result = await addToLedger(drive, vault, entry(), { onCard: false })
    expect(result).toEqual({ card: false, computer: true })
    await expect(lstat(await cardFile())).rejects.toThrow()
    const read = await readLedger(drive, vault)
    expect(read).not.toBeNull()
  })
})
