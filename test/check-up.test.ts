import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The Tools-tab actions read the app's folders. Tests give them a fake user-data folder that is inside the test folder.
const electron = vi.hoisted(() => ({ userData: '' }))
vi.mock('electron', () => ({
  app: { getPath: (name: string) => (name === 'userData' ? electron.userData : '/nonexistent-home') }
}))
import { createBackup } from '../src/core/backup'
import { CardRemovedError, runCheckUp, type BackupMade, type CheckUpResult, type CheckUpDeps, type SpeedMade } from '../src/core/check-up'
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
  electron.userData = join(folder, 'user-data')
  await mkdir(electron.userData)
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
  it('gives a step for every item, in order: the card file list first, then the backup', async () => {
    const result = await run()
    expect(result.steps.map((s) => s.id)).toEqual([
      'card-files',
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
    expect(result.warnings).toEqual([])
  })

  it('reads chip, partitions, games and saves as Fine on the sample card', async () => {
    const result = await run()
    expect(find(result, 'chip')).toMatchObject({ verdict: 'fine' })
    expect(find(result, 'partitions')).toMatchObject({ verdict: 'fine' })
    expect(find(result, 'games')).toMatchObject({ verdict: 'fine' })
    expect(find(result, 'games').sentence).toMatch(/^\d+ games in \d+ consoles\.$/)
    expect(find(result, 'saves')).toMatchObject({ verdict: 'fine' })
    // The sample card has no marker we know, so the system's name is Unknown, not guessed from its layout.
    expect(find(result, 'system')).toMatchObject({ verdict: 'unknown', sentence: expect.stringMatching(/No marker/) })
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
    expect(find(result, 'speed-test')).toMatchObject({ verdict: 'not-run' })
    expect(find(result, 'erase-test')).toMatchObject({ verdict: 'separate', sentence: expect.stringContaining('on the Tools tab') })
  })

  it('shows a failed backup first and says what to do', async () => {
    const result = await run()
    const backup = find(result, 'backup')
    expect(backup.verdict).toBe('look')
    expect(backup.action).toMatch(/Make a backup now, below/)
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

describe('a start-up file that boot.ini loads but the card lacks', () => {
  it('scanBoot lists the hardware file that boot.ini names and that is not on the card', async () => {
    const { scanBoot } = await import('../src/core/scan')
    const boot = join(folder, 'boot-missing')
    await mkdir(boot, { recursive: true })
    await writeFile(join(boot, 'boot.ini'), 'load mmc 1:1 ${dtb_loadaddr} here.dtb\nload mmc 1:1 ${dtb_loadaddr} gone.dtb\n')
    await writeFile(join(boot, 'here.dtb'), makeDtb('Here', ['rockchip,rk3326'], {}))
    const scan = await scanBoot(boot)
    expect(scan.missingInUse).toEqual(['gone.dtb'])
  })

  it('says nothing when boot.ini chooses between handhelds and one of the files is there', async () => {
    const { missingFromBootIni } = await import('../src/core/scan')
    const choosing = "if test ${hwrev} = 'v11'; then\n  load mmc 1:1 ${dtb} one.dtb\nelse\n  load mmc 1:1 ${dtb} two.dtb\nfi\n"
    const both = ['one.dtb', 'two.dtb']
    expect(missingFromBootIni(choosing, both, new Set(['two.dtb']))).toEqual([])
    // None of them is there: the handheld can't start, whichever it is.
    expect(missingFromBootIni(choosing, both, new Set())).toEqual(both)
    // The word "if" in a comment or inside another word is not a choice.
    expect(missingFromBootIni('# if you change this\nload mmc 1:1 ${dtb} one.dtb\nsetenv notif 1\nload mmc 1:1 ${dtb} two.dtb\n', both, new Set(['two.dtb']))).toEqual(['one.dtb'])
  })

  it('does not judge a file in a folder, which was not looked at', async () => {
    const { missingFromBootIni } = await import('../src/core/scan')
    expect(missingFromBootIni('load mmc 1:1 ${dtb} dtbs/one.dtb\n', ['one.dtb'], new Set())).toEqual([])
  })

  it('gives Look on Screen files and names the file, not Fine', async () => {
    const bootFolder = card.partitions.find((p) => p.label === 'BOOT')!.mountPath!
    const { scanBoot } = await import('../src/core/scan')
    const real = await scanBoot(bootFolder)
    const result = await run(card, { readBoot: async () => ({ ...real, missingInUse: ['rk3326-r35s-wrong.dtb'] }) })
    const screen = find(result, 'screen')
    expect(screen.verdict).toBe('look')
    expect(screen.sentence).toMatch(/rk3326-r35s-wrong\.dtb, which is not on the card/)
  })
})

describe('a card for another chip', () => {
  it('shows a clear warning at the top and no suggestion to write a system', async () => {
    const boot = card.partitions.find((p) => p.label === 'BOOT')!.mountPath!
    await writeFile(join(boot, 'rk3326-r35s-linux.dtb'), makeDtb('Other board', ['rockchip,rk3566']))
    const result = await run()
    expect(result.warnings[0]).toMatch(/not an RK3326 or PX30 handheld\. Do not write a system to this card\./)
    expect(find(result, 'chip')).toMatchObject({ verdict: 'look' })
    const text = reportText(result, { ticks: {}, now: new Date('2026-12-27T10:00:00Z') })
    expect(text.split('\n')[3]).toMatch(/not an RK3326 or PX30 handheld/)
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

  it('stops at each step when Cancel is pressed there, and never gives a report', async () => {
    // Ticks run after each reading step. After the tenth there is nothing left that reads the card, so the report is already finished.
    for (let at = 1; at <= 9; at++) {
      const controller = new AbortController()
      const root = card.partitions.find((p) => p.label === 'EASYROMS')!.mountPath!
      const before = await snapshot(root)
      await expect(
        runCheckUp({
          drive: card,
          vault,
          signal: controller.signal,
          progress: (done) => {
            if (done === at) controller.abort()
          }
        })
      ).rejects.toThrow()
      expect(await snapshot(root)).toEqual(before)
    }
  })
})

describe('the games card taken out during its listing', () => {
  it('fails with CardRemovedError instead of counting part of the card as empty', async () => {
    const games = card.partitions.find((p) => p.label === 'EASYROMS')!.mountPath!
    await expect(
      run(card, {
        listGames: async () => {
          await rm(games, { recursive: true, force: true })
          throw new Error('gone')
        }
      })
    ).rejects.toBeInstanceOf(CardRemovedError)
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

describe('the system name from the card markers', () => {
  it('names a system with one known label, and says it is only most likely', async () => {
    const drive: Drive = { ...card, partitions: [...card.partitions, { label: 'EMUELEC', filesystem: 'ext4', size: 1, mountPath: null }] }
    const system = find(await run(drive), 'system')
    expect(system).toMatchObject({ verdict: 'fine', sentence: 'Most likely EmuELEC, from the markers on the card.' })
  })

  it("gives Unknown with \"Can't tell\" when two systems' markers are on the card", async () => {
    const drive: Drive = {
      ...card,
      partitions: [...card.partitions, { label: 'EMUELEC', filesystem: 'ext4', size: 1, mountPath: null }, { label: 'ROCKNIX', filesystem: 'ext4', size: 1, mountPath: null }]
    }
    expect(find(await run(drive), 'system')).toMatchObject({ verdict: 'unknown', sentence: expect.stringMatching(/Can't tell/) })
  })

  it('gives Unknown, not a name, when the start-up files cannot be listed', async () => {
    const bootFolder = card.partitions.find((p) => p.label === 'BOOT')!.mountPath!
    const system = find(await run(card, { readBoot: async () => { throw new Error('locked') }, listGames: undefined }), 'system')
    expect(system.verdict).toBe('unknown')
    expect(system.sentence).not.toMatch(/Most likely|matches/)
    expect(bootFolder).toBeTruthy()
  })
})

describe('the backup made in this check', () => {
  const made = (m: BackupMade) => run(card, {}, new AbortController().signal).then(() => runCheckUp({ drive: card, vault, signal: new AbortController().signal, progress: () => {}, made: { backup: m } }))

  it('is Fine only when its own #19 check says good', async () => {
    const result = await made({ kind: 'checked', files: 3, check: 'good' })
    expect(find(result, 'backup')).toMatchObject({ verdict: 'fine' })
    expect(result.warnings).toEqual([])
  })

  it('goes to the top of the report when it is damaged', async () => {
    const result = await made({ kind: 'checked', files: 3, check: 'damaged' })
    expect(find(result, 'backup').verdict).toBe('look')
    expect(result.warnings[0]).toMatch(/made in this check is damaged/)
  })

  it('goes to the top when the backup could not be made', async () => {
    const result = await made({ kind: 'failed', reason: 'disk-full' })
    expect(result.warnings[0]).toMatch(/failed\. The computer is out of space\./)
    expect(find(result, 'backup').verdict).toBe('look')
  })

  it('is Unknown when checking it was stopped, not Fine', async () => {
    const result = await made({ kind: 'checked', files: 3, check: 'stopped' })
    expect(find(result, 'backup').verdict).toBe('unknown')
    expect(result.warnings).toEqual([])
  })

  it('puts a damaged backup from an earlier day at the top too', async () => {
    await writeFile(join(vault, '2026-12-01 10-00 (1) bad.zip'), 'not a zip')
    const result = await run()
    expect(result.warnings.join(' ')).toMatch(/newest backup on this computer/)
  })
})

describe('the quick card test in this check', () => {
  const withSpeed = (speed: SpeedMade) => runCheckUp({ drive: card, vault, signal: new AbortController().signal, progress: () => {}, made: { speed } })

  it('is Not run yet until the person agrees', async () => {
    expect(find(await run(), 'speed-test')).toMatchObject({ verdict: 'not-run' })
  })

  it('is Fine when it wrote, read back and removed its file', async () => {
    const step = find(await withSpeed({ kind: 'done', testMegabytes: 32, writeMBps: 12.5, readMBps: null, leftover: 0 }), 'speed-test')
    expect(step.verdict).toBe('fine')
    expect(step.details.join(' ')).toMatch(/Read speed not measured/)
  })

  it('is Look at this when some of its files were left on the card', async () => {
    const step = find(await withSpeed({ kind: 'done', testMegabytes: 32, writeMBps: 12, readMBps: 20, leftover: 2 }), 'speed-test')
    expect(step).toMatchObject({ verdict: 'look', action: expect.stringContaining('Tools tab') })
  })

  it('is Look at this when the data read back did not match', async () => {
    expect(find(await withSpeed({ kind: 'mismatch', leftover: 0 }), 'speed-test').verdict).toBe('look')
  })

  it('is Unknown when it stopped, and says the files were removed where possible', async () => {
    const step = find(await withSpeed({ kind: 'stopped', reason: 'cancelled', leftover: 0 }), 'speed-test')
    expect(step.verdict).toBe('unknown')
    expect(step.sentence).toMatch(/removed where possible/)
  })
})

describe('the report with what this check made', () => {
  it('puts warnings before the steps and leaves the ticks marked as the person\'s own answers', async () => {
    const result = await runCheckUp({ drive: card, vault, signal: new AbortController().signal, progress: () => {}, made: { backup: { kind: 'failed', reason: 'other' } } })
    const text = reportText(result, { ticks: { A: true }, now: new Date('2026-12-27T10:00:00Z') })
    const lines = text.split('\n')
    expect(lines.indexOf(result.warnings[0]!)).toBeLessThan(lines.indexOf('Steps'))
    expect(text).toMatch(/Your own answers \(1 of \d+ ticked\)/)
  })

  it('leaves out a line that looks like a key', async () => {
    const key = 'K3Y9ZQ7LM2XW8RT4PN6VB1CD5FG0HJ7AQ2X'
    const boot = card.partitions.find((p) => p.label === 'BOOT')!.mountPath!
    await writeFile(join(boot, 'rk3326-r35s-linux.dtb'), makeDtb(key, ['rockchip,rk3326']))
    const text = reportText(await run(), { ticks: {}, now: new Date('2026-12-27T10:00:00Z') })
    expect(text).not.toContain(key)
    expect(text).toContain('left out')
  })
})

describe('a large games card', () => {
  it('counts 10,000 games and lists the consoles', async () => {
    const games = Array.from({ length: 10_000 }, (_, i) => ({
      id: `gba/game-${i}.gba`,
      consoleFolder: 'gba',
      consoleName: 'Game Boy Advance',
      fileName: `game-${i}.gba`,
      title: `Game ${i}`,
      bytes: 1024,
      hasSave: false
    }))
    const result = await run(card, { listGames: async () => ({ games, notes: [], unreadableFiles: 0 }) })
    expect(find(result, 'games')).toMatchObject({ verdict: 'fine', sentence: '10000 games in 1 console.' })
  })
})

describe('the Tools-tab actions this check uses', () => {
  // The sample card is refused by the speed test on purpose, so these use a copy with another id.
  function ctx(signal = new AbortController().signal, drive: Drive = { ...card, id: 'test-card-1', removable: true, system: false, bus: 'usb', size: 16_000_000_000 }): ToolContext {
    return { drive, vault, signal, progress: () => {}, askSave: async () => null, askOpen: async () => [], change: async (t: () => Promise<unknown>) => t(), record: async () => {} } as unknown as ToolContext
  }

  it('refuses a quick test that was not previewed first, and writes nothing', async () => {
    const before = await snapshot(card.partitions.find((p) => p.label === 'EASYROMS')!.mountPath!)
    const outcome = (await tool.actions.speedStart!(ctx(), { previewId: 'f'.repeat(32) })) as { status: string }
    expect(outcome.status).toBe('refused')
    expect(await snapshot(card.partitions.find((p) => p.label === 'EASYROMS')!.mountPath!)).toEqual(before)
  })

  it('shows a preview of the quick test, with an id, and leaves the card as it was', async () => {
    const root = card.partitions.find((p) => p.label === 'EASYROMS')!.mountPath!
    const before = await snapshot(root)
    const preview = (await tool.actions.speedPreview!(ctx(), undefined)) as { status: string; previewId?: string }
    expect(preview).toMatchObject({ status: 'ready' })
    expect(preview.previewId).toMatch(/^[0-9a-f]+$/)
    expect(await snapshot(root)).toEqual(before)
  })

  it('never shows one card the backup made for another card, though both use the same backup folder', async () => {
    const first = ctx()
    await tool.actions.run!(first, undefined)
    expect(await tool.actions.backup!(first, undefined)).toMatchObject({ kind: 'checked', check: 'good' })
    const own = (await tool.actions.look!(first, undefined)) as CheckUpResult
    expect(find(own, 'backup')).toMatchObject({ verdict: 'fine' })
    // The same reader, with another card in it: same id, another size.
    const second = ctx(undefined, { ...card, id: 'test-card-1', removable: true, system: false, bus: 'usb', size: 32_000_000_000 })
    const other = (await tool.actions.look!(second, undefined)) as CheckUpResult
    expect(find(other, 'backup').verdict).toBe('look')
  })

  it('refuses a backup from a drive the app must not touch', async () => {
    const system = ctx(undefined, { ...card, id: 'system-disk', removable: false, system: true, size: 500_000_000_000 })
    expect(await tool.actions.backup!(system, undefined)).toEqual({ kind: 'failed', reason: 'other' })
  })
})
