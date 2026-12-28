import { describe, expect, it } from 'vitest'
import { ejectDrive, mountedPartitions, type CommandResult, type CommandRunner } from '../src/core/eject'
import type { Drive } from '../src/core/types'

interface Call {
  file: string
  args: string[]
  timeout: number
}

/** A fake runner. The handler returns the output, or an error with stdout, stderr or a timeout. */
function fakeRunner(handler: (file: string, args: string[]) => CommandResult | Error): {
  runner: CommandRunner
  calls: Call[]
} {
  const calls: Call[] = []
  const runner: CommandRunner = async (file, args, options) => {
    calls.push({ file, args, timeout: options.timeout })
    const result = handler(file, args)
    if (result instanceof Error) throw result
    return result
  }
  return { runner, calls }
}

/** An error the way a failed command looks: with its output attached. */
function failed(message: string, output: Partial<CommandResult> = {}, extra: Record<string, unknown> = {}): Error {
  return Object.assign(new Error(message), { stdout: '', stderr: '', ...output }, extra)
}

const CARD: Drive = {
  id: '',
  name: 'SD card',
  size: 32_000_000_000,
  bus: 'usb',
  removable: true,
  system: false,
  partitions: []
}
const drive = (id: string, overrides: Partial<Drive> = {}): Drive => ({ ...CARD, id, ...overrides })

const MAC_ID = '/dev/disk4'
const LINUX_ID = '/dev/sdb'
const WINDOWS_ID = '\\\\.\\PHYSICALDRIVE2'

/** An lsblk answer for a disk with the given partitions. A partition is mounted when it has a mount point. */
function lsblk(parts: { path: string; mountpoints: (string | null)[] }[], disk = LINUX_ID): string {
  return JSON.stringify({
    blockdevices: [
      {
        path: disk,
        type: 'disk',
        mountpoints: [null],
        children: parts.map((p) => ({ ...p, type: 'part' }))
      }
    ]
  })
}

/** A runner's lsblk: the first answer shows the mounts; every later one (the check after the unmounts) shows none. */
function lsblkBeforeAndAfter(parts: { path: string; mountpoints: (string | null)[] }[]): () => string {
  let n = 0
  return () => {
    n++
    return n === 1 ? lsblk(parts) : lsblk(parts.map((p) => ({ ...p, mountpoints: [null] })))
  }
}

describe('ejecting: checks that come first', () => {
  it('refuses a drive that fails checkDrive, and runs nothing', async () => {
    const { runner, calls } = fakeRunner(() => ({ stdout: '', stderr: '' }))
    expect(await ejectDrive(drive(MAC_ID, { system: true }), 'darwin', runner)).toEqual({ status: 'failed' })
    expect(await ejectDrive(drive(MAC_ID, { removable: false }), 'darwin', runner)).toEqual({ status: 'failed' })
    expect(await ejectDrive(drive(MAC_ID, { bus: 'pci' }), 'darwin', runner)).toEqual({ status: 'failed' })
    expect(calls).toEqual([])
  })

  it('the sample card is done without running anything, on every system', async () => {
    for (const platform of ['darwin', 'linux', 'win32'] as const) {
      const { runner, calls } = fakeRunner(() => {
        throw new Error('must not run')
      })
      expect(await ejectDrive(drive('sample'), platform, runner), platform).toEqual({ status: 'done' })
      expect(calls, platform).toEqual([])
    }
  })

  it('an unknown platform fails without running anything', async () => {
    const { runner, calls } = fakeRunner(() => ({ stdout: '', stderr: '' }))
    expect(await ejectDrive(drive(MAC_ID), 'freebsd' as NodeJS.Platform, runner)).toEqual({ status: 'failed' })
    expect(calls).toEqual([])
  })

  it.each([
    ['darwin', '/dev/disk4s1'],
    ['darwin', '/dev/disk4; rm -rf /'],
    ['darwin', 'disk4'],
    ['darwin', '/dev/disk'],
    ['linux', '/dev/sda1'],
    ['linux', '/dev/sdb; reboot'],
    ['linux', '/dev/mapper/crypt'],
    ['win32', '\\\\.\\PHYSICALDRIVE2 && calc'],
    ['win32', '\\\\.\\C:'],
    ['win32', 'PHYSICALDRIVE2']
  ] as const)('a bad id fails before any command runs: %s on %s', async (platform, id) => {
    const { runner, calls } = fakeRunner(() => ({ stdout: 'EJECTED', stderr: '' }))
    expect(await ejectDrive(drive(id), platform, runner)).toEqual({ status: 'failed' })
    expect(calls).toEqual([])
  })
})

describe('ejecting on macOS', () => {
  it('runs diskutil eject on the disk, with no shell and a 30 second timeout', async () => {
    const { runner, calls } = fakeRunner(() => ({ stdout: 'Disk /dev/disk4 ejected\n', stderr: '' }))
    expect(await ejectDrive(drive(MAC_ID), 'darwin', runner)).toEqual({ status: 'done' })
    expect(calls).toEqual([
      { file: '/usr/sbin/diskutil', args: ['eject', '/dev/disk4'], timeout: 30_000 },
      { file: '/sbin/mount', args: [], timeout: 30_000 }
    ])
  })

  it('does not say safe while a volume of the disk is still in the mount table', async () => {
    const { runner } = fakeRunner((file) =>
      file === '/sbin/mount'
        ? { stdout: '/dev/disk4s1 on /Volumes/RK (msdos, local)\n/dev/disk5s1 on /Volumes/Other (msdos)\n', stderr: '' }
        : { stdout: 'Disk /dev/disk4 ejected\n', stderr: '' }
    )
    expect(await ejectDrive(drive(MAC_ID), 'darwin', runner)).toEqual({ status: 'failed' })
  })

  it('does not match a different disk whose number starts the same way', async () => {
    const { runner } = fakeRunner((file) =>
      file === '/sbin/mount'
        ? { stdout: '/dev/disk41s1 on /Volumes/Big (apfs, local)\n', stderr: '' }
        : { stdout: '', stderr: '' }
    )
    expect(await ejectDrive(drive(MAC_ID), 'darwin', runner)).toEqual({ status: 'done' })
  })

  it('says failed when the mount table cannot be read, rather than saying safe', async () => {
    const { runner } = fakeRunner((file) => (file === '/sbin/mount' ? failed('mount: failed') : { stdout: '', stderr: '' }))
    expect(await ejectDrive(drive(MAC_ID), 'darwin', runner)).toEqual({ status: 'failed' })
  })

  it('says in-use when the output says the disk is in use', async () => {
    const { runner } = fakeRunner(() => failed('Command failed', { stderr: 'Disk is in use' }))
    expect(await ejectDrive(drive(MAC_ID), 'darwin', runner)).toEqual({ status: 'in-use' })
  })

  it("says in-use when the output says a volume couldn't be unmounted", async () => {
    const { runner } = fakeRunner(() => failed('Command failed', { stdout: "Volume couldn’t be unmounted" }))
    expect(await ejectDrive(drive(MAC_ID), 'darwin', runner)).toEqual({ status: 'in-use' })
  })

  it('says failed for any other error', async () => {
    const { runner } = fakeRunner(() => failed('Command failed', { stderr: 'No such disk' }))
    expect(await ejectDrive(drive(MAC_ID), 'darwin', runner)).toEqual({ status: 'failed' })
  })

  it('says failed when the command times out', async () => {
    const { runner } = fakeRunner(() => failed('timed out', {}, { killed: true, signal: 'SIGTERM' }))
    expect(await ejectDrive(drive(MAC_ID), 'darwin', runner)).toEqual({ status: 'failed' })
  })
})

describe('ejecting on Linux', () => {
  it('unmounts each mounted partition, then powers off the drive', async () => {
    const listing = lsblkBeforeAndAfter([
      { path: '/dev/sdb1', mountpoints: ['/media/a'] },
      { path: '/dev/sdb2', mountpoints: [null] },
      { path: '/dev/sdb3', mountpoints: ['/media/b'] }
    ])
    const { runner, calls } = fakeRunner((file) => {
      if (file === 'lsblk') return { stdout: listing(), stderr: '' }
      return { stdout: '', stderr: '' }
    })
    expect(await ejectDrive(drive(LINUX_ID), 'linux', runner)).toEqual({ status: 'done' })
    expect(calls).toEqual([
      { file: 'lsblk', args: ['--json', '--output', 'PATH,TYPE,MOUNTPOINTS', '/dev/sdb'], timeout: 30_000 },
      { file: 'udisksctl', args: ['unmount', '-b', '/dev/sdb1'], timeout: 30_000 },
      { file: 'udisksctl', args: ['unmount', '-b', '/dev/sdb3'], timeout: 30_000 },
      { file: 'lsblk', args: ['--json', '--output', 'PATH,TYPE,MOUNTPOINTS', '/dev/sdb'], timeout: 30_000 },
      { file: 'udisksctl', args: ['power-off', '-b', '/dev/sdb'], timeout: 30_000 }
    ])
  })

  it('says failed, and does not power off, when a partition is still mounted after every unmount said it worked', async () => {
    let listings = 0
    const { runner, calls } = fakeRunner((file, args) => {
      if (file === 'lsblk') {
        listings++
        // The first listing shows the mount; the check after the unmount still shows it.
        return { stdout: lsblk([{ path: '/dev/sdb1', mountpoints: ['/media/a'] }]), stderr: '' }
      }
      if (args[0] === 'unmount') return { stdout: 'Unmounted /dev/sdb1.', stderr: '' }
      return { stdout: '', stderr: '' }
    })
    expect(await ejectDrive(drive(LINUX_ID), 'linux', runner)).toEqual({ status: 'failed' })
    expect(listings).toBe(2)
    expect(calls.some((c) => c.args[0] === 'power-off')).toBe(false)
  })

  it('says failed when the check after the unmounts cannot be read', async () => {
    let listings = 0
    const { runner } = fakeRunner((file, args) => {
      if (file === 'lsblk') {
        listings++
        if (listings === 1) return { stdout: lsblk([{ path: '/dev/sdb1', mountpoints: ['/media/a'] }]), stderr: '' }
        return failed('lsblk: gone')
      }
      if (args[0] === 'unmount') return { stdout: '', stderr: '' }
      return { stdout: '', stderr: '' }
    })
    expect(await ejectDrive(drive(LINUX_ID), 'linux', runner)).toEqual({ status: 'failed' })
  })

  it('powers off when nothing is mounted', async () => {
    const { runner, calls } = fakeRunner((file) =>
      file === 'lsblk' ? { stdout: lsblk([{ path: '/dev/sdb1', mountpoints: [null] }]), stderr: '' } : { stdout: '', stderr: '' }
    )
    expect(await ejectDrive(drive(LINUX_ID), 'linux', runner)).toEqual({ status: 'done' })
    expect(calls.map((c) => [c.file, ...c.args])).toEqual([
      ['lsblk', '--json', '--output', 'PATH,TYPE,MOUNTPOINTS', '/dev/sdb'],
      ['lsblk', '--json', '--output', 'PATH,TYPE,MOUNTPOINTS', '/dev/sdb'],
      ['udisksctl', 'power-off', '-b', '/dev/sdb']
    ])
  })

  it('says in-use when an unmount reports the target is busy, and does not power off', async () => {
    const { runner, calls } = fakeRunner((file, args) => {
      if (file === 'lsblk') return { stdout: lsblk([{ path: '/dev/sdb1', mountpoints: ['/media/a'] }]), stderr: '' }
      if (args[0] === 'unmount') return failed('Error', { stderr: 'Error unmounting /dev/sdb1: Target is busy.' })
      return { stdout: '', stderr: '' }
    })
    expect(await ejectDrive(drive(LINUX_ID), 'linux', runner)).toEqual({ status: 'in-use' })
    expect(calls.some((c) => c.args[0] === 'power-off')).toBe(false)
  })

  it('says failed when an unmount fails for another reason', async () => {
    const { runner } = fakeRunner((file, args) => {
      if (file === 'lsblk') return { stdout: lsblk([{ path: '/dev/sdb1', mountpoints: ['/media/a'] }]), stderr: '' }
      if (args[0] === 'unmount') return failed('Error', { stderr: 'Not authorized' })
      return { stdout: '', stderr: '' }
    })
    expect(await ejectDrive(drive(LINUX_ID), 'linux', runner)).toEqual({ status: 'failed' })
  })

  it('still says done when the power-off fails after every unmount worked', async () => {
    const listing = lsblkBeforeAndAfter([{ path: '/dev/sdb1', mountpoints: ['/media/a'] }])
    const { runner } = fakeRunner((file, args) => {
      if (file === 'lsblk') return { stdout: listing(), stderr: '' }
      if (args[0] === 'power-off') return failed('Error', { stderr: 'Target is busy' })
      return { stdout: '', stderr: '' }
    })
    expect(await ejectDrive(drive(LINUX_ID), 'linux', runner)).toEqual({ status: 'done' })
  })

  it('says failed when lsblk fails or prints something that is not JSON', async () => {
    const broken = fakeRunner(() => failed('lsblk: not found'))
    expect(await ejectDrive(drive(LINUX_ID), 'linux', broken.runner)).toEqual({ status: 'failed' })
    const notJson = fakeRunner(() => ({ stdout: 'not json', stderr: '' }))
    expect(await ejectDrive(drive(LINUX_ID), 'linux', notJson.runner)).toEqual({ status: 'failed' })
    expect(notJson.calls.map((c) => c.file)).toEqual(['lsblk'])
  })

  it('says failed when a mounted device has a name outside the pattern, and unmounts nothing', async () => {
    const { runner, calls } = fakeRunner((file) =>
      file === 'lsblk'
        ? { stdout: lsblk([{ path: '/dev/mapper/crypt', mountpoints: ['/mnt/x'] }]), stderr: '' }
        : { stdout: '', stderr: '' }
    )
    expect(await ejectDrive(drive(LINUX_ID), 'linux', runner)).toEqual({ status: 'failed' })
    expect(calls.map((c) => c.file)).toEqual(['lsblk'])
  })

  it('says failed when an unmount times out', async () => {
    const { runner } = fakeRunner((file, args) => {
      if (file === 'lsblk') return { stdout: lsblk([{ path: '/dev/sdb1', mountpoints: ['/media/a'] }]), stderr: '' }
      if (args[0] === 'unmount') return failed('timed out', {}, { killed: true, code: 'ETIMEDOUT' })
      return { stdout: '', stderr: '' }
    })
    expect(await ejectDrive(drive(LINUX_ID), 'linux', runner)).toEqual({ status: 'failed' })
  })
})

describe('mountedPartitions', () => {
  it('finds the mounted partitions under the disk, however deep', () => {
    const json = JSON.stringify({
      blockdevices: [
        {
          path: '/dev/mmcblk1',
          type: 'disk',
          mountpoints: [null],
          children: [
            { path: '/dev/mmcblk1p1', type: 'part', mountpoints: ['/boot'] },
            { path: '/dev/mmcblk1p2', type: 'part', mountpoints: [null] },
            { path: '/dev/mmcblk1p3', type: 'part', mountpoints: [null, '/media/x'] }
          ]
        }
      ]
    })
    expect(mountedPartitions(json, '/dev/mmcblk1')).toEqual(['/dev/mmcblk1p1', '/dev/mmcblk1p3'])
  })

  it('returns null for output that is not lsblk output', () => {
    expect(mountedPartitions('{}', '/dev/sdb')).toBeNull()
    expect(mountedPartitions('[1,2', '/dev/sdb')).toBeNull()
  })
})

describe('ejecting on Windows', () => {
  /** Decodes the -EncodedCommand argument back into the script text. */
  function scriptOf(args: string[]): string {
    const encoded = args[args.indexOf('-EncodedCommand') + 1]!
    return Buffer.from(encoded, 'base64').toString('utf16le')
  }

  it('runs PowerShell with the disk number as the only value that changes', async () => {
    const { runner, calls } = fakeRunner(() => ({ stdout: 'EJECTED\r\n', stderr: '' }))
    expect(await ejectDrive(drive(WINDOWS_ID), 'win32', runner)).toEqual({ status: 'done' })
    expect(calls).toHaveLength(1)
    expect(calls[0]!.file).toBe('powershell.exe')
    expect(calls[0]!.args.slice(0, 3)).toEqual(['-NoProfile', '-NonInteractive', '-EncodedCommand'])
    expect(calls[0]!.timeout).toBe(30_000)
    const script = scriptOf(calls[0]!.args)
    expect(script).toContain('$number = 2\n')
    expect(script).toContain('Get-Partition -DiskNumber $number')
    expect(script).toContain("InvokeVerb('Eject')")
    expect(script).toContain('NameSpace(17)')
  })

  it('says in-use when the volumes are still there after the wait', async () => {
    const { runner } = fakeRunner(() => ({ stdout: 'IN-USE\n', stderr: '' }))
    expect(await ejectDrive(drive(WINDOWS_ID), 'win32', runner)).toEqual({ status: 'in-use' })
  })

  it('says failed when the disk has no drive letters', async () => {
    const { runner } = fakeRunner(() => ({ stdout: 'NO-VOLUMES\n', stderr: '' }))
    expect(await ejectDrive(drive(WINDOWS_ID), 'win32', runner)).toEqual({ status: 'failed' })
  })

  it('says failed for unexpected output, a PowerShell error, or a timeout', async () => {
    const odd = fakeRunner(() => ({ stdout: 'hello', stderr: '' }))
    expect(await ejectDrive(drive(WINDOWS_ID), 'win32', odd.runner)).toEqual({ status: 'failed' })
    const error = fakeRunner(() => failed('PowerShell failed', { stderr: 'access denied' }))
    expect(await ejectDrive(drive(WINDOWS_ID), 'win32', error.runner)).toEqual({ status: 'failed' })
    const slow = fakeRunner(() => failed('timed out', { stdout: 'EJECTED' }, { killed: true, code: 'ETIMEDOUT' }))
    expect(await ejectDrive(drive(WINDOWS_ID), 'win32', slow.runner)).toEqual({ status: 'failed' })
  })

  it('takes the number from a different disk id as its own integer', async () => {
    const { runner, calls } = fakeRunner(() => ({ stdout: 'EJECTED', stderr: '' }))
    await ejectDrive(drive('\\\\.\\PHYSICALDRIVE12'), 'win32', runner)
    expect(scriptOf(calls[0]!.args)).toContain('$number = 12\n')
  })
})
