import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readCleanChoice, writeCleanChoice } from '../src/core/cleanup-choice'
import { sweepCard, TEMP_MIN_AGE_MS } from '../src/core/card-sweep'
import { ejectDrive, type CommandResult, type CommandRunner } from '../src/core/eject'
import { DS_STORE_MARK } from '../src/core/mac-leftovers'
import type { Drive } from '../src/core/types'

// Test folders only. Card paths are written with "/" by hand; join is used only for folders on this computer.
const APPLE = Buffer.from([0x00, 0x05, 0x16, 0x07, 0x00, 0x02, 0x00, 0x00, 0x41, 0x42, 0x43])
const DS = Buffer.concat([DS_STORE_MARK, Buffer.from('finder settings')])
const NOW = Date.now()
const OLD = new Date(NOW - 2 * TEMP_MIN_AGE_MS)

let root: string
let games: string
let drive: Drive

function cardWith(parts: { label: string; mountPath: string }[], overrides: Partial<Drive> = {}): Drive {
  return {
    id: 'test-card',
    name: 'Test card',
    size: 32_000_000_000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: parts.map((p) => ({ label: p.label, filesystem: 'exFAT', size: 32_000_000_000, mountPath: p.mountPath })),
    ...overrides
  }
}

async function put(rel: string, content: string | Buffer = `data:${rel}`, base = games): Promise<void> {
  const abs = join(base, ...rel.split('/'))
  await mkdir(join(abs, '..'), { recursive: true })
  await writeFile(abs, content)
}

/** Every entry under the games partition: path, size and modified time, so any change shows. */
async function treeOf(base = games): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  const walk = async (dir: string, rel: string) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const abs = join(dir, entry.name)
      const childRel = rel === '' ? entry.name : `${rel}/${entry.name}`
      const info = await stat(abs).catch(() => null)
      const sig = info ? `${info.size}:${info.mtimeMs}:${entry.isDirectory() ? 'd' : 'f'}` : 'gone'
      if (entry.isSymbolicLink()) out.set(childRel, 'link')
      else {
        out.set(childRel, sig)
        if (entry.isDirectory()) await walk(abs, childRel)
      }
    }
  }
  await walk(base, '')
  return out
}

async function exists(rel: string): Promise<boolean> {
  return stat(join(games, ...rel.split('/'))).then(
    () => true,
    () => false
  )
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-sweep-'))
  games = join(root, 'EASYROMS')
  await mkdir(games, { recursive: true })
  drive = cardWith([{ label: 'EASYROMS', mountPath: games }])
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

/** One of each kind that must go, and one of each kind that must stay. */
async function buildFixture(): Promise<void> {
  // Removed.
  await put('gba/._Alpha (USA).gba', APPLE)
  await put('gba/.DS_Store', DS)
  await put('gba/.Alpha.abc123.rk3326-tmp', 'half written')
  await utimes(join(games, 'gba', '.Alpha.abc123.rk3326-tmp'), OLD, OLD)
  // Kept.
  await put('gba/._Plain.gba', 'no marker here')
  await put('gba/._Big.gba', Buffer.concat([APPLE, Buffer.alloc(1024 * 1024)]))
  await put('gba/._x.gba', 'a real game named with a dot underscore')
  await put('gba/Alpha (USA).gba', 'alpha rom')
  await put('gba/Alpha (USA).sav', 'alpha save')
  await put('gba/.Recent.abc123.rk3326-tmp', 'written just now')
  await put('.Trashes/._thrown.gba', APPLE)
  await put('.rk3326-studio/history/._h.json', APPLE)
  await put('.Spotlight-V100/._s', APPLE)
  await put('.fseventsd/._f', APPLE)
  await put('System Volume Information/._v', APPLE)
  await put('bios/._bios.bin', APPLE)
  await put('psp/ppsspp/PSP/SAVEDATA/ULUS10001/._PARAM.SFO', APPLE)
  await mkdir(join(games, 'gba', '._Folder'), { recursive: true })
  await symlink(join(games, 'gba', 'Alpha (USA).gba'), join(games, 'gba', '._Linked.gba'))
}

describe('sweepCard removes only the leftovers', () => {
  it('removes each kind that passes the marker checks, and nothing else', async () => {
    await buildFixture()
    const outcome = await sweepCard(drive, { now: NOW })
    expect(outcome).toEqual({ status: 'done', found: 3, removed: 3 })
    expect(await exists('gba/._Alpha (USA).gba')).toBe(false)
    expect(await exists('gba/.DS_Store')).toBe(false)
    expect(await exists('gba/.Alpha.abc123.rk3326-tmp')).toBe(false)
  })

  it('keeps every file that must stay', async () => {
    await buildFixture()
    const kept = [
      'gba/._Plain.gba',
      'gba/._Big.gba',
      'gba/._x.gba',
      'gba/Alpha (USA).gba',
      'gba/Alpha (USA).sav',
      'gba/.Recent.abc123.rk3326-tmp',
      '.Trashes/._thrown.gba',
      '.rk3326-studio/history/._h.json',
      '.Spotlight-V100/._s',
      '.fseventsd/._f',
      'System Volume Information/._v',
      'bios/._bios.bin',
      'psp/ppsspp/PSP/SAVEDATA/ULUS10001/._PARAM.SFO'
    ]
    await sweepCard(drive, { now: NOW })
    for (const rel of kept) expect(await exists(rel), rel).toBe(true)
    expect(await exists('gba/._Folder')).toBe(true)
    expect(await exists('gba/._Linked.gba')).toBe(true)
  })

  it('keeps a leftover name that is a folder or a link', async () => {
    await buildFixture()
    await sweepCard(drive, { now: NOW })
    expect((await stat(join(games, 'gba', '._Folder'))).isDirectory()).toBe(true)
    expect((await stat(join(games, 'gba', 'Alpha (USA).gba'))).size).toBeGreaterThan(0)
  })

  it('never removes a real file that took the place of a leftover between the look and the removal', async () => {
    await put('gba/._A.gba', APPLE)
    // The same size, but a person's file: no Mac marker.
    const real = Buffer.alloc(Buffer.from(APPLE).length, 'x')
    const outcome = await sweepCard(drive, {
      now: NOW,
      afterLook: async () => {
        await put('gba/new.gba', real)
        await rename(join(games, 'gba', 'new.gba'), join(games, 'gba', '._A.gba'))
      }
    })
    expect(outcome).toEqual({ status: 'done', found: 1, removed: 0 })
    expect(await readFile(join(games, 'gba', '._A.gba'))).toEqual(real)
  })

  it('does not treat an old temporary file with another suffix, or a folder, as a leftover', async () => {
    await put('gba/Alpha.rk3326-tmp.txt', 'x')
    await utimes(join(games, 'gba', 'Alpha.rk3326-tmp.txt'), OLD, OLD)
    await mkdir(join(games, 'gba', 'old.rk3326-tmp'), { recursive: true })
    await sweepCard(drive, { now: NOW })
    expect(await exists('gba/Alpha.rk3326-tmp.txt')).toBe(true)
    expect(await exists('gba/old.rk3326-tmp')).toBe(true)
  })
})

describe('sweepCard looks without changing', () => {
  it('changes nothing on look, and reports what it would remove', async () => {
    await buildFixture()
    const before = await treeOf()
    const outcome = await sweepCard(drive, { look: true, now: NOW })
    expect(outcome).toEqual({ status: 'done', found: 3, removed: 0 })
    expect(await treeOf()).toEqual(before)
  })
})

describe('sweepCard refuses cards it should not touch', () => {
  it('skips the sample card, a card that is not removable, and a card with two games partitions', async () => {
    await buildFixture()
    const before = await treeOf()
    expect((await sweepCard({ ...drive, id: 'sample' }, { now: NOW })).status).toBe('skipped')
    expect((await sweepCard({ ...drive, removable: false }, { now: NOW })).status).toBe('skipped')
    const second = join(root, 'EASYROMS2')
    await mkdir(second)
    const two = cardWith([
      { label: 'EASYROMS', mountPath: games },
      { label: 'EASYROMS', mountPath: second }
    ])
    expect((await sweepCard(two, { now: NOW })).status).toBe('skipped')
    expect(await treeOf()).toEqual(before)
  })
})

describe('sweepCard time limit and failures', () => {
  it('stops at the time limit and counts only what was really removed', async () => {
    await buildFixture()
    // Stopped right after the look: nothing is removed and the stop is reported as a timeout.
    const stop = new AbortController()
    const outcome = await sweepCard(drive, { now: NOW, signal: stop.signal, afterLook: () => stop.abort() })
    expect(outcome).toEqual({ status: 'timeout', found: 3, removed: 0 })
    expect(await exists('gba/._Alpha (USA).gba')).toBe(true)
  })

  it('honours the 10 second limit as a short limit in tests', async () => {
    await buildFixture()
    const outcome = await sweepCard(drive, {
      now: NOW,
      limitMs: 1,
      afterLook: () => new Promise((resolve) => setTimeout(resolve, 50))
    })
    expect(outcome.status).toBe('timeout')
    expect('removed' in outcome && outcome.removed).toBe(0)
  })

  it('counts a file that was pulled away halfway as not cleaned', async () => {
    await buildFixture()
    const outcome = await sweepCard(drive, {
      now: NOW,
      afterLook: async () => {
        await rm(join(games, 'gba', '._Alpha (USA).gba'))
      }
    })
    expect(outcome).toEqual({ status: 'done', found: 3, removed: 2 })
  })
})

describe('eject runs the clean first, and goes on when it fails', () => {
  const mac: Drive = cardWith([{ label: 'EASYROMS', mountPath: '/Volumes/EASYROMS' }], { id: '/dev/disk4' })

  function runner(order: string[]): CommandRunner {
    return async (file: string): Promise<CommandResult> => {
      order.push(file)
      if (file === '/sbin/mount') return { stdout: '', stderr: '' }
      return { stdout: '', stderr: '' }
    }
  }

  it('cleans before the card is unmounted', async () => {
    const order: string[] = []
    const outcome = await ejectDrive(mac, 'darwin', runner(order), async () => {
      order.push('clean')
    })
    expect(outcome.status).toBe('done')
    expect(order.slice(0, 2)).toEqual(['clean', '/usr/sbin/diskutil'])
  })

  it('still ejects when the clean throws', async () => {
    const order: string[] = []
    const outcome = await ejectDrive(mac, 'darwin', runner(order), async () => {
      throw new Error('boom')
    })
    expect(outcome.status).toBe('done')
    expect(order).toContain('/usr/sbin/diskutil')
  })

  it('still ejects when the clean runs out of time', async () => {
    await buildFixture()
    const order: string[] = []
    const outcome = await ejectDrive(mac, 'darwin', runner(order), async () => {
      const result = await sweepCard(drive, {
        now: NOW,
        limitMs: 5,
        afterLook: () => new Promise((resolve) => setTimeout(resolve, 50))
      })
      expect(result.status).toBe('timeout')
    })
    expect(outcome.status).toBe('done')
    expect(order).toContain('/usr/sbin/diskutil')
  })
})

describe('the saved choice', () => {
  it('is kept across a restart, and a damaged file means ask', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'studio-choice-'))
    const file = join(dir, 'card-cleanup.json')
    try {
      expect(await readCleanChoice(file)).toBe('ask')
      expect(await writeCleanChoice(file, 'always')).toBe(true)
      expect(await readCleanChoice(file)).toBe('always')
      expect(await writeCleanChoice(file, 'never')).toBe(true)
      expect(await readCleanChoice(file)).toBe('never')
      await writeFile(file, '{not json')
      expect(await readCleanChoice(file)).toBe('ask')
      expect(await writeCleanChoice(file, 'sometimes' as 'ask')).toBe(false)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
