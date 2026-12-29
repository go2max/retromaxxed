import { unmountForCopy } from '../src/core/flash/unmount'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { open, chown } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { runCopyHelper, writeCopyJob } from '../src/core/flash/copy-helper'
import { copyCard, gapsTouching, addGap, type ReadOnlyCard } from '../src/core/flash/copy-card'
import { createJobFolder as makeFolder, jobPaths } from '../src/core/flash/job'
import type { HelperDeps } from '../src/core/flash/helper-run'
import type { CommandRunner } from '../src/core/flash/platform'
import type { Drive, Partition } from '../src/core/types'
import { createHash } from 'node:crypto'

const MB = 1024 * 1024
const CARD_BYTES = 6 * MB
const WORK = mkdtempSync(join(tmpdir(), 'copy-unmount-'))
const CARD = join(WORK, 'card.bin')
const CARD_DATA = Buffer.alloc(CARD_BYTES)
for (let i = 0; i < CARD_DATA.length; i++) CARD_DATA[i] = (i * 73 + (i >>> 12) + 1) & 0xff
writeFileSync(CARD, CARD_DATA)
const CARD_SHA = createHash('sha256').update(CARD_DATA).digest('hex')
afterAll(() => rmSync(WORK, { recursive: true, force: true }))

let counter = 0
const dest = () => {
  const d = join(WORK, `d${counter++}`)
  mkdirSync(d)
  return d
}

// Mount points are fake folder names, never touched: the runner is a recording stub.
const MOUNTS = ['/media/user/BOOT', '/media/user/GAMES']
const parts = (): Partition[] => [
  { filesystem: 'FAT', label: 'BOOT', mountPath: MOUNTS[0]!, size: 2 * MB },
  { filesystem: 'exFAT', label: 'GAMES', mountPath: MOUNTS[1]!, size: CARD_BYTES - 2 * MB }
]
const WIN_MOUNT = 'E:\\'
const winPartitions = (): Partition[] => [{ filesystem: 'exFAT', label: 'GAMES', mountPath: WIN_MOUNT, size: CARD_BYTES }]
const drive = (): Drive => ({ id: '/dev/sdb', name: 'Reader', size: CARD_BYTES, bus: 'usb', removable: true, system: false, partitions: parts() })

/** A stub runner: records every command, answers findmnt with a device, and can refuse one umount. */
function recorder(opts: { busy?: string; failMount?: boolean } = {}) {
  const calls: string[] = []
  const runner: CommandRunner = async (file, args) => {
    calls.push([file, ...args].join(' '))
    if (file === '/usr/bin/findmnt') {
      const dev = args.at(-1) === MOUNTS[0] ? '/dev/sdb1' : '/dev/sdb2'
      return { stdout: `${dev}\n`, stderr: '' }
    }
    if (file === '/usr/bin/umount' && args[0] === opts.busy) {
      throw Object.assign(new Error('busy'), { stderr: 'umount: target is busy.' })
    }
    if (file === '/usr/bin/udisksctl' && opts.failMount) throw Object.assign(new Error('x'), { stderr: 'not authorized' })
    if (file === '/usr/bin/fuser') return { stdout: 'user  1234 f.... file-manager', stderr: '' }
    return { stdout: '', stderr: '' }
  }
  return { calls, runner }
}

async function runWith(over: Partial<HelperDeps> & { id?: string; listDrives?: HelperDeps['listDrives'] }, copyOpts: { gapsAllowed?: boolean } = {}) {
  const folder = await makeFolder(WORK)
  if (typeof process.getuid === 'function' && process.getuid() === 0) await chown(folder, 65534, 65534)
  const d = dest()
  const id = over.id ?? '/dev/sdb'
  await writeCopyJob(folder, {
    targetId: id,
    targetName: 'Reader',
    expectedSize: CARD_BYTES,
    partitions: over.platform === 'win32' ? winPartitions() : parts(),
    destFolder: d,
    baseName: 'card',
    gapsAllowed: copyOpts.gapsAllowed ?? false,
    token: '9'.repeat(64)
  }, over.platform ?? 'linux')
  const code = await runCopyHelper([jobPaths(folder).job], {
    platform: 'linux',
    flashingEnabled: true,
    listDrives: async () => [{ ...drive(), id }],
    openDevice: async () => (await open(CARD, 'r')) as never,
    pollMs: 5,
    ...over
  })
  const result = JSON.parse(readFileSync(jobPaths(folder).result, 'utf8')) as Record<string, unknown>
  return { code, result, dest: d }
}

const CHANGING = /dd |clear|Clear-Disk|eraseDisk|eraseVolume|mkfs|format|partition|sgdisk|parted|fdisk|wipefs|dd\b/i

describe('the copy unmounts the card first and mounts it again', () => {
  it('Linux: unmount, copy, mount again; only those commands run, and none changes the card', async () => {
    const r = recorder()
    const out = await runWith({ runner: r.runner })
    expect(out.code).toBe(0)
    expect(out.result).toMatchObject({ status: 'done', remountFailed: [] })
    expect(r.calls.filter((c) => c.startsWith('/usr/bin/umount'))).toEqual([`/usr/bin/umount ${MOUNTS[0]}`, `/usr/bin/umount ${MOUNTS[1]}`])
    expect(r.calls.filter((c) => c.startsWith('/usr/bin/udisksctl'))).toEqual(['/usr/bin/udisksctl mount -b /dev/sdb1', '/usr/bin/udisksctl mount -b /dev/sdb2'])
    // The copy job never runs a command that changes the card's data or table.
    for (const c of r.calls) expect(c).not.toMatch(CHANGING)
    const allowed = /^\/usr\/bin\/(findmnt|umount|udisksctl|fuser) /
    for (const c of r.calls) expect(c).toMatch(allowed)
  })

  it('the card cannot be opened for reading (EPERM, macOS permission): not copied, the reason is its own, nothing is kept, the card is mounted again', async () => {
    const r = recorder()
    const out = await runWith({
      runner: r.runner,
      openDevice: async () => {
        throw Object.assign(new Error('EPERM'), { code: 'EPERM' })
      }
    })
    expect(out.code).toBe(4)
    expect(out.result).toMatchObject({ status: 'incomplete', reason: 'not-permitted', remountFailed: [] })
    expect(readdirSync(out.dest)).toEqual([])
    expect(r.calls.filter((c) => c.startsWith('/usr/bin/udisksctl mount'))).toHaveLength(2)
  })

  it('a partition that is busy: stop before the copy, say what uses it, mount nothing that was not unmounted', async () => {
    const r = recorder({ busy: MOUNTS[1] })
    const out = await runWith({ runner: r.runner })
    expect(out.code).toBe(3)
    expect(out.result).toMatchObject({ status: 'refused', reason: 'in-use' })
    expect(String(out.result.message)).toMatch(/in use/)
    expect(String(out.result.message)).toMatch(/file-manager/)
    expect(readdirSync(out.dest)).toEqual([])
    // The first partition was unmounted, so it is mounted again.
    expect(r.calls).toContain('/usr/bin/udisksctl mount -b /dev/sdb1')
  })

  it('a stop while copying still mounts the card again', async () => {
    const r = recorder()
    const folder = await makeFolder(WORK)
    if (typeof process.getuid === 'function' && process.getuid() === 0) await chown(folder, 65534, 65534)
    const d = dest()
    await writeCopyJob(folder, { targetId: '/dev/sdb', targetName: 'Reader', expectedSize: CARD_BYTES, partitions: parts(), destFolder: d, baseName: 'stop', gapsAllowed: false, token: '8'.repeat(64) }, 'linux')
    // The copy is stopped by a cancel file that appears while it runs.
    const cancelFile = jobPaths(folder).cancel
    const code = await runCopyHelper([jobPaths(folder).job], {
      platform: 'linux',
      flashingEnabled: true,
      listDrives: async () => [drive()],
      runner: r.runner,
      openDevice: async () => {
        writeFileSync(cancelFile, '')
        return (await open(CARD, 'r')) as never
      },
      pollMs: 5
    })
    expect(code).toBe(4)
    expect(readdirSync(d)).toEqual([])
    expect(r.calls.filter((c) => c.startsWith('/usr/bin/udisksctl mount'))).toHaveLength(2)
  })

  it('a partition that cannot be mounted again is reported, with its reason', async () => {
    const r = recorder({ failMount: true })
    const out = await runWith({ runner: r.runner })
    expect(out.code).toBe(0)
    expect(out.result.remountFailed).toEqual([
      { mountPath: MOUNTS[0], reason: 'not authorized' },
      { mountPath: MOUNTS[1], reason: 'not authorized' }
    ])
  })

  it('macOS: unmountDisk and mountDisk, nothing else', async () => {
    const r = recorder()
    const out = await runWith({ runner: r.runner, platform: 'darwin', id: '/dev/disk4' })
    expect(out.code).toBe(0)
    expect(r.calls).toEqual(['/usr/sbin/diskutil unmountDisk /dev/disk4', '/usr/sbin/diskutil mountDisk /dev/disk4'])
  })

  /** diskutil on a Mac: refuses `times` unmounts and names what stands in the way. */
  const macRunner = (dissent: string, times = Infinity) => {
    const calls: string[] = []
    let refused = 0
    const runner: CommandRunner = async (_file, args) => {
      calls.push(args.join(' '))
      if (args[0] === 'unmountDisk' && args[1] !== 'force' && refused++ < times) {
        throw Object.assign(new Error('x'), { stderr: `Unmount of disk4 failed: at least one volume could not be unmounted\nUnmount was ${dissent}` })
      }
      return { stdout: '', stderr: '' }
    }
    return { calls, runner }
  }
  const card = { id: '/dev/disk4', partitions: parts() }
  const noWait = async () => undefined

  it('macOS: a program that may be writing is never forced off the old card, and the card is put back', async () => {
    const m = macRunner('dissented by PID 812 (/System/Library/CoreServices/Finder.app/Contents/MacOS/Finder)')
    const out = await unmountForCopy('darwin', card, m.runner, noWait)
    expect(out.ok).toBe(false)
    expect(!out.ok && out.reason).toContain('Finder')
    expect(m.calls.some((c) => c.includes('force'))).toBe(false)
    expect(m.calls.at(-1)).toBe('mountDisk /dev/disk4')
  })
  it('macOS: waits and tries again, because most programs let go after a moment', async () => {
    const m = macRunner('dissented by PID 812 (/usr/bin/some-program)', 2)
    expect((await unmountForCopy('darwin', card, m.runner, noWait)).ok).toBe(true)
    expect(m.calls).toEqual(['unmountDisk /dev/disk4', 'unmountDisk /dev/disk4', 'unmountDisk /dev/disk4'])
  })
  it('macOS: Spotlight alone may be forced off; it only indexes the card', async () => {
    const mds = '/System/Library/Frameworks/CoreServices.framework/Frameworks/Metadata.framework/Support/mds'
    const m = macRunner(`dissented by PID 301 (${mds})`)
    expect((await unmountForCopy('darwin', card, m.runner, noWait)).ok).toBe(true)
    expect(m.calls.at(-1)).toBe('unmountDisk force /dev/disk4')
  })
  it('macOS: not when another program is in the way as well, or only sounds like Spotlight', async () => {
    const mds = 'dissented by PID 301 (/System/Library/Support/mds)'
    for (const d of [`${mds}\nUnmount was dissented by PID 9 (/usr/bin/cp)`, 'dissented by PID 9 (/Applications/mdsaver)', 'refused for another reason']) {
      const m = macRunner(d)
      expect((await unmountForCopy('darwin', card, m.runner, noWait)).ok, d).toBe(false)
      expect(m.calls.some((c) => c.includes('force')), d).toBe(false)
    }
  })

})

describe('copies with gaps (only when the person chooses it)', () => {
  /** A card whose bytes in [from, to) cannot be read. */
  const bad = (from: number, to: number) => async () => {
    const h = await open(CARD, 'r')
    return {
      read: async (b: Buffer, o: number, l: number, p: number) => {
        if (p < to && from < p + l) throw Object.assign(new Error('I/O'), { code: 'EIO' })
        return h.read(b, o, l, p)
      },
      close: () => h.close()
    } as ReadOnlyCard
  }
  const base = (over: Record<string, unknown> = {}) => ({
    cardBytes: CARD_BYTES,
    partitions: [],
    destFolder: dest(),
    baseName: 'gappy',
    block: MB,
    freeBytes: async () => 10 * 1024 * 1024 * 1024,
    ...over
  })

  it('reads on past one bad 4 KB piece: zeros there, the gap listed, the record says "with gaps"', async () => {
    const o = base({ openCard: bad(2 * MB + 4096, 2 * MB + 8192), gapsAllowed: true })
    const out = await copyCard(o as never)
    expect(out).toMatchObject({ status: 'done', gaps: [{ offset: 2 * MB + 4096, length: 4096 }] })
    if (out.status !== 'done') return
    const copied = readFileSync(out.path)
    expect(copied.subarray(2 * MB + 4096, 2 * MB + 8192).every((v) => v === 0)).toBe(true)
    expect(copied.subarray(0, 2 * MB + 4096).equals(CARD_DATA.subarray(0, 2 * MB + 4096))).toBe(true)
    expect(copied.subarray(2 * MB + 8192).equals(CARD_DATA.subarray(2 * MB + 8192))).toBe(true)
    expect(createHash('sha256').update(copied).digest('hex')).toBe(out.sha256)
    const record = JSON.parse(readFileSync(out.recordPath, 'utf8')) as Record<string, unknown>
    expect(record).toMatchObject({ status: 'with gaps', gaps: [{ offset: 2 * MB + 4096, length: 4096 }] })
  })

  it('without the choice, the same bad spot stops the copy and nothing is kept', async () => {
    const o = base({ openCard: bad(2 * MB, 2 * MB + 4096), gapsAllowed: false })
    const out = await copyCard(o as never)
    expect(out).toMatchObject({ status: 'incomplete', reason: 'read-error', position: 2 * MB })
    expect(readdirSync(o.destFolder)).toEqual([])
  })

  it('a complete copy says "complete" with no gaps', async () => {
    const out = await copyCard(base({ openCard: bad(0, 0), gapsAllowed: true }) as never)
    expect(out).toMatchObject({ status: 'done', gaps: [] })
  })

  it('a file that touches a gap counts as damaged; one that does not, does not', () => {
    const gaps: Array<{ offset: number; length: number }> = []
    addGap(gaps, 100, 50)
    addGap(gaps, 150, 10)
    expect(gaps).toEqual([{ offset: 100, length: 60 }])
    expect(gapsTouching(gaps, 0, 100)).toBe(false)
    expect(gapsTouching(gaps, 0, 101)).toBe(true)
    expect(gapsTouching(gaps, 159, 1)).toBe(true)
    expect(gapsTouching(gaps, 160, 1000)).toBe(false)
  })
})

describe('Windows: the card stays mounted and is read twice', () => {
  const WIN_ID = '\\\\.\\PHYSICALDRIVE2'
  const winDrive = (): Drive => ({ id: WIN_ID, name: 'Reader', size: CARD_BYTES, bus: 'usb', removable: true, system: false, partitions: winPartitions() })
  /** Decodes the PowerShell the helper ran (the last argument, UTF-16LE base64). */
  const scriptOf = (args: string[]): string => Buffer.from(args.at(-1) ?? '', 'base64').toString('utf16le')

  it('the command list: only Write-VolumeCache runs; no unmount, clear, offline, format or partition command', async () => {
    const r = recorder()
    const out = await runWith({ runner: r.runner, platform: 'win32', id: WIN_ID, listDrives: async () => [winDrive()] }, {})
    expect(out.result, JSON.stringify(out.result)).toMatchObject({ status: 'done' })
    expect(out.code).toBe(0)
    expect(out.result).toMatchObject({ status: 'done' })
    const runs = r.calls.filter((c) => c.startsWith('powershell.exe'))
    expect(runs.length).toBe(1)
    const script = scriptOf(runs[0]!.split(' ').slice(1) as string[])
    expect(script).toBe(`Write-VolumeCache -DriveLetter 'E'`)
    expect(r.calls.some((c) => /umount|udisksctl|diskutil|Clear-Disk|Set-Disk|Format-Volume|Remove-Partition|diskpart|Initialize-Disk/i.test(c))).toBe(false)
  })

  it('the progress file says plainly that Windows takes two reads, and shows the second read', async () => {
    const r = recorder()
    const folder = await makeFolder(WORK)
    if (typeof process.getuid === 'function' && process.getuid() === 0) await chown(folder, 65534, 65534)
    await writeCopyJob(folder, { targetId: WIN_ID, targetName: 'Reader', expectedSize: CARD_BYTES, partitions: winPartitions(), destFolder: dest(), baseName: 'two', gapsAllowed: false, token: '7'.repeat(64) }, 'win32')
    await runCopyHelper([jobPaths(folder).job], { platform: 'win32', flashingEnabled: true, listDrives: async () => [winDrive()], runner: r.runner, openDevice: async () => (await open(CARD, 'r')) as never, pollMs: 5 })
    const lines = readFileSync(jobPaths(folder).progress, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { stage: string; text?: string })
    expect(lines.find((l) => l.stage === 'note')?.text).toMatch(/Windows takes two reads/)
    expect(lines.some((l) => l.stage === 'card-check')).toBe(true)
  })

  /** A card held in memory, so a test can change it while the copy runs. */
  const liveCard = (data: Buffer) => async (): Promise<ReadOnlyCard> => ({
    read: async (b, o, l, p) => {
      data.copy(b, o, p, p + l)
      return { bytesRead: l }
    },
    close: async () => undefined
  })
  const copyLive = (data: Buffer, extra: Record<string, unknown> = {}) =>
    copyCard({
      openCard: liveCard(data),
      cardBytes: CARD_BYTES,
      partitions: [],
      destFolder: dest(),
      baseName: 'live',
      freeBytes: async () => 10 * 1024 * 1024 * 1024,
      block: MB,
      twoReads: true,
      flush: async () => undefined,
      ...extra
    } as never)

  it('the card changes between the reads: the first difference is reported; nothing is kept', async () => {
    const data = Buffer.from(CARD_DATA)
    const X = 3 * MB + 7
    const o = copyLive(data, {
      onProgress: (d: number, _t: number, stage: string) => {
        if (stage === 'card-check' && d === MB) data[X] = (data[X] ?? 0) ^ 0xff
      }
    })
    const out = await o
    expect(out).toMatchObject({ status: 'incomplete', reason: 'card-changed', position: X })
    expect(String((out as { message: string }).message)).toMatch(/first difference is at byte/)
  })

  it('the card changes and changes back before the second read: still found, because the copy kept the changed bytes', async () => {
    const data = Buffer.from(CARD_DATA)
    const X = 3 * MB + 7
    const out = await copyLive(data, {
      onProgress: (d: number, _t: number, stage: string) => {
        if (stage === 'reading' && d === MB) data[X] = (data[X] ?? 0) ^ 0xff
        if (stage === 'card-check' && d === MB) data[X] = CARD_DATA[X]!
      }
    })
    expect(out).toMatchObject({ status: 'incomplete', reason: 'card-changed', position: X })
  })

  it('stop during the second read: stopped, nothing kept', async () => {
    const data = Buffer.from(CARD_DATA)
    const ctrl = new AbortController()
    const d = dest()
    const out = await copyCard({
      openCard: liveCard(data),
      cardBytes: CARD_BYTES,
      partitions: [],
      destFolder: d,
      baseName: 'stop2',
      freeBytes: async () => 10 * 1024 * 1024 * 1024,
      block: MB,
      twoReads: true,
      flush: async () => undefined,
      signal: ctrl.signal,
      onProgress: (done: number, _t: number, stage: string) => {
        if (stage === 'card-check' && done >= 2 * MB) ctrl.abort()
      }
    } as never)
    expect(out).toMatchObject({ status: 'incomplete', reason: 'cancelled' })
    expect(readdirSync(d)).toEqual([])
  })

  it('an unchanged card: the copy is kept, after the second read matched', async () => {
    const out = await copyLive(Buffer.from(CARD_DATA))
    expect(out).toMatchObject({ status: 'done', sha256: CARD_SHA })
  })
})

describe('the second read of a Windows copy', () => {
  it('if the card cannot be opened the second time: says so, closes what it opened, keeps nothing', async () => {
    let opens = 0
    let closes = 0
    const d = dest()
    const out = await copyCard({
      openCard: async () => {
        opens++
        if (opens === 2) throw Object.assign(new Error('denied'), { code: 'EACCES' })
        const h = await open(CARD, 'r')
        return {
          read: (b: Buffer, o: number, l: number, p: number) => h.read(b, o, l, p),
          close: async () => {
            closes++
            await h.close()
          }
        }
      },
      cardBytes: CARD_BYTES,
      partitions: [],
      destFolder: d,
      baseName: 'second-open',
      freeBytes: async () => 10 * 1024 * 1024 * 1024,
      block: MB,
      twoReads: true,
      flush: async () => undefined
    } as never)
    expect(out).toMatchObject({ status: 'incomplete', reason: 'read-error' })
    expect(String((out as { message: string }).message)).toMatch(/second time/)
    expect(opens).toBe(2)
    expect(closes).toBe(1)
    expect(readdirSync(d)).toEqual([])
  })
})
