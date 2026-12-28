import { createHash } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readdir, readFile as realReadFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { checkCode, parseCheats, parseCheatsDetailed, readGameCheats, saveGameCheats } from '../src/core/cheats'
import { listChanges, undoChange } from '../src/core/changes'
import type { CheatCode, Drive } from '../src/core/types'

// Faults are injected through this object, so tests can make a write, a rename or an open fail.
const faults = vi.hoisted(() => ({ open: null as string | null, writeFile: null as string | null, rename: null as string | null, readFile: null as string | null }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  const fault = (code: string) => Object.assign(new Error(`injected ${code}`), { code })
  return {
    ...real,
    open: async (...args: Parameters<typeof real.open>) => {
      if (faults.open) throw fault(faults.open)
      const handle = await real.open(...args)
      if (!faults.writeFile) return handle
      return new Proxy(handle, {
        get(target, key) {
          if (key === 'writeFile') return async () => { throw fault(faults.writeFile!) }
          const value = Reflect.get(target, key)
          return typeof value === 'function' ? value.bind(target) : value
        }
      })
    },
    rename: async (from: string, to: string) => {
      if (faults.rename) throw fault(faults.rename)
      return real.rename(from, to)
    },
    readFile: async (...args: Parameters<typeof real.readFile>) => {
      if (faults.readFile) throw fault(faults.readFile)
      return real.readFile(...args)
    }
  }
})

// Tests read files through the real module; the fault above only applies while a test sets it.
const readFile = realReadFile

let card: string
let games: string
let drive: Drive

beforeEach(async () => {
  faults.open = null
  faults.writeFile = null
  faults.rename = null
  faults.readFile = null
  card = await mkdtemp(join(tmpdir(), 'studio-cheats-'))
  games = join(card, 'EASYROMS')
  await mkdir(join(games, 'nes'), { recursive: true })
  await mkdir(join(games, 'snes'), { recursive: true })
  await writeFile(join(games, 'nes', 'Death Race (USA).nes'), 'rom bytes')
  await writeFile(join(games, 'nes', 'Other Game (USA).nes'), 'rom bytes')
  await writeFile(join(games, 'snes', 'Super Adventure Island II (USA, Europe).sfc'), 'rom bytes')
  drive = cardWith([{ label: 'EASYROMS', mountPath: games }])
})

afterEach(async () => {
  faults.open = null
  faults.writeFile = null
  faults.rename = null
  faults.readFile = null
  await rm(card, { recursive: true, force: true })
})

function cardWith(parts: { label: string; mountPath: string }[]): Drive {
  return {
    id: 'test-card',
    name: 'Test card',
    size: 16_000_000_000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: parts.map((p) => ({ label: p.label, filesystem: 'FAT32', size: 16_000_000_000, mountPath: p.mountPath }))
  }
}

const DEATH_RACE = 'nes/Death Race (USA).nes'
const cheatFile = (id = DEATH_RACE) => join(games, 'cheats', ...id.replace(/\.[^.]+$/, '.cht').split('/'))
const sha = (text: string) => createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex')
const code = (description: string, value: string, enabled = false): CheatCode => ({ description, code: value, enabled })

/** Everything on the card except the cheats folder, as a sorted list of paths and sizes. */
async function cardOutsideCheats(): Promise<string[]> {
  const out: string[] = []
  async function walk(dir: string, rel: string) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      // The change log (History) is the one place outside cheats/ that a save writes, so it is checked on its own.
      if (rel === '' && (entry.name === 'cheats' || entry.name === '.rk3326-studio')) continue
      const path = join(dir, entry.name)
      const here = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        out.push(`${here}/`)
        await walk(path, here)
      } else {
        out.push(`${here} ${(await lstat(path)).size}`)
      }
    }
  }
  await walk(games, '')
  return out.sort()
}

describe('reading .cht text', () => {
  const GOOD = [
    '\uFEFFcheats = "2"',
    'rk3326_studio = "1"',
    'cheat0_desc = "Infinite lives"',
    'cheat0_code = "AESILIAA"',
    'cheat0_enable = true',
    'cheat1_enable = "false"',
    'cheat1_code = AESILIAA+GVSILIZL',
    'cheat1_desc = "Two lines"'
  ].join('\r\n')

  it('reads quoted and unquoted values, any order, with a BOM and CRLF', () => {
    expect(parseCheats(GOOD)).toEqual([
      code('Infinite lives', 'AESILIAA', true),
      code('Two lines', 'AESILIAA+GVSILIZL', false)
    ])
  })

  it('reads a file with spaces around the equals sign and trailing spaces', () => {
    expect(parseCheats('cheats=1\ncheat0_desc=  Spaced  \ncheat0_code =  ABCD-EF01  \ncheat0_enable=true  \n')).toEqual([
      code('Spaced', 'ABCD-EF01', true)
    ])
  })

  it('returns null for text that is not a cheat file', () => {
    expect(parseCheats('')).toBeNull()
    expect(parseCheats('hello world')).toBeNull()
    expect(parseCheats('cheat0_code = "ABC"')).toBeNull()
    expect(parseCheats('cheats = "many"')).toBeNull()
    expect(parseCheats('cheats = "99999"')).toBeNull()
    expect(parseCheats(null as unknown as string)).toBeNull()
  })

  it('never throws, whatever it is given', () => {
    for (const text of ['\u0000\u0000', 'cheats = 1\n=\n==', 'cheats = 2000\n', '"'.repeat(5000), 'cheats = 1\ncheat0_code = ' + 'x'.repeat(5000)]) {
      expect(() => parseCheats(text)).not.toThrow()
      expect(() => parseCheatsDetailed(text)).not.toThrow()
    }
  })

  it('keeps out codes that use address, value or handler fields, and counts them', () => {
    const text = [
      'cheats = "4"',
      'cheat0_desc = "Plain"',
      'cheat0_code = "AESILIAA"',
      'cheat1_desc = "Handler"',
      'cheat1_address = "0x1234"',
      'cheat1_value = "5"',
      'cheat1_handler = "1"',
      'cheat2_desc = "No code"',
      'cheat3_desc = "Empty"',
      'cheat3_code = ""'
    ].join('\n')
    expect(parseCheatsDetailed(text)).toEqual({ codes: [code('Plain', 'AESILIAA')], unsupported: 3 })
  })

  it('cuts a description to 300 characters and counts a code over 4,000 characters as unsupported', () => {
    const text = `cheats = "2"\ncheat0_desc = "${'d'.repeat(400)}"\ncheat0_code = "AAAA"\ncheat1_code = "${'c'.repeat(4001)}"\n`
    const parsed = parseCheatsDetailed(text)!
    expect(parsed.codes[0]!.description).toHaveLength(300)
    expect(parsed.codes).toHaveLength(1)
    expect(parsed.unsupported).toBe(1)
  })

  it('returns null for a file over 1 MB', () => {
    const big = `cheats = "1"\ncheat0_code = "AAAA"\n# ${'x'.repeat(1024 * 1024)}`
    expect(parseCheats(big)).toBeNull()
  })
})

describe('writing and reading back', () => {
  it('round-trips codes through write and parse', async () => {
    const codes = [code('Infinite lives', 'AESILIAA', true), code('Cheat with spaces', 'NNSILIZU+NNSIGIAE', false)]
    const saved = await saveGameCheats(drive, DEATH_RACE, codes, null)
    expect(saved.status).toBe('saved')
    expect(parseCheats(await readFile(cheatFile(), 'utf8'))).toEqual(codes)

    const read = await readGameCheats(drive, DEATH_RACE)
    expect(read).toMatchObject({ gameId: DEATH_RACE, codes, locked: false, file: 'cheats/nes/Death Race (USA).cht' })
    expect(read!.version).toBe(sha(await readFile(cheatFile(), 'utf8')))
  })

  it('quotes every value and writes the marker, which RetroArch ignores', async () => {
    await saveGameCheats(drive, DEATH_RACE, [code('One', 'AESILIAA', true)], null)
    const text = await readFile(cheatFile(), 'utf8')
    expect(text).toContain('cheats = "1"')
    expect(text).toContain('rk3326_studio = "1"')
    expect(text).toContain('cheat0_desc = "One"')
    expect(text).toContain('cheat0_code = "AESILIAA"')
    expect(text).toContain('cheat0_enable = "true"')
    expect(text.split('\n').filter((l) => l.includes('='))).toHaveLength(5)
  })

  it('removes quotes, new lines and control characters from values', async () => {
    const dirty = 'He said "hi"\r\nthen\u0007 left\u0000'
    await saveGameCheats(drive, DEATH_RACE, [code(dirty, 'AESILIAA')], null)
    const text = await readFile(cheatFile(), 'utf8')
    expect(text).toContain('cheat0_desc = "He said hithen left"')
    expect(parseCheats(text)).toEqual([code('He said hithen left', 'AESILIAA')])
  })

  it('removing every code writes a valid file with cheats = "0" and keeps the file', async () => {
    await saveGameCheats(drive, DEATH_RACE, [code('One', 'AESILIAA')], null)
    const first = await readGameCheats(drive, DEATH_RACE)
    const outcome = await saveGameCheats(drive, DEATH_RACE, [], first!.version)
    expect(outcome.status).toBe('saved')
    const text = await readFile(cheatFile(), 'utf8')
    expect(text).toContain('cheats = "0"')
    expect(text).toContain('rk3326_studio = "1"')
    expect(parseCheats(text)).toEqual([])
  })

  it('shows locked file codes but never writes over the file', async () => {
    const foreign = 'cheats = "1"\ncheat0_desc = "Theirs"\ncheat0_code = "AESILIAA"\ncheat0_enable = "false"\n'
    await mkdir(join(games, 'cheats', 'nes'), { recursive: true })
    await writeFile(cheatFile(), foreign)
    const read = await readGameCheats(drive, DEATH_RACE)
    expect(read).toMatchObject({ locked: true, codes: [code('Theirs', 'AESILIAA')] })
    expect(read!.version).toBe(sha(foreign))
    expect(await saveGameCheats(drive, DEATH_RACE, [code('Mine', 'NNSILIZU')], read!.version)).toEqual({ status: 'locked' })
    expect(await readFile(cheatFile(), 'utf8')).toBe(foreign)
  })

  it('treats a file with an unsupported code as locked, and keeps the codes it can show', async () => {
    const text = 'cheats = "2"\nrk3326_studio = "1"\ncheat0_code = "AESILIAA"\ncheat1_address = "0x10"\ncheat1_value = "1"\n'
    await mkdir(join(games, 'cheats', 'nes'), { recursive: true })
    await writeFile(cheatFile(), text)
    const read = await readGameCheats(drive, DEATH_RACE)
    expect(read).toMatchObject({ locked: true, codes: [code('', 'AESILIAA')] })
    expect(await saveGameCheats(drive, DEATH_RACE, [], read!.version)).toEqual({ status: 'locked' })
    expect(await readFile(cheatFile(), 'utf8')).toBe(text)
  })

  it('a file that cannot be parsed is locked with no codes', async () => {
    await mkdir(join(games, 'cheats', 'nes'), { recursive: true })
    await writeFile(cheatFile(), 'this is not a cheat file')
    const read = await readGameCheats(drive, DEATH_RACE)
    expect(read).toMatchObject({ locked: true, codes: [] })
  })

  it('a file over 1 MB is locked and not read', async () => {
    await mkdir(join(games, 'cheats', 'nes'), { recursive: true })
    await writeFile(cheatFile(), 'cheats = "1"\n' + 'x'.repeat(1024 * 1024 + 10))
    expect(await readGameCheats(drive, DEATH_RACE)).toMatchObject({ locked: true, codes: [], version: null })
  })
})

describe('the version check', () => {
  it('says "changed" when the file on the card is different from the one that was read', async () => {
    await saveGameCheats(drive, DEATH_RACE, [code('One', 'AESILIAA')], null)
    const read = await readGameCheats(drive, DEATH_RACE)
    await saveGameCheats(drive, DEATH_RACE, [code('Two', 'NNSILIZU')], read!.version)
    expect(await saveGameCheats(drive, DEATH_RACE, [code('Three', 'GVSILIZL')], read!.version)).toEqual({ status: 'changed' })
  })

  it('says "changed" when a file appears after the read found none', async () => {
    const read = await readGameCheats(drive, DEATH_RACE)
    expect(read!.version).toBeNull()
    await mkdir(join(games, 'cheats', 'nes'), { recursive: true })
    await writeFile(cheatFile(), 'cheats = "0"\nrk3326_studio = "1"\n')
    expect(await saveGameCheats(drive, DEATH_RACE, [code('Mine', 'AESILIAA')], null)).toEqual({ status: 'changed' })
  })

  it('says "changed" when the file is removed after the read', async () => {
    await saveGameCheats(drive, DEATH_RACE, [code('One', 'AESILIAA')], null)
    const read = await readGameCheats(drive, DEATH_RACE)
    await rm(cheatFile())
    expect(await saveGameCheats(drive, DEATH_RACE, [], read!.version)).toEqual({ status: 'changed' })
  })

  it('refuses a version that is not a SHA-256 value', async () => {
    expect(await saveGameCheats(drive, DEATH_RACE, [], 'not-a-version')).toEqual({ status: 'failed', reason: 'invalid' })
  })
})

describe('validation before writing', () => {
  it.each([
    ['an empty code', [code('x', '   ')]],
    ['a code with a quote', [code('x', 'AA"BB')]],
    ['a code with a control character', [code('x', 'AA\nBB')]],
    ['a code over 4,000 characters', [code('x', 'A'.repeat(4001))]],
    ['a description over 300 characters', [code('d'.repeat(301), 'AAAA')]],
    ['a non-boolean enable flag', [{ description: 'x', code: 'AAAA', enabled: 'yes' } as unknown as CheatCode]],
    ['more than 2,000 codes', Array.from({ length: 2001 }, (_, i) => code(`c${i}`, 'AAAA'))]
  ])('refuses %s', async (_name, codes) => {
    expect(await saveGameCheats(drive, DEATH_RACE, codes, null)).toEqual({ status: 'failed', reason: 'invalid' })
    await expect(readFile(cheatFile(), 'utf8')).rejects.toThrow()
  })

  it('refuses codes that are not an array', async () => {
    expect(await saveGameCheats(drive, DEATH_RACE, 'AAAA' as unknown as CheatCode[], null)).toEqual({ status: 'failed', reason: 'invalid' })
  })
})

describe('which game and which card', () => {
  it('returns null for an unknown game id, and does not save', async () => {
    expect(await readGameCheats(drive, 'nes/Missing (USA).nes')).toBeNull()
    expect(await saveGameCheats(drive, 'nes/Missing (USA).nes', [code('x', 'AAAA')], null)).toEqual({ status: 'failed', reason: 'other' })
  })

  it('returns null for a console without a cheat index', async () => {
    await mkdir(join(games, 'amiga'), { recursive: true })
    await writeFile(join(games, 'amiga', 'Game (USA).adf'), 'x')
    expect(await readGameCheats(drive, 'amiga/Game (USA).adf')).toBeNull()
  })

  it('returns null for a drive that is not a card', async () => {
    const system = { ...drive, system: true }
    expect(await readGameCheats(system, DEATH_RACE)).toBeNull()
    expect(await saveGameCheats(system, DEATH_RACE, [], null)).toEqual({ status: 'failed', reason: 'other' })
  })

  it('finds the game in the second games partition by its label', async () => {
    const second = join(card, 'EEROMS')
    await mkdir(join(second, 'gba'), { recursive: true })
    await writeFile(join(second, 'gba', 'Other Game (USA).gba'), 'x')
    const twoCards: Drive = cardWith([
      { label: 'EASYROMS', mountPath: games },
      { label: 'EEROMS', mountPath: second }
    ])
    const id = 'EEROMS/gba/Other Game (USA).gba'
    expect(await saveGameCheats(twoCards, id, [code('Second card', '8300089C+0000')], null)).toMatchObject({ status: 'saved' })
    expect(await readFile(join(second, 'cheats', 'gba', 'Other Game (USA).cht'), 'utf8')).toContain('Second card')
    expect(await readGameCheats(twoCards, id)).toMatchObject({ codes: [code('Second card', '8300089C+0000')] })
    // The first card is untouched, and its ids carry its label too.
    expect((await readGameCheats(twoCards, `EASYROMS/${DEATH_RACE}`))!.codes).toEqual([])
    expect(await readGameCheats(twoCards, DEATH_RACE)).toBeNull()
  })

  it('changes only the cheats folder on the card', async () => {
    const before = await cardOutsideCheats()
    await saveGameCheats(drive, DEATH_RACE, [code('One', 'AESILIAA', true)], null)
    expect(await cardOutsideCheats()).toEqual(before)
    await saveGameCheats(drive, DEATH_RACE, [], (await readGameCheats(drive, DEATH_RACE))!.version)
    expect(await cardOutsideCheats()).toEqual(before)
    expect(await listChanges(drive)).toHaveLength(2)
  })

  it('leaves no temporary file behind after a save', async () => {
    await saveGameCheats(drive, DEATH_RACE, [code('One', 'AESILIAA')], null)
    expect((await readdir(join(games, 'cheats', 'nes'))).sort()).toEqual(['Death Race (USA).cht'])
  })

  it('a symlinked cheats folder is never followed', async () => {
    const elsewhere = join(card, 'elsewhere')
    await mkdir(elsewhere)
    try {
      await symlink(elsewhere, join(games, 'cheats'), 'dir')
    } catch {
      return // Creating links needs rights this system may not give.
    }
    expect(await saveGameCheats(drive, DEATH_RACE, [code('One', 'AESILIAA')], null)).toEqual({ status: 'failed', reason: 'other' })
    expect(await readdir(elsewhere)).toEqual([])
    expect(await readGameCheats(drive, DEATH_RACE)).toMatchObject({ locked: true, codes: [] })
  })

  it('a symlinked cheat file is never written, and is shown as locked', async () => {
    const target = join(card, 'target.cht')
    await writeFile(target, 'cheats = "0"\nrk3326_studio = "1"\n')
    await mkdir(join(games, 'cheats', 'nes'), { recursive: true })
    try {
      await symlink(target, cheatFile(), 'file')
    } catch {
      return
    }
    expect(await readGameCheats(drive, DEATH_RACE)).toMatchObject({ locked: true, codes: [], version: null })
    expect(await saveGameCheats(drive, DEATH_RACE, [code('One', 'AESILIAA')], null)).toEqual({ status: 'locked' })
    expect(await readFile(target, 'utf8')).toBe('cheats = "0"\nrk3326_studio = "1"\n')
  })
})

describe('failures during a save', () => {
  it('a failure between write and rename leaves the old file whole and removes the temporary file', async () => {
    await saveGameCheats(drive, DEATH_RACE, [code('Old', 'AESILIAA', true)], null)
    const old = await readFile(cheatFile(), 'utf8')
    const read = await readGameCheats(drive, DEATH_RACE)
    faults.rename = 'EIO'
    const outcome = await saveGameCheats(drive, DEATH_RACE, [code('New', 'NNSILIZU')], read!.version)
    faults.rename = null
  faults.readFile = null
    expect(outcome).toEqual({ status: 'failed', reason: 'other' })
    expect(await readFile(cheatFile(), 'utf8')).toBe(old)
    expect((await readdir(join(games, 'cheats', 'nes'))).sort()).toEqual(['Death Race (USA).cht'])
  })

  it('a rename that fails for another reason is "other", and the old file is kept', async () => {
    await saveGameCheats(drive, DEATH_RACE, [code('Old', 'AESILIAA')], null)
    const old = await readFile(cheatFile(), 'utf8')
    const read = await readGameCheats(drive, DEATH_RACE)
    faults.rename = 'EPERM'
    expect(await saveGameCheats(drive, DEATH_RACE, [code('New', 'NNSILIZU')], read!.version)).toEqual({ status: 'failed', reason: 'other' })
    faults.rename = null
  faults.readFile = null
    expect(await readFile(cheatFile(), 'utf8')).toBe(old)
  })

  it('a full card (ENOSPC) says card-full and writes nothing', async () => {
    faults.writeFile = 'ENOSPC'
    expect(await saveGameCheats(drive, DEATH_RACE, [code('One', 'AESILIAA')], null)).toEqual({ status: 'failed', reason: 'card-full' })
    faults.writeFile = null
    await expect(readFile(cheatFile(), 'utf8')).rejects.toThrow()
    // Folders this save made are removed again, and nothing is left behind.
    await expect(readdir(join(games, 'cheats'))).rejects.toThrow()
  })

  it('a write error while the card is still there is "other", not "card-removed"', async () => {
    faults.open = 'ENOENT'
    expect(await saveGameCheats(drive, DEATH_RACE, [code('One', 'AESILIAA')], null)).toEqual({ status: 'failed', reason: 'other' })
    faults.open = 'EIO'
    expect(await saveGameCheats(drive, DEATH_RACE, [code('One', 'AESILIAA')], null)).toEqual({ status: 'failed', reason: 'other' })
    faults.open = null
    expect(await readdir(games)).not.toContain('cheats')
  })

})

describe('lists from the public collection', () => {
  it('readGameCheats gives the matching lists with their URLs', async () => {
    const read = await readGameCheats(drive, DEATH_RACE)
    expect(read!.lists.length).toBeGreaterThan(0)
    expect(read!.lists[0]).toMatchObject({ name: 'Death Race (USA) (Game Genie)', device: 'Game Genie', exact: true })
    expect(read!.lists[0]!.url).toMatch(/^https:\/\/raw\.githubusercontent\.com\/libretro\/libretro-database\/[0-9a-f]{40}\/cht\//)
  })
})

describe('checkCode', () => {
  const ok = (consoleFolder: string, typed: string) => {
    const result = checkCode(consoleFolder, typed)
    if (!result.ok) throw new Error(`expected ${typed} to pass: ${result.problem}`)
    return result.code
  }
  const bad = (consoleFolder: string, typed: string) => {
    const result = checkCode(consoleFolder, typed)
    if (result.ok) throw new Error(`expected ${typed} to fail`)
    expect(result.problem).toMatch(/[.!]$/)
    return result.problem
  }

  it('NES: 6 or 8 letters from the Game Genie alphabet, or address:value', () => {
    expect(ok('nes', 'aesiliaa')).toBe('AESILIAA')
    expect(ok('nes', 'AESILI')).toBe('AESILI')
    expect(ok('nes', 'aesiliaa + gvsilizl')).toBe('AESILIAA+GVSILIZL')
    expect(ok('nes', 'AESILIAA,GVSILIZL')).toBe('AESILIAA+GVSILIZL')
    expect(ok('famicom', '8000:01')).toBe('8000:01')
    expect(ok('nes', 'C5A1?3F:2D')).toBe('C5A1?3F:2D')
    bad('nes', 'AESIL')
    bad('nes', 'AESILIAAA')
    bad('nes', 'BESILIAA')
    bad('nes', '8000:1')
    bad('nes', 'hello')
  })

  it('SNES: Game Genie XXXX-XXXX, or Action Replay 8 hex digits', () => {
    expect(ok('snes', 'c29b-ef0f')).toBe('C29B-EF0F')
    expect(ok('snes', '80a5ed01')).toBe('80A5ED01')
    expect(ok('sfc', 'C9B7-4FD7+C9B7-44A7')).toBe('C9B7-4FD7+C9B7-44A7')
    bad('snes', 'C29B EF0F')
    bad('snes', '7E0ABC??')
    bad('snes', '80A5ED0')
    bad('snes', '80A5ED01A')
    bad('snes', 'G0A5ED01')
  })

  it('Genesis: Game Genie XXXX-XXXX from the allowed letters and digits, or AAAAAA:VVVV', () => {
    expect(ok('genesis', 'abcd-efgh')).toBe('ABCD-EFGH')
    expect(ok('genesis', 'ABCD2345')).toBe('ABCD-2345')
    expect(ok('megadrive', 'FFEF5B:0003')).toBe('FFEF5B:0003')
    expect(ok('genesis', 'ffef5b:00ff')).toBe('FFEF5B:00FF')
    bad('genesis', 'ABIO-EFGH')
    bad('genesis', 'ABCD-EFGQ')
    bad('genesis', 'FFEF5B:XX')
    bad('genesis', 'FFEF5B0003')
  })

  it('Master System and Game Gear: XXX-XXX, XXX-XXX-XXX, or Action Replay 8 hex digits', () => {
    expect(ok('gamegear', '00b-b19-f79')).toBe('00B-B19-F79')
    expect(ok('mastersystem', '00B-B19')).toBe('00B-B19')
    expect(ok('gamegear', '00d39c09')).toBe('00D3-9C09')
    expect(ok('gamegear', '00D3-9C09+00D0-A203')).toBe('00D3-9C09+00D0-A203')
    bad('gamegear', '00B-B1')
    bad('mastersystem', '00B-G19-F79')
    bad('gamegear', '00DC-C40?')
  })

  it('Game Boy: GameShark 8 hex digits, or Game Genie XXX-XXX and XXX-XXX-XXX', () => {
    expect(ok('gb', '01043dd1')).toBe('01043DD1')
    expect(ok('gbc', '9109c9c8+9109d1c8')).toBe('9109C9C8+9109D1C8')
    expect(ok('gb', '1ec86b')).toBe('1EC-86B')
    expect(ok('gb', 'fa4-27d-4c1')).toBe('FA4-27D-4C1')
    bad('gb', '1EC-86')
    bad('gb', '01043DD')
  })

  it('Game Boy Advance: 8+4, 8+8 pairs, or 12 or 16 hex digits together', () => {
    expect(ok('gba', '83001cd0+ffff')).toBe('83001CD0+FFFF')
    expect(ok('gba', '00000000 0002 10000ae0 0007')).toBe('00000000+0002+10000AE0+0007')
    expect(ok('gba', '8300089c+0000+8300089e+0000')).toBe('8300089C+0000+8300089E+0000')
    expect(ok('gba', '830010AB0000')).toBe('830010AB+0000')
    expect(ok('gba', '830010AB12345678')).toBe('830010AB+12345678')
    bad('gba', '83001CD0')
    bad('gba', '83001CD0+FFFF+83001CD2')
    bad('gba', '830010AB00')
  })

  it('PlayStation: 8+4 hex pairs joined with +', () => {
    expect(ok('psx', '8008d8fc+0009')).toBe('8008D8FC+0009')
    expect(ok('psx', '8008DA5A+FFFF+8008DA58+FFFF')).toBe('8008DA5A+FFFF+8008DA58+FFFF')
    bad('psx', '8008D8FC+??')
    bad('psx', '$85B2E3A3CECD')
    bad('psx', '8008D8FC')
  })

  it('Nintendo 64: 8 hex address and 4 hex value pairs', () => {
    expect(ok('n64', '811de9a0 0400')).toBe('811DE9A0 0400')
    expect(ok('n64', 'D00489E1 0020;801DDC55 0001')).toBe('D00489E1 0020+801DDC55 0001')
    bad('n64', '811DE9A0')
    bad('n64', '811DE9A0 04000')
  })

  it('other consoles: groups of hex digits joined with +', () => {
    expect(ok('saturn', '16045974+00a0')).toBe('16045974+00A0')
    expect(ok('dreamcast', '1f00d2 3f')).toBe('1F00D2+3F')
    bad('saturn', '1604597G+00a0')
    bad('saturn', '16045974+00G0')
    bad('saturn', '1')
  })

  it('accepts lower case, spaces, dashes, several lines and separators, and never changes a letter', () => {
    expect(ok('nes', 'aesiliaa\n')).toBe('AESILIAA')
    bad('nes', 'aesi\nliaa')
    expect(ok('gba', '83001cd0\n+ffff')).toBe('83001CD0+FFFF')
    expect(ok('gb', '  1ec-86b  ')).toBe('1EC-86B')
  })

  it('refuses an empty or missing code with a plain sentence', () => {
    expect(bad('nes', '')).toMatch(/AESILIAA/)
    expect(bad('gb', '   ')).toMatch(/01043DD1/)
    expect(checkCode('nes', undefined as unknown as string).ok).toBe(false)
    expect(checkCode('nes', 'A'.repeat(25000)).ok).toBe(false)
  })
})

describe('address and value codes', () => {
  it('accepts the short Genesis and PC Engine forms the public collection uses', () => {
    expect(checkCode('genesis', 'fffe13:04')).toEqual({ ok: true, code: 'FFFE13:04' })
    expect(checkCode('pcengine', 'f8206e:09, F8206F:01')).toEqual({ ok: true, code: 'F8206E:09+F8206F:01' })
    expect(checkCode('pcengine', 'F8206E').ok).toBe(false)
    expect(checkCode('genesis', 'FFFE13:??').ok).toBe(false)
  })
})

describe('a game with no cheat file', () => {
  it('says so: no version, no codes, not locked, and the file it would be made at', async () => {
    expect(await readGameCheats(drive, DEATH_RACE)).toEqual({
      gameId: DEATH_RACE,
      codes: [],
      version: null,
      locked: false,
      file: 'cheats/nes/Death Race (USA).cht',
      lists: expect.any(Array)
    })
  })

  it('is not called unreadable', async () => {
    expect(await readGameCheats(drive, DEATH_RACE)).not.toHaveProperty('unreadable', true)
  })
})

describe('a cheat file that is there but cannot be read', () => {
  it('is shown as unreadable and locked, never as missing or empty', async () => {
    await saveGameCheats(drive, DEATH_RACE, [code('One', 'AESILIAA')], null)
    faults.readFile = 'EACCES'
    const read = await readGameCheats(drive, DEATH_RACE)
    faults.readFile = null
    expect(read).toMatchObject({ gameId: DEATH_RACE, codes: [], version: null, locked: true, unreadable: true })
  })

  it('a folder where the cheat file should be is locked, not missing', async () => {
    await mkdir(cheatFile(), { recursive: true })
    expect(await readGameCheats(drive, DEATH_RACE)).toMatchObject({ locked: true, codes: [], version: null })
    expect(await saveGameCheats(drive, DEATH_RACE, [code('One', 'AESILIAA')], null)).toEqual({ status: 'locked' })
  })

  it('a save is refused, and the card is left as it was, when the file cannot be read', async () => {
    await saveGameCheats(drive, DEATH_RACE, [code('One', 'AESILIAA')], null)
    const before = await readFile(cheatFile(), 'utf8')
    const read = await readGameCheats(drive, DEATH_RACE)
    faults.readFile = 'EACCES'
    const outcome = await saveGameCheats(drive, DEATH_RACE, [code('Two', 'NNSILIZU')], read!.version)
    faults.readFile = null
    expect(outcome).toEqual({ status: 'failed', reason: 'other' })
    expect(await readFile(cheatFile(), 'utf8')).toBe(before)
  })
})

describe('undo of a cheat save', () => {
  it('puts back the exact old file', async () => {
    await saveGameCheats(drive, DEATH_RACE, [code('Old', 'AESILIAA', true)], null)
    const original = await readFile(cheatFile())
    const read = await readGameCheats(drive, DEATH_RACE)
    expect(await saveGameCheats(drive, DEATH_RACE, [code('New', 'NNSILIZU', true)], read!.version)).toMatchObject({ status: 'saved' })
    const change = (await listChanges(drive))[0]!
    expect(change.title).toBe('Saved cheats for Death Race (USA)')
    expect(await undoChange(drive, change.id)).toEqual({ status: 'done', files: 1 })
    expect((await readFile(cheatFile())).equals(original)).toBe(true)
  })

  it('removes a new cheat file that is unchanged since it was saved', async () => {
    expect(await saveGameCheats(drive, DEATH_RACE, [code('One', 'AESILIAA')], null)).toMatchObject({ status: 'saved' })
    const change = (await listChanges(drive))[0]!
    expect(await undoChange(drive, change.id)).toEqual({ status: 'done', files: 1 })
    await expect(readFile(cheatFile())).rejects.toThrow()
  })

  it('leaves a new cheat file alone when it was edited after the save, and says so', async () => {
    await saveGameCheats(drive, DEATH_RACE, [code('One', 'AESILIAA')], null)
    const change = (await listChanges(drive))[0]!
    await writeFile(cheatFile(), 'edited by hand')
    const outcome = await undoChange(drive, change.id)
    expect(outcome).toMatchObject({ status: 'partial', left: [{ path: 'cheats/nes/Death Race (USA).cht' }] })
    expect(await readFile(cheatFile(), 'utf8')).toBe('edited by hand')
  })
})
