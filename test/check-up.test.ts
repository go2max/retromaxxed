import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createBackup } from '../src/core/backup'
import { CardRemovedError, runCheckUp, type CheckUpResult, type CheckUpDeps } from '../src/core/check-up'
import { HANDHELD_CHECKS, GENUINE_NOTE } from '../src/core/check-up-types'
import { readTicks, reportText } from '../src/core/check-up'
import { makeDtb, makeSampleCard } from '../src/core/sample'
import { listGamesIn } from '../src/core/listing'
import { tool } from '../src/main/tools/check-up'
import type { ToolContext } from '../src/core/tool-types'
import type { Drive } from '../src/core/types'

let folder: string
let vault: string
let card: Drive

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'studio-checkup-'))
  vault = join(folder, 'vault')
  await mkdir(vault)
  card = await makeSampleCard(join(folder, 'card'))
  card = { ...card, name: 'SERIAL-7F3A-KINGSTON' }
})
afterEach(() => rm(folder, { recursive: true, force: true }))

function run(drive: Drive = card, deps: CheckUpDeps = {}, signal = new AbortController().signal) {
  return runCheckUp({ drive, vault, signal, progress: () => {} }, deps)
}

const find = (result: CheckUpResult, id: string) => {
  const found = result.steps.find((s) => s.id === id)
  if (!found) throw new Error(`no step ${id}`)
  return found
}

async function snapshot(root: string): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  async function walk(dir: string) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      const info = await stat(path)
      out.set(path.slice(root.length), `${info.size}:${info.mtimeMs}:${entry.isDirectory() ? 'd' : 'f'}`)
      if (entry.isDirectory()) await walk(path)
    }
  }
  await walk(root)
  return out
}

describe('card check-up on a supported card', () => {
  it('gives a step for every item, in order, with the backup first', async () => {
    const result = await run()
    expect(result.steps.map((s) => s.id)).toEqual([
      'backup',
      'chip',
      'board',
      'screen',
      'system',
      'version',
      'partitions',
      'games',
      'saves',
      'free-space',
      'speed-test',
      'erase-test',
      'image'
    ])
    expect(result.warning).toBeNull()
  })

  it('reads chip, partitions, games and saves as Fine on the sample card', async () => {
    const result = await run()
    expect(find(result, 'chip')).toMatchObject({ verdict: 'fine' })
    expect(find(result, 'partitions')).toMatchObject({ verdict: 'fine' })
    expect(find(result, 'games')).toMatchObject({ verdict: 'fine' })
    expect(find(result, 'games').sentence).toMatch(/^\d+ games in \d+ consoles\.$/)
    expect(find(result, 'saves')).toMatchObject({ verdict: 'fine' })
    expect(find(result, 'system')).toMatchObject({ verdict: 'fine' })
  })

  it('shows the screen as Fine only when the start-up sequence is one we know', async () => {
    expect(find(await run(), 'screen').verdict).toBe('fine')

    const boot = card.partitions.find((p) => p.label === 'BOOT')!.mountPath!
    await writeFile(
      join(boot, 'rk3326-r35s-linux.dtb'),
      makeDtb('Sample RK3326 handheld', ['sample,handheld', 'rockchip,rk3326'], { panelInit: Buffer.from('not a known screen\0') })
    )
    expect(find(await run(), 'screen').verdict).toBe('unknown')
  })

  it('marks what is not available yet, and the two card tests that run separately', async () => {
    const result = await run()
    for (const id of ['version', 'image']) {
      expect(find(result, id).verdict).toBe('later')
    }
    for (const id of ['speed-test', 'erase-test']) {
      expect(find(result, id)).toMatchObject({ verdict: 'separate', sentence: expect.stringContaining('on the Tools tab') })
    }
  })

  it('shows a failed backup first and says what to do', async () => {
    const result = await run()
    const backup = find(result, 'backup')
    expect(backup.verdict).toBe('look')
    expect(backup.action).toMatch(/Backup tab/)
  })

  it('never takes a good backup as proof that this card has one', async () => {
    const outcome = await createBackup(card, vault)
    expect(outcome.status).toBe('complete')
    const result = await run()
    expect(find(result, 'backup')).toMatchObject({ verdict: 'look', sentence: expect.stringMatching(/files match.*can't tell which card/) })
  })

  it('shows an incomplete backup as a problem', async () => {
    await writeFile(join(vault, '2026-12-01 10-00 (1) incomplete.zip'), 'not a zip')
    const result = await run()
    expect(find(result, 'backup')).toMatchObject({ verdict: 'look' })
  })

  it('leaves the card exactly as it was', async () => {
    const root = card.partitions.find((p) => p.label === 'EASYROMS')!.mountPath!
    const bootRoot = card.partitions.find((p) => p.label === 'BOOT')!.mountPath!
    const before = { games: await snapshot(root), boot: await snapshot(bootRoot) }
    await run()
    expect({ games: await snapshot(root), boot: await snapshot(bootRoot) }).toEqual(before)
  })
})

describe('an empty card', () => {
  it('gives Look at this for partitions and Unknown for what cannot be read', async () => {
    const drive: Drive = { ...card, partitions: [], name: 'EMPTY' }
    const result = await run(drive)
    expect(find(result, 'partitions').verdict).toBe('look')
    expect(find(result, 'chip').verdict).toBe('unknown')
    expect(find(result, 'games').verdict).toBe('unknown')
    expect(find(result, 'saves').verdict).toBe('unknown')
    expect(find(result, 'free-space').verdict).toBe('unknown')
    expect(result.steps.some((s) => s.verdict === 'fine' && s.id !== 'backup' && s.id !== 'system')).toBe(false)
  })
})

describe('a card for another chip', () => {
  it('shows a clear warning at the top and no suggestion to write a system', async () => {
    const boot = card.partitions.find((p) => p.label === 'BOOT')!.mountPath!
    await writeFile(join(boot, 'rk3326-r35s-linux.dtb'), makeDtb('Other board', ['rockchip,rk3566']))
    const result = await run()
    expect(result.warning).toMatch(/not an RK3326 handheld\. Do not write a system to this card\./)
    expect(find(result, 'chip')).toMatchObject({ verdict: 'look' })
    const text = reportText(result, { ticks: {}, now: new Date('2026-12-27T10:00:00Z') })
    expect(text.split('\n')[3]).toMatch(/not an RK3326 handheld/)
    // "Do not write a system to this card" is the warning itself, so only other suggestions are checked.
    const suggestions = result.steps.map((s) => s.action ?? '').filter((a) => !/^Do not/.test(a))
    expect(suggestions.join('\n')).not.toMatch(/flash|install|write|image/i)
  })
})

describe('a missing partition', () => {
  it('gives Look at this when the games partition is not there', async () => {
    const drive: Drive = { ...card, partitions: card.partitions.filter((p) => p.label !== 'EASYROMS') }
    const result = await run(drive)
    const partitions = find(result, 'partitions')
    expect(partitions.verdict).toBe('look')
    expect(partitions.sentence).toMatch(/games \(EASYROMS\) partition was found/)
    expect(find(result, 'games').verdict).toBe('unknown')
  })

  it('gives Unknown when a required partition is there but cannot be opened here', async () => {
    const drive: Drive = {
      ...card,
      partitions: card.partitions.map((p) => (p.label === 'EASYROMS' ? { ...p, mountPath: null } : p))
    }
    const result = await run(drive)
    expect(find(result, 'partitions').verdict).toBe('unknown')
    expect(find(result, 'games').verdict).toBe('unknown')
    expect(find(result, 'chip').verdict).toBe('fine')
  })
})

describe('an unreadable part', () => {
  it('gives Unknown for the games steps and lets the rest continue', async () => {
    const result = await run(card, {
      listGames: async () => {
        throw new Error('injected failure')
      }
    })
    expect(find(result, 'games').verdict).toBe('unknown')
    expect(find(result, 'saves').verdict).toBe('unknown')
    expect(find(result, 'chip').verdict).toBe('fine')
    expect(find(result, 'free-space').verdict).not.toBe('later')
  })

  it('gives Unknown for the hardware steps when the start-up files cannot be read', async () => {
    const result = await run(card, {
      readBoot: async () => {
        throw new Error('injected failure')
      }
    })
    for (const id of ['chip', 'board', 'screen']) expect(find(result, id).verdict).toBe('unknown')
    expect(find(result, 'games').verdict).toBe('fine')
  })

  it('reports a games listing with unreadable folders as Unknown, not Fine', async () => {
    const result = await run(card, {
      listGames: async (root) => {
        const listing = await listGamesIn(root, { titles: false })
        return { ...listing, notes: ["A game folder couldn't be read."] }
      }
    })
    expect(find(result, 'games').verdict).toBe('unknown')
  })
})

describe('a card pulled out while it is read', () => {
  it('fails with an error instead of giving a report', async () => {
    const boot = card.partitions.find((p) => p.label === 'BOOT')!.mountPath!
    await expect(
      run(card, {
        readBoot: async () => {
          await rm(boot, { recursive: true, force: true })
          throw new Error('gone')
        }
      })
    ).rejects.toBeInstanceOf(CardRemovedError)
  })
})

describe('cancel', () => {
  it('stops before the first step when the person has already pressed Cancel', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(run(card, {}, controller.signal)).rejects.toThrow()
  })
})

describe('the saved report', () => {
  it('holds every step, the ticks and the note, and nothing that identifies the computer or the card', async () => {
    const result = await run()
    const ticks = { A: true, Charging: true, 'Left stick': false }
    const text = reportText(result, { ticks, now: new Date('2026-12-27T10:00:00Z') })

    for (const word of ['Fine', 'Look at this', 'Not available yet']) {
      expect(text).toContain(word)
    }
    expect(text).toContain(GENUINE_NOTE)
    expect(text).toContain('[x] A')
    expect(text).toContain('[x] Charging')
    expect(text).toContain('[ ] Left stick')
    expect(text).toContain(`(2 of ${HANDHELD_CHECKS.length} ticked)`)

    // Nothing that names the computer, the card or a file.
    expect(text).not.toContain(folder)
    expect(text).not.toContain(vault)
    expect(text).not.toContain('SERIAL-7F3A-KINGSTON')
    expect(text).not.toMatch(/[\\/]/)
    expect(text).not.toMatch(/sample game/i)
    expect(text).not.toMatch(/starlight racer/i)
    expect(text).not.toMatch(/\.(srm|state|zip|gba|sfc|bin|dtb)\b/i)
  })

  it('uses the word Unknown, never Fine, for what could not be read', async () => {
    const drive: Drive = { ...card, partitions: [], name: 'EMPTY' }
    const text = reportText(await run(drive), { ticks: {}, now: new Date('2026-12-27T10:00:00Z') })
    expect(text).toContain('Unknown')
  })

  it('accepts only known tick names with true or false', () => {
    expect(readTicks({ A: true, Start: false })).toEqual({ A: true, Start: false })
    expect(readTicks(undefined)).toEqual({})
    expect(() => readTicks({ Turbo: true })).toThrow()
    expect(() => readTicks({ A: 'yes' })).toThrow()
    expect(() => readTicks(['A'])).toThrow()
    expect(() => readTicks(null)).toThrow()
  })
})

describe('the save action', () => {
  function context(askSave: () => Promise<string | null>): ToolContext {
    return {
      drive: card,
      vault,
      signal: new AbortController().signal,
      progress: () => {},
      askSave,
      askOpen: async () => [],
      change: async (task: () => Promise<unknown>) => task(),
      record: async () => {}
    } as unknown as ToolContext
  }

  it('writes the report to the place the person chose, with the ticks', async () => {
    const dest = join(folder, 'out.txt')
    const outcome = await tool.actions.save!(context(async () => dest), { ticks: { A: true } })
    expect(outcome).toEqual({ status: 'saved' })
    const text = await readFile(dest, 'utf8')
    expect(text).toContain('[x] A')
    expect(text).toContain(GENUINE_NOTE)
    expect(text).not.toContain(folder)
  })

  it('writes nothing when the person cancels the dialog', async () => {
    const dest = join(folder, 'never.txt')
    const outcome = await tool.actions.save!(context(async () => null), {})
    expect(outcome).toEqual({ status: 'cancelled' })
    await expect(readFile(dest, 'utf8')).rejects.toThrow()
  })

  it('refuses bad ticks before asking where to save', async () => {
    let asked = false
    const ask = async () => {
      asked = true
      return join(folder, 'bad.txt')
    }
    await expect(tool.actions.save!(context(ask), { ticks: { Turbo: true } })).rejects.toThrow('Bad ticks')
    expect(asked).toBe(false)
  })
})
