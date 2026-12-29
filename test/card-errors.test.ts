import { describe, expect, it } from 'vitest'
import {
  checkPartition,
  listCheckable,
  MAC_NOTE,
  OUTPUT_CAP,
  type CheckDeps,
  type RunOutcome,
  type Runner
} from '../src/core/card-errors'
import type { Drive } from '../src/core/types'

// A fake runner: records every call and answers with a fixed outcome. No checker is ever started.
function fakeRun(answer: RunOutcome | ((file: string, args: string[]) => RunOutcome)) {
  const calls: { file: string; args: string[] }[] = []
  const run: Runner = async (file, args) => {
    calls.push({ file, args })
    return typeof answer === 'function' ? answer(file, args) : answer
  }
  return { run, calls }
}

function deps(platform: NodeJS.Platform, run: Runner, canRead: (device: string) => Promise<boolean> = async () => true): CheckDeps {
  return { platform, run, canRead, systemRoot: 'C:\\Windows' }
}

const windowsCard: Drive = {
  id: '\\\\.\\PHYSICALDRIVE2',
  name: 'Card Reader',
  size: 64e9,
  bus: 'USB',
  removable: true,
  system: false,
  partitions: [
    { label: 'BOOT', filesystem: 'FAT32', size: 256e6, mountPath: null },
    { label: 'EASYROMS', filesystem: 'exFAT', size: 60e9, mountPath: 'E:\\' },
    { label: null, filesystem: 'NTFS', size: 3e9, mountPath: 'F:\\' }
  ]
}

const linuxCard: Drive = {
  id: '/dev/sdb',
  name: 'Card Reader',
  size: 64e9,
  bus: 'usb',
  removable: true,
  system: false,
  partitions: [
    { label: 'BOOT', filesystem: 'vfat', size: 256e6, mountPath: null, device: '/dev/sdb1' },
    { label: 'EASYROMS', filesystem: 'exfat', size: 60e9, mountPath: '/media/owner/EASYROMS', device: '/dev/sdb2' }
  ]
}

const open = new AbortController().signal

describe('listing', () => {
  it('lists only FAT32 and exFAT partitions, with positions and no paths', () => {
    const list = listCheckable(windowsCard, 'win32')
    expect(list).toEqual([
      { index: 0, label: 'BOOT', shown: 'BOOT', filesystem: 'FAT32', size: 256e6 },
      { index: 1, label: 'EASYROMS', shown: 'EASYROMS', filesystem: 'exFAT', size: 60e9 }
    ])
    for (const item of list) expect(Object.keys(item).sort()).toEqual(['filesystem', 'index', 'label', 'shown', 'size'])
  })

  it('shows the card\'s own name (ROMS2) while the stored label stays EASYROMS', () => {
    const roms2 = {
      ...windowsCard,
      partitions: [{ ...windowsCard.partitions[1]!, label: 'EASYROMS', realLabel: 'ROMS2' }]
    }
    const [item] = listCheckable(roms2, 'win32')
    expect(item).toMatchObject({ label: 'EASYROMS', shown: 'ROMS2' })
  })

  it('maps Linux filesystem names too', () => {
    expect(listCheckable(linuxCard, 'linux').map((p) => p.filesystem)).toEqual(['FAT32', 'exFAT'])
  })

  it("never lists a computer's own drive", () => {
    const own = { ...windowsCard, system: true }
    expect(listCheckable(own, 'win32')).toEqual([])
    const result = checkPartition(own, 0, deps('win32', fakeRun({ kind: 'failed' }).run), open)
    return expect(result).resolves.toMatchObject({ answer: 'could-not-check' })
  })

  it('refuses the system drive before any checker runs', async () => {
    const { run, calls } = fakeRun({ kind: 'exited', code: 0, output: '' })
    const own = { ...linuxCard, system: true }
    const result = await checkPartition(own, 1, deps('linux', run), open)
    expect(result.answer).toBe('could-not-check')
    expect(result.message).toContain('runs your computer')
    expect(calls).toEqual([])
  })
})

describe('Windows (chkdsk, read-only)', () => {
  const cases: [number, string][] = [
    [0, 'no-errors'],
    [1, 'errors-found'],
    [2, 'could-not-check'],
    [3, 'could-not-check'],
    [4, 'could-not-check'],
    [99, 'could-not-check']
  ]
  it.each(cases)('exit code %i means %s', async (code, answer) => {
    const { run } = fakeRun({ kind: 'exited', code, output: '' })
    const result = await checkPartition(windowsCard, 1, deps('win32', run), open)
    expect(result.answer).toBe(answer)
  })

  it('says that errors are a possible reason for an unclear Windows answer', async () => {
    const result = await checkPartition(windowsCard, 1, deps('win32', fakeRun({ kind: 'exited', code: 3, output: '' }).run), open)
    expect(result.message).toMatch(/administrator rights.*or it may have found errors/)
    expect(result.command).toBe('chkdsk E:')
  })

  it('runs chkdsk by full path with only the drive letter', async () => {
    const { run, calls } = fakeRun({ kind: 'exited', code: 0, output: '' })
    await checkPartition(windowsCard, 1, deps('win32', run), open)
    expect(calls).toEqual([{ file: 'C:\\Windows\\System32\\chkdsk.exe', args: ['E:'] }])
  })

  it('gives the person a command to run themselves when it cannot check', async () => {
    const { run } = fakeRun({ kind: 'exited', code: 3, output: '' })
    const result = await checkPartition(windowsCard, 1, deps('win32', run), open)
    expect(result.answer).toBe('could-not-check')
    expect(result.message).toContain('administrator')
    expect(result.command).toBe('chkdsk E:')
  })

  it('reads exit codes, not words, so output in another language gives the same answer', async () => {
    const german = fakeRun({ kind: 'exited', code: 0, output: 'Windows hat das Dateisystem überprüft. Errors found.' })
    expect((await checkPartition(windowsCard, 1, deps('win32', german.run), open)).answer).toBe('no-errors')
    const japanese = fakeRun({ kind: 'exited', code: 1, output: 'ファイル システムに問題が見つかりました。' })
    const found = await checkPartition(windowsCard, 1, deps('win32', japanese.run), open)
    expect(found.answer).toBe('errors-found')
    expect(found.output).toContain('ファイル システム')
  })

  it('refuses a partition with no drive letter and a path that is not a letter', async () => {
    const { run, calls } = fakeRun({ kind: 'exited', code: 0, output: '' })
    const noLetter = { ...windowsCard, partitions: [{ ...windowsCard.partitions[1]!, mountPath: null }] }
    const network = { ...windowsCard, partitions: [{ ...windowsCard.partitions[1]!, mountPath: '\\\\server\\share\\' }] }
    expect((await checkPartition(noLetter, 0, deps('win32', run), open)).answer).toBe('could-not-check')
    expect((await checkPartition(network, 0, deps('win32', run), open)).answer).toBe('could-not-check')
    expect(calls).toEqual([])
  })
})

describe('Linux fsck.fat (FAT32, read-only)', () => {
  const cases: [number, string][] = [
    [0, 'no-errors'],
    [1, 'errors-found'],
    [2, 'could-not-check'],
    [8, 'could-not-check']
  ]
  it.each(cases)('exit code %i means %s', async (code, answer) => {
    const { run } = fakeRun({ kind: 'exited', code, output: '' })
    expect((await checkPartition(linuxCard, 0, deps('linux', run), open)).answer).toBe(answer)
  })

  it('runs fsck.fat -n on the partition, never with a repair option', async () => {
    const { run, calls } = fakeRun({ kind: 'exited', code: 0, output: '' })
    await checkPartition(linuxCard, 0, deps('linux', run), open)
    expect(calls).toEqual([{ file: 'fsck.fat', args: ['-n', '/dev/sdb1'] }])
  })
})

describe('Linux fsck.exfat (exFAT, read-only)', () => {
  const cases: [number, string][] = [
    [0, 'no-errors'],
    [1, 'errors-found'],
    [4, 'errors-found'],
    [2, 'could-not-check'],
    [8, 'could-not-check']
  ]
  it.each(cases)('exit code %i means %s', async (code, answer) => {
    const { run } = fakeRun({ kind: 'exited', code, output: '' })
    expect((await checkPartition(linuxCard, 1, deps('linux', run), open)).answer).toBe(answer)
  })

  it('runs fsck.exfat -n on the partition', async () => {
    const { run, calls } = fakeRun({ kind: 'exited', code: 0, output: '' })
    await checkPartition(linuxCard, 1, deps('linux', run), open)
    expect(calls).toEqual([{ file: 'fsck.exfat', args: ['-n', '/dev/sdb2'] }])
  })

  it('says the result may be affected when the partition is open on this computer', async () => {
    const { run } = fakeRun({ kind: 'exited', code: 1, output: '' })
    const result = await checkPartition(linuxCard, 1, deps('linux', run), open)
    expect(result.mayBeAffected).toBe(true)
    expect(result.message).toContain("aren't really there")
    // A clean answer isn't put in doubt: an open card can only add errors.
    const clean = await checkPartition(linuxCard, 1, deps('linux', fakeRun({ kind: 'exited', code: 0, output: '' }).run), open)
    expect(clean).toMatchObject({ answer: 'no-errors', mayBeAffected: false })
    expect((await checkPartition(linuxCard, 0, deps('linux', run), open)).mayBeAffected).toBe(false)
  })
})

describe('macOS', () => {
  it('is left out in this version, and runs nothing', async () => {
    const { run, calls } = fakeRun({ kind: 'exited', code: 0, output: '' })
    const result = await checkPartition(linuxCard, 0, deps('darwin', run), open)
    expect(result).toMatchObject({ answer: 'could-not-check', message: `Could not check. ${MAC_NOTE}` })
    expect(calls).toEqual([])
    // Mac partitions are listed for the First Aid steps; the check itself never runs.
    expect(listCheckable(linuxCard, 'darwin').length).toBeGreaterThan(0)
  })
})

describe('refusals and failures', () => {
  it('refuses to run without the rights to read the partition, and gives a command to run', async () => {
    const { run, calls } = fakeRun({ kind: 'exited', code: 0, output: '' })
    const result = await checkPartition(linuxCard, 0, deps('linux', run, async () => false), open)
    expect(result.answer).toBe('could-not-check')
    expect(result.message).toContain('administrator rights')
    expect(result.command).toBe('sudo fsck.fat -n /dev/sdb1')
    expect(calls).toEqual([])
  })

  it('reports a missing tool as a failure, never as success', async () => {
    const { run } = fakeRun({ kind: 'missing' })
    const result = await checkPartition(linuxCard, 1, deps('linux', run), open)
    expect(result.answer).toBe('could-not-check')
    expect(result.message).toContain("doesn't have")
  })

  it('reports a cancel as could not check', async () => {
    const { run } = fakeRun({ kind: 'cancelled' })
    expect((await checkPartition(linuxCard, 1, deps('linux', run), open)).answer).toBe('could-not-check')
  })

  it('does not start a checker when the person has already cancelled', async () => {
    const { run, calls } = fakeRun({ kind: 'exited', code: 0, output: '' })
    const stopped = new AbortController()
    stopped.abort()
    const result = await checkPartition(linuxCard, 1, deps('linux', run), stopped.signal)
    expect(result.answer).toBe('could-not-check')
    expect(calls).toEqual([])
  })

  it('reports a time-out as could not check', async () => {
    const { run } = fakeRun({ kind: 'timed-out' })
    const result = await checkPartition(windowsCard, 1, deps('win32', run), open)
    expect(result.answer).toBe('could-not-check')
    expect(result.message).toContain('longer than ten minutes')
  })

  it('reports a checker that fails to run as could not check', async () => {
    const { run } = fakeRun({ kind: 'failed' })
    expect((await checkPartition(linuxCard, 1, deps('linux', run), open)).answer).toBe('could-not-check')
  })
})

describe('a card that goes away, or has no rights', () => {
  // Partition 0 of linuxCard is FAT32 (fsck.fat); partition 1 is exFAT (fsck.exfat).
  it.each([
    ['fsck.fat', 0],
    ['fsck.exfat', 1]
  ])('a card pulled out during %s (operational error, exit 8) is could not check, never no errors', async (tool, index) => {
    const { run, calls } = fakeRun({ kind: 'exited', code: 8, output: 'fsck: unable to open device' })
    const result = await checkPartition(linuxCard, index, deps('linux', run), open)
    expect(calls[0]!.file).toBe(tool)
    expect(result.answer).toBe('could-not-check')
    expect(result.message).not.toMatch(/no errors/i)
  })

  it('a partition that has left the card is reported, and no checker is started', async () => {
    const { run, calls } = fakeRun({ kind: 'exited', code: 0, output: '' })
    const result = await checkPartition(linuxCard, 9, deps('linux', run), open)
    expect(result.answer).toBe('could-not-check')
    expect(calls).toEqual([])
  })

  it('Windows without the rights to check says so, and gives the command to run as administrator', async () => {
    const { run } = fakeRun({ kind: 'exited', code: 2, output: 'Access is denied.' })
    const result = await checkPartition(windowsCard, 1, deps('win32', run), open)
    expect(result.answer).toBe('could-not-check')
    expect(result.message).toMatch(/administrator/i)
    expect(result.command).toMatch(/^chkdsk [A-Z]:$/)
  })
})

describe('output', () => {
  it('keeps at most 1 MB and still decides from the exit code', async () => {
    const big = 'x'.repeat(OUTPUT_CAP + 500_000)
    const { run } = fakeRun({ kind: 'exited', code: 0, output: big })
    const result = await checkPartition(linuxCard, 1, deps('linux', run), open)
    expect(result.answer).toBe('no-errors')
    expect(result.outputTruncated).toBe(true)
    expect(Buffer.byteLength(result.output, 'utf8')).toBeLessThanOrEqual(OUTPUT_CAP)
  })

  it('keeps short output whole', async () => {
    const { run } = fakeRun({ kind: 'exited', code: 1, output: 'fsck.exfat: 2 errors\n' })
    const result = await checkPartition(linuxCard, 1, deps('linux', run), open)
    expect(result).toMatchObject({ answer: 'errors-found', outputTruncated: false, output: 'fsck.exfat: 2 errors\n' })
  })

  it("removes the card's own device name and folder before the window sees the output", async () => {
    const { run } = fakeRun({
      kind: 'exited',
      code: 1,
      output: 'checking /dev/sdb2 mounted on /media/owner/EASYROMS\n'
    })
    const result = await checkPartition(linuxCard, 1, deps('linux', run), open)
    expect(result.output).not.toContain('/dev/sdb2')
    expect(result.output).not.toContain('/media/owner/EASYROMS')
    expect(result.output).toContain('[the card]')
  })
})

describe('refused targets never reach a checker', () => {
  const refused: [string, Drive, number][] = [
    ['a device name with a shell separator', { ...linuxCard, partitions: [{ ...linuxCard.partitions[0]!, device: '/dev/sdb1;reboot' }] }, 0],
    ['a partition on another disk', { ...linuxCard, partitions: [{ ...linuxCard.partitions[0]!, device: '/dev/sdc1' }] }, 0],
    ['a path that climbs out of /dev', { ...linuxCard, partitions: [{ ...linuxCard.partitions[0]!, device: '/dev/sdb1/../../tmp/x' }] }, 0],
    ['no device name', { ...linuxCard, partitions: [{ ...linuxCard.partitions[0]!, device: null }] }, 0],
    ['a disk name that is not a disk', { ...linuxCard, id: '/dev/sdb; rm -rf x' }, 0],
    ['an index past the end', linuxCard, 7],
    ['a negative index', linuxCard, -1],
    ['a fractional index', linuxCard, 0.5]
  ]
  it.each(refused)('refuses %s', async (_name, drive, index) => {
    const { run, calls } = fakeRun({ kind: 'exited', code: 0, output: '' })
    const result = await checkPartition(drive, index, deps('linux', run), open)
    expect(result.answer).toBe('could-not-check')
    expect(calls).toEqual([])
  })

  it('refuses a partition that is not FAT32 or exFAT', async () => {
    const { run, calls } = fakeRun({ kind: 'exited', code: 0, output: '' })
    const result = await checkPartition(windowsCard, 2, deps('win32', run), open)
    expect(result.message).toContain('Only FAT32 and exFAT')
    expect(calls).toEqual([])
  })
})

describe('no repair option is ever passed', () => {
  it('uses only read-only arguments on every system and every answer', async () => {
    const repairFlags = /^(\/[frxb]|-[ayrp]|--repair|\/scan|\/spotfix)$/i
    const allCalls: string[][] = []
    const scenarios: [NodeJS.Platform, Drive, number][] = [
      ['win32', windowsCard, 1],
      ['linux', linuxCard, 0],
      ['linux', linuxCard, 1]
    ]
    for (const [platform, drive, index] of scenarios) {
      for (const code of [0, 1, 2, 3, 4]) {
        const { run, calls } = fakeRun({ kind: 'exited', code, output: '' })
        await checkPartition(drive, index, deps(platform, run), open)
        for (const call of calls) allCalls.push(call.args)
      }
    }
    expect(allCalls.length).toBeGreaterThan(0)
    for (const args of allCalls) for (const arg of args) expect(arg).not.toMatch(repairFlags)
  })
})
