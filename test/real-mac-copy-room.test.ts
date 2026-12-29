import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { blockedText, decide, needFor, type Facts } from '../src/core/computer-check'
import { onlyOf, roomShortOf, validChoice } from '../src/core/copy-choice'
import { planSave } from '../src/core/bring-over'
import { checkThisComputer } from '../src/main/computer-check'
import type { Drive } from '../src/core/types'

const GB = 1e9
let root: string
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-copy-room-'))
  await mkdir(join(root, 'copy'))
  await mkdir(join(root, 'work'))
})
afterAll(async () => {
  await rm(root, { recursive: true, force: true })
})

const folder = (purpose: 'copy' | 'download' | 'unpack', disk: string, free: number | null) => ({
  purpose,
  chosen: true,
  disk,
  freeBytes: free,
  writable: true
})

describe('the copy is counted in the check, from the card', () => {
  it('a measured copy that does not fit says how much the games need, how much is free, and the three ways out', () => {
    const facts: Facts = {
      folders: [folder('copy', 'd1', 13 * GB), folder('download', 'd1', 13 * GB), folder('unpack', 'd1', 13 * GB)],
      needs: [
        { purpose: 'copy', bytes: 39 * GB, known: true },
        needFor('download', 1.7 * GB, false),
        needFor('unpack', 1.7 * GB, false)
      ],
      power: 'mains',
      unpacker: { found: true, starts: true }
    }
    const r = decide(facts)
    const step1 = r.blocked.find((b) => b.step === 1)
    expect(step1).toBeDefined()
    expect(step1!.text).toContain('39.0 GB')
    expect(step1!.text).toContain('13.0 GB')
    expect(step1!.text).toContain('another drive')
    expect(step1!.text).toContain('only the saves')
    expect(step1!.text).toContain('leave this step out')
    expect(r.ready).toBe(false)
    expect(r.disks[0]!.state).toBe('attention')
    expect(r.lines.find((l) => l.id === 'space-d1')!.text).not.toMatch(/May need/)
  })

  it('an estimate that does not fit warns and never blocks', () => {
    const r = decide({
      folders: [folder('copy', 'd1', 13 * GB)],
      needs: [needFor('copy', 12 * GB, false)],
      power: 'mains',
      unpacker: { found: true, starts: true }
    })
    expect(r.blocked).toEqual([])
    expect(r.lines.find((l) => l.id === 'space-d1')!.text).toMatch(/estimate/)
  })

  it('the blocked words name the disk that is short, in plain words', () => {
    expect(blockedText('copy', 'Disk 1', 39 * GB, 13 * GB)).toMatch(/need 39\.0 GB, and Disk 1 has 13\.0 GB free/)
  })

  it('the room rule keeps back the same margin the copy keeps back', () => {
    expect(roomShortOf(13 * GB, 13 * GB)).toBe(true)
    expect(roomShortOf(1 * GB, 1.2 * GB)).toBe(true)
    expect(roomShortOf(1 * GB, 1.3 * GB)).toBe(false)
  })

  it('a copy far bigger than the chosen disk is blocked on the check, with the words', async () => {
    const r = await checkThisComputer({
      copyFolder: join(root, 'copy'),
      copyDone: false,
      copyPlanned: null,
      usedGames: async () => 1e15,
      downloadFolder: join(root, 'copy'),
      unpackFolder: join(root, 'work'),
      imageHere: false
    })
    expect(r.blocked.some((b) => b.step === 1)).toBe(true)
  })
})

describe('the choice of what is copied', () => {
  const known = ['gba', 'psx']

  it('accepts everything, saves only, and console folders the card really has', () => {
    expect(validChoice({ mode: 'all' }, known)).toEqual({ mode: 'all' })
    expect(validChoice({ mode: 'saves' }, known)).toEqual({ mode: 'saves' })
    expect(validChoice({ mode: 'consoles', consoles: ['gba', 'gba'] }, known)).toEqual({ mode: 'consoles', consoles: ['gba'] })
  })

  it('refuses a console that is not on the card, a path, an empty list, and anything else', () => {
    expect(validChoice({ mode: 'consoles', consoles: ['../etc'] }, known)).toBeNull()
    expect(validChoice({ mode: 'consoles', consoles: ['gba', '/Volumes/x'] }, known)).toBeNull()
    expect(validChoice({ mode: 'consoles', consoles: [] }, known)).toBeNull()
    expect(validChoice({ mode: 'folder', path: '/' }, known)).toBeNull()
    expect(validChoice(null, known)).toBeNull()
    expect(validChoice('all', known)).toBeNull()
  })

  it('maps a choice to the engine', () => {
    expect(onlyOf({ mode: 'all' })).toBeUndefined()
    expect(onlyOf({ mode: 'saves' })).toEqual({ savesOnly: true, consoles: null })
    expect(onlyOf({ mode: 'consoles', consoles: ['gba'] })).toEqual({ savesOnly: false, consoles: ['gba'] })
  })

  it('the copy plan takes only the chosen part of a real folder tree', async () => {
    const card = join(root, 'old-card')
    const games = join(card, 'EASYROMS')
    await mkdir(join(games, 'gba'), { recursive: true })
    await mkdir(join(games, 'psx', 'savedata'), { recursive: true })
    await writeFile(join(games, 'gba', 'rom.gba'), Buffer.alloc(2000))
    await writeFile(join(games, 'psx', 'game.bin'), Buffer.alloc(1000))
    await writeFile(join(games, 'psx', 'savedata', 'slot1.sav'), Buffer.alloc(500))
    const drive: Drive = {
      id: 'copy-room-card',
      name: 'Card in your reader, 58 GB',
      size: 58 * GB,
      bus: 'usb',
      removable: true,
      system: false,
      partitions: [{ label: 'EASYROMS', filesystem: 'exFAT', size: 39 * GB, mountPath: games }]
    }
    const dest = join(root, 'dest')
    await mkdir(dest)
    const all = await planSave(drive, dest, {})
    const saves = await planSave(drive, dest, { only: { savesOnly: true, consoles: null } })
    const gba = await planSave(drive, dest, { only: { savesOnly: false, consoles: ['gba'] } })
    expect(all.bytes).toBe(3500)
    expect(saves.bytes).toBe(500)
    expect(gba.bytes).toBe(2000)
  })
})

// Keeps the fake timers from touching the real file reads: only the timers the look uses are faked.
describe('the page does not wait for a slow size scan', () => {
  it('a 20-second size scan does not hold the first answer: the page is busy and the disk line says it is looking', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const seen: { busy: boolean; state: string | undefined }[] = []
      const p = checkThisComputer(
        {
          copyFolder: join(root, 'copy'),
          copyDone: false,
          copyPlanned: null,
          // The size scan takes 20 seconds.
          usedGames: () => new Promise((r) => setTimeout(() => r(1e9), 20_000)),
          downloadFolder: join(root, 'copy'),
          unpackFolder: join(root, 'work'),
          imageHere: false
        },
        (r) => seen.push({ busy: r.busy, state: r.disks[0]?.state })
      )
      expect(seen[0]!.busy).toBe(true)
      // Let the real folder reads finish, while the copy size is still waiting.
      // Limited by real time, not by a number of turns: a busy computer needs more turns.
      const until = performance.now() + 5_000
      while (performance.now() < until && !seen.some((s) => s.state !== undefined)) await new Promise((r) => setImmediate(r))
      expect(seen.some((s) => s.state === 'looking')).toBe(true)
      // The size look has its own limit (9 s): it ends as "couldn't tell", never as a number that is too low.
      await vi.advanceTimersByTimeAsync(10_000)
      const final = await p
      expect(final.busy).toBe(false)
      expect(final.disks[0]!.state).toBe('unknown')
    } finally {
      vi.useRealTimers()
    }
  })
})
