/**
 * Making a games card. Every command is a fake runner; the "card" is a folder in the OS temporary folder and the drive
 * list is fake. Nothing here touches a real disk, and no program listed in the commands is ever run.
 */
import { mkdtemp, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Drive, Partition } from '../src/core/types'
import type { CommandRunner } from '../src/core/flash/platform'
import { checkFormatTarget, formatGamesCard, checkFormattedCard, type FormatDeps, type FormatRequest, type FormatTarget } from '../src/core/flash/format'
import { NOT_PERMITTED_TEXT } from '../src/core/flash/mac-access-words'
import {
  DEFAULT_GAMES_LABEL,
  folderProblem,
  linuxPartitionDevice,
  linuxSteps,
  macStep,
  normalizeLabel,
  topLevelFolders,
  WINDOWS_BUS_LINE,
  windowsScript,
  windowsStep
} from '../src/core/flash/format-plan'
import { createJobFolder, jobPaths } from '../src/core/flash/job'
import { writeFormatJob, formatDigest, validateFormatJob, FORMAT_KIND, FORMAT_JOB_VERSION, type FormatJobFields } from '../src/core/flash/format-job'
import { formatInHelper, runFormatHelper, type FormatHelperDeps } from '../src/core/flash/format-helper'
import { readFormatJob } from '../src/core/flash/format-job'

const MB = 1024 * 1024
const GB = 1024 * MB
const CARD_SIZE = 16 * GB
const SYSTEM_SIZE = 32 * GB
const LINUX_CARD = '/dev/sdb'
const MAC_CARD = '/dev/disk4'
const WIN_CARD = '\\\\.\\PHYSICALDRIVE2'

let ROOT = ''
const SCRATCH = realpathSync.native(tmpdir())

beforeAll(async () => {
  ROOT = await mkdtemp(join(SCRATCH, 'format-test-'))
})
afterAll(async () => {
  if (ROOT) await rm(ROOT, { recursive: true, force: true })
})

function part(label: string | null, filesystem: string | null, size: number, mountPath: string | null = null, device: string | null = null): Partition {
  const p: Partition = { label, filesystem, size, mountPath }
  if (device !== null) p.device = device
  return p
}

function card(id: string, name: string, size: number, partitions: Partition[], extra: Partial<Drive> = {}): Drive {
  return { id, name, size, bus: 'usb', removable: true, system: false, partitions, ...extra }
}

/** The card the person confirmed: one partition, not mounted, sizes as the computer reports them. */
function targetFor(platform: NodeJS.Platform): FormatTarget {
  const id = platform === 'win32' ? WIN_CARD : platform === 'darwin' ? MAC_CARD : LINUX_CARD
  const dev = platform === 'linux' ? `${LINUX_CARD}1` : null
  return { id, name: 'SD Card Reader', size: CARD_SIZE, partitions: [part('SPARE', 'vfat', CARD_SIZE - 4 * MB, null, dev)] }
}

const SYSTEM_CARD = { size: SYSTEM_SIZE, partitions: [part('BOOT', 'vfat', 256 * MB), part('EASYROMS', 'exfat', SYSTEM_SIZE - 512 * MB)] }

describe('label and folder rules', () => {
  it('accepts plain names and upper-cases them', () => {
    expect(normalizeLabel('roms2')).toBe('ROMS2')
    expect(normalizeLabel(' Games_1 ')).toBe('GAMES_1')
    expect(normalizeLabel(DEFAULT_GAMES_LABEL)).toBe('ROMS2')
  })

  it('refuses EASYROMS, long names, spaces and anything that could add arguments', () => {
    expect(normalizeLabel('EASYROMS')).toBeNull()
    expect(normalizeLabel('easyroms')).toBeNull()
    expect(normalizeLabel('TWELVECHARS1')).toBeNull()
    expect(normalizeLabel('ROMS 2')).toBeNull()
    expect(normalizeLabel('ROMS2 -x')).toBeNull()
    expect(normalizeLabel('A;rm')).toBeNull()
    expect(normalizeLabel('"ROMS"')).toBeNull()
    expect(normalizeLabel('ROMS\n2')).toBeNull()
    expect(normalizeLabel('')).toBeNull()
  })

  it('refuses folder names Windows reserves or that the card cannot hold', () => {
    expect(folderProblem('gba')).toBeNull()
    expect(folderProblem('pico-8')).toBeNull()
    expect(folderProblem('con')).not.toBeNull()
    expect(folderProblem('NUL.txt')).not.toBeNull()
    expect(folderProblem('a.')).not.toBeNull()
    expect(folderProblem('x y')).not.toBeNull()
    expect(folderProblem('..')).not.toBeNull()
  })

  it('keeps the top-level folders only, sorted and without duplicates', () => {
    const picked = topLevelFolders(['gba', 'pico-8/carts', 'gba', 'nes', 'con'])
    expect(picked.folders).toEqual(['gba', 'nes', 'pico-8'])
    expect(picked.left).toEqual(['con'])
  })
})

describe('exact commands per system', () => {
  it('Linux: sfdisk with fixed arguments and an MBR table of one type-7 partition', () => {
    const steps = linuxSteps({ id: LINUX_CARD, label: 'ROMS2', size: CARD_SIZE }, '/usr/sbin/mkfs.exfat')
    expect(steps.partition.file).toBe('/usr/sbin/sfdisk')
    expect(steps.partition.args).toEqual(['--wipe', 'always', LINUX_CARD])
    expect(steps.partition.input).toBe('label: dos\n,,7\n')
  })

  it('Linux: mkfs.exfat gets the label and the partition, never the disk', () => {
    const steps = linuxSteps({ id: LINUX_CARD, label: 'ROMS2', size: CARD_SIZE }, '/usr/sbin/mkfs.exfat')
    expect(steps.mkfs('/dev/sdb1')).toEqual({ file: '/usr/sbin/mkfs.exfat', args: ['-n', 'ROMS2', '/dev/sdb1'], timeout: 20 * 60_000 })
  })

  it('Linux: partition names follow each disk kind (sdb1, mmcblk0p1, nvme0n1p1)', () => {
    expect(linuxPartitionDevice('/dev/sdb')).toBe('/dev/sdb1')
    expect(linuxPartitionDevice('/dev/mmcblk0')).toBe('/dev/mmcblk0p1')
    expect(linuxPartitionDevice('/dev/nvme0n1')).toBe('/dev/nvme0n1p1')
    expect(linuxPartitionDevice('/dev/sdb; rm -rf /')).toBeNull()
  })

  it('Linux: a partition that is not the one expected is refused before mkfs', () => {
    const steps = linuxSteps({ id: LINUX_CARD, label: 'ROMS2', size: CARD_SIZE }, '/usr/sbin/mkfs.exfat')
    expect(() => steps.mkfs('/dev/sdc1')).toThrow(RangeError)
  })

  it('Linux: refuses a disk id that tries to add arguments, and a label that does', () => {
    expect(() => linuxSteps({ id: '/dev/sdb -x', label: 'ROMS2', size: CARD_SIZE }, '/usr/sbin/mkfs.exfat')).toThrow(RangeError)
    expect(() => linuxSteps({ id: LINUX_CARD, label: 'ROMS2 -x', size: CARD_SIZE }, '/usr/sbin/mkfs.exfat')).toThrow(RangeError)
    expect(() => linuxSteps({ id: LINUX_CARD, label: 'ROMS2', size: 0 }, '/usr/sbin/mkfs.exfat')).toThrow(RangeError)
  })

  it('macOS: diskutil partitionDisk with MBR and ExFAT, named without /dev/', () => {
    expect(macStep({ id: MAC_CARD, label: 'ROMS2', size: CARD_SIZE })).toEqual({
      file: '/usr/sbin/diskutil',
      args: ['partitionDisk', 'disk4', '1', 'MBRFormat', 'ExFAT', 'ROMS2', 'R'],
      timeout: 20 * 60_000
    })
  })

  it('macOS: refuses a disk id with anything but /dev/diskN', () => {
    expect(() => macStep({ id: '/dev/disk4 s1', label: 'ROMS2', size: CARD_SIZE })).toThrow(RangeError)
    expect(() => macStep({ id: '/dev/rdisk4', label: 'ROMS2', size: CARD_SIZE })).toThrow(RangeError)
  })

  it('Windows: script checks size, bus and system flags, then clears, partitions and formats', () => {
    const script = windowsScript({ id: WIN_CARD, label: 'ROMS2', size: CARD_SIZE })
    expect(script).toContain('Get-Disk -Number 2')
    expect(script).toContain(`-ne ${CARD_SIZE}) { Write-Output 'REFUSED-SIZE'; exit 3 }`)
    expect(script).toContain("@('USB','SD','MMC')")
    expect(script).toContain('IsSystem -or $d.IsBoot')
    expect(script).toContain("Initialize-Disk -Number 2 -PartitionStyle MBR")
    expect(script).toContain("Format-Volume -Partition $p -FileSystem exFAT -NewFileSystemLabel 'ROMS2'")
  })

  it('Windows: the bus line is there once, so the virtual-disk test can widen it', () => {
    const script = windowsScript({ id: WIN_CARD, label: 'ROMS2', size: CARD_SIZE })
    expect(script.split(WINDOWS_BUS_LINE).length - 1).toBe(1)
    expect(WINDOWS_BUS_LINE).toContain("@('USB','SD','MMC')")
  })

  it('Windows: a drive letter is given only after the format, so Explorer offers no format prompt', () => {
    const script = windowsScript({ id: WIN_CARD, label: 'ROMS2', size: CARD_SIZE })
    expect(script).toMatch(/New-Partition -DiskNumber 2 -UseMaximumSize$/m)
    // Real Windows has no such word: it stopped the format after the card was cleared.
    expect(script).not.toContain('NoDriveLetter')
    expect(script.indexOf('Format-Volume')).toBeLessThan(script.indexOf('Add-PartitionAccessPath'))
    expect(script).toContain("catch { Write-Output 'NO-LETTER' }")
  })

  it('Windows: the partition style is set only on a RAW disk, and checked after', () => {
    const script = windowsScript({ id: WIN_CARD, label: 'ROMS2', size: CARD_SIZE })
    expect(script).toContain("PartitionStyle -eq 'RAW') {\n  Initialize-Disk -Number 2 -PartitionStyle MBR")
    expect(script).toContain("PartitionStyle -ne 'MBR') { Write-Output 'FAILED-STYLE'; exit 4 }")
    expect(script).toContain("Write-Output 'REFUSED-STATE'")
  })

  it('Windows: the script travels as base64 of UTF-16, never as text on the command line', () => {
    const step = windowsStep({ id: WIN_CARD, label: 'ROMS2', size: CARD_SIZE })
    expect(step.file).toBe('powershell.exe')
    expect(step.args.slice(0, 3)).toEqual(['-NoProfile', '-NonInteractive', '-EncodedCommand'])
    expect(Buffer.from(step.args[3]!, 'base64').toString('utf16le')).toBe(windowsScript({ id: WIN_CARD, label: 'ROMS2', size: CARD_SIZE }))
  })

  it('Windows: refuses a disk id with a quote in it, and a label that could break the script', () => {
    expect(() => windowsScript({ id: "\\\\.\\PHYSICALDRIVE2'; calc", label: 'ROMS2', size: CARD_SIZE })).toThrow(RangeError)
    expect(() => windowsScript({ id: WIN_CARD, label: "ROMS'2", size: CARD_SIZE })).toThrow(RangeError)
  })
})

describe('the format job file', () => {
  const fields = (): Omit<FormatJobFields, 'token'> => ({
    targetId: LINUX_CARD,
    targetName: 'SD Card Reader',
    expectedSize: CARD_SIZE,
    partitions: [{ label: 'EASYROMS', filesystem: 'vfat', size: CARD_SIZE, mountPath: null }],
    label: 'ROMS2',
    rememberedFingerprints: [],
    systemCards: [{ size: SYSTEM_SIZE, partitions: [{ label: 'BOOT', filesystem: 'vfat', size: 256 * MB, mountPath: null }] }]
  })

  it('writes a job that validates, and refuses any edit after it was written', async () => {
    const folder = await createJobFolder(ROOT)
    const path = await writeFormatJob(folder, fields(), 'linux')
    const raw = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>
    expect(raw.kind).toBe(FORMAT_KIND)
    expect(raw.version).toBe(FORMAT_JOB_VERSION)
    expect(validateFormatJob(raw, 'linux').ok).toBe(true)
    expect(validateFormatJob({ ...raw, label: 'ROMS2 -x' }, 'linux')).toMatchObject({ ok: false })
    expect(validateFormatJob({ ...raw, targetId: '/dev/sdb; reboot' }, 'linux')).toMatchObject({ ok: false, reason: 'bad target id' })
    expect(validateFormatJob({ ...raw, label: 'EASYROMS' }, 'linux')).toMatchObject({ ok: false })
    expect(validateFormatJob({ ...raw, expectedSize: CARD_SIZE + 1 }, 'linux')).toMatchObject({ ok: false, reason: 'job changed after it was written' })
    expect(formatDigest({ ...fields(), token: raw.token as string })).toBe(raw.digest)
  })
})

describe('the first look at the card', () => {
  const linuxList = (extra: Drive[] = []) => [card(LINUX_CARD, 'SD Card Reader', CARD_SIZE, [part('SPARE', 'vfat', CARD_SIZE - 4 * MB, null, `${LINUX_CARD}1`)]), ...extra]

  it('accepts the card the person confirmed', () => {
    expect(checkFormatTarget(targetFor('linux'), linuxList(), [SYSTEM_CARD], 'linux', [])).toEqual({ ok: true })
  })

  it('refuses a card that is no longer listed', () => {
    expect(checkFormatTarget(targetFor('linux'), [], [], 'linux', [])).toMatchObject({ ok: false, reason: 'changed' })
  })

  it('refuses a card whose name, size or partitions changed since it was confirmed', () => {
    const t = targetFor('linux')
    expect(checkFormatTarget({ ...t, name: 'Other' }, linuxList(), [], 'linux', [])).toMatchObject({ reason: 'changed' })
    expect(checkFormatTarget({ ...t, size: CARD_SIZE / 2 }, linuxList(), [], 'linux', [])).toMatchObject({ reason: 'changed' })
    expect(checkFormatTarget({ ...t, partitions: [] }, linuxList(), [], 'linux', [])).toMatchObject({ reason: 'changed' })
  })

  it('refuses a computer drive, a drive that is not removable, and one on a bus no card uses', () => {
    const sys = card(LINUX_CARD, 'SD Card Reader', CARD_SIZE, [], { system: true })
    expect(checkFormatTarget(targetFor('linux'), [sys], [], 'linux', [])).toMatchObject({ reason: 'not-allowed' })
    const fixed = card(LINUX_CARD, 'SD Card Reader', CARD_SIZE, [], { removable: false })
    expect(checkFormatTarget(targetFor('linux'), [fixed], [], 'linux', [])).toMatchObject({ reason: 'not-allowed' })
    const nvme = card(LINUX_CARD, 'SD Card Reader', CARD_SIZE, [], { bus: 'nvme' })
    expect(checkFormatTarget(targetFor('linux'), [nvme], [], 'linux', [])).toMatchObject({ reason: 'not-allowed' })
  })

  it('refuses the system card and the card this flow wrote, even when only its size matches', () => {
    const same = { size: CARD_SIZE, partitions: [part('SPARE', 'vfat', CARD_SIZE - 4 * MB)] }
    expect(checkFormatTarget(targetFor('linux'), linuxList(), [same], 'linux', [])).toMatchObject({ reason: 'system-card' })
    // A card whose size is unknown cannot be told apart, so it is refused.
    expect(checkFormatTarget(targetFor('linux'), linuxList(), [{ size: null, partitions: [] }], 'linux', [])).toMatchObject({ reason: 'system-card' })
  })

  it('refuses a card too small or too large', () => {
    const tiny = card(LINUX_CARD, 'SD Card Reader', 100 * MB, [])
    expect(checkFormatTarget({ ...targetFor('linux'), size: 100 * MB }, [tiny], [], 'linux', [])).toMatchObject({ reason: 'too-small' })
    // Over the guard's limit: the guard's own refusal comes first.
    const huge = card(LINUX_CARD, 'SD Card Reader', 4 * 1024 * GB, [])
    expect(checkFormatTarget({ ...targetFor('linux'), size: 4 * 1024 * GB }, [huge], [], 'linux', [])).toMatchObject({ reason: 'not-allowed' })
  })

  it.each([
    ['linux', LINUX_CARD, '/media/ann/SPARE', '/media/ann/SPARE/home/ann', '/home/ann'],
    ['darwin', MAC_CARD, '/Volumes/SPARE', '/volumes/spare/Users/ann', '/Users/ann'],
    ['win32', WIN_CARD, 'E:\\', 'e:\\Users\\ann', 'C:\\Users\\ann']
  ] as const)('refuses a card that holds the app or the home folder (%s)', (platform, id, mount, inside, elsewhere) => {
    const parts = [part('SPARE', 'vfat', CARD_SIZE, mount)]
    const withMount = card(id, 'SD Card Reader', CARD_SIZE, parts)
    const t = { ...targetFor(platform), partitions: parts }
    expect(checkFormatTarget(t, [withMount], [], platform, [inside])).toMatchObject({ reason: 'not-allowed' })
    expect(checkFormatTarget(t, [withMount], [], platform, [elsewhere])).toMatchObject({ ok: true })
  })
})

/** A fake computer for the helper: a card whose partitions change as the commands run. */
function fakeComputer(platform: NodeJS.Platform, opts: { mount?: string | null; swapAfterFirstList?: boolean } = {}) {
  const id = platform === 'win32' ? WIN_CARD : platform === 'darwin' ? MAC_CARD : LINUX_CARD
  const calls: { file: string; args: string[]; input?: string }[] = []
  const state = {
    partitions: [part('SPARE', 'vfat', CARD_SIZE - 4 * MB, null, platform === 'linux' ? `${LINUX_CARD}1` : null)],
    size: CARD_SIZE,
    lists: 0,
    failOn: null as string | null,
    refuseOn: null as string | null
  }
  const listDrives = async () => {
    state.lists++
    if (opts.swapAfterFirstList && state.lists === 2) {
      return [card(id, 'Other Reader', CARD_SIZE, [part(null, null, CARD_SIZE, null)])]
    }
    return [card(id, 'SD Card Reader', state.size, state.partitions.map((p) => ({ ...p, mountPath: p.mountPath }))) ]
  }
  const runner: CommandRunner = async (file, args, options) => {
    calls.push({ file, args, input: options.input })
    if (state.refuseOn && file.endsWith('powershell.exe')) {
      throw Object.assign(new Error('refused'), { code: 3, stdout: `${state.refuseOn}\n`, stderr: '' })
    }
    if (state.failOn === file) throw Object.assign(new Error('failed'), { code: 1, stdout: '', stderr: 'boom' })
    if (file === '/usr/sbin/sfdisk') state.partitions = [part(null, null, CARD_SIZE - 2 * MB, null, `${LINUX_CARD}1`)]
    if (file === '/usr/sbin/mkfs.exfat') {
      state.partitions = [part(args[1]!, 'exfat', CARD_SIZE - 2 * MB, opts.mount ?? null, `${LINUX_CARD}1`)]
    }
    if (file.endsWith('powershell.exe') && platform === 'win32') {
      state.partitions = [part('ROMS2', 'exFAT', CARD_SIZE - 2 * MB, opts.mount ?? null)]
      return { stdout: 'CLEARED\nPARTITIONED\nFORMATTED\n', stderr: '' }
    }
    if (file === '/usr/sbin/diskutil' && platform === 'darwin') {
      state.partitions = [part('ROMS2', 'exFAT', CARD_SIZE - 2 * MB, opts.mount ?? null)]
    }
    return { stdout: '', stderr: '' }
  }
  return { calls, state, listDrives, runner }
}

function helperDeps(platform: NodeJS.Platform, fake: ReturnType<typeof fakeComputer>, exists: (p: string) => Promise<boolean> = async () => true): Partial<FormatHelperDeps> {
  return { platform, listDrives: fake.listDrives, runner: fake.runner, flashingEnabled: true, exists }
}

async function jobFor(platform: NodeJS.Platform, label = 'ROMS2') {
  const folder = await createJobFolder(ROOT)
  const id = platform === 'win32' ? WIN_CARD : platform === 'darwin' ? MAC_CARD : LINUX_CARD
  const t = targetFor(platform)
  const path = await writeFormatJob(
    folder,
    {
      targetId: id,
      targetName: 'SD Card Reader',
      expectedSize: CARD_SIZE,
      partitions: t.partitions.map((p) => ({ label: p.label, filesystem: p.filesystem, size: p.size, mountPath: null })),
      label,
      systemCards: [SYSTEM_CARD],
      rememberedFingerprints: []
    },
    platform
  )
  const raw = JSON.parse(await readFile(path, 'utf8')) as Parameters<typeof validateFormatJob>[0]
  return { folder, path, job: (validateFormatJob(raw, platform) as { ok: true; job: Parameters<typeof formatInHelper>[0] }).job }
}

describe('the helper on Linux, with fake runners', () => {
  it('writes the partition table, then makes the exFAT file system, in that order', async () => {
    const fake = fakeComputer('linux')
    const { job } = await jobFor('linux')
    const result = await formatInHelper(job, helperDeps('linux', fake))
    expect(result).toEqual({ token: job.token, status: 'done' })
    expect(fake.calls.map((c) => c.file)).toEqual(['/usr/sbin/sfdisk', '/usr/sbin/partprobe', '/usr/sbin/mkfs.exfat'])
    expect(fake.calls[0]!.args).toEqual(['--wipe', 'always', LINUX_CARD])
    expect(fake.calls[0]!.input).toBe('label: dos\n,,7\n')
    expect(fake.calls[2]!.args).toEqual(['-n', 'ROMS2', `${LINUX_CARD}1`])
  })

  it('refuses before any change when mkfs.exfat or sfdisk is missing', async () => {
    const noMkfs = fakeComputer('linux')
    const { job: a } = await jobFor('linux')
    const r1 = await formatInHelper(a, helperDeps('linux', noMkfs, async (p) => p === '/usr/sbin/sfdisk'))
    expect(r1).toMatchObject({ status: 'refused' })
    expect(noMkfs.calls).toEqual([])
    const noSfdisk = fakeComputer('linux')
    const r2 = await formatInHelper(a, helperDeps('linux', noSfdisk, async () => false))
    expect(r2).toMatchObject({ status: 'refused' })
    expect(noSfdisk.calls).toEqual([])
  })

  it('refuses a card swapped between the check and the format, and changes nothing', async () => {
    const fake = fakeComputer('linux', { swapAfterFirstList: true })
    const { job } = await jobFor('linux')
    const result = await formatInHelper(job, helperDeps('linux', fake))
    expect(result).toMatchObject({ status: 'refused' })
    expect(fake.calls.some((c) => c.file === '/usr/sbin/sfdisk')).toBe(false)
  })

  it('a failed partition step is a failure that says the card may be touched', async () => {
    const fake = fakeComputer('linux')
    fake.state.failOn = '/usr/sbin/sfdisk'
    const { job } = await jobFor('linux')
    expect(await formatInHelper(job, helperDeps('linux', fake))).toMatchObject({ status: 'failed', cardTouched: true })
  })

  it('a timed-out mkfs is a failure that says the card may be touched, and is never done', async () => {
    const fake = fakeComputer('linux')
    const base = fake.runner
    fake.runner = async (file, args, opts) => {
      if (file === '/usr/sbin/mkfs.exfat') throw Object.assign(new Error('timed out'), { killed: true, signal: 'SIGTERM', code: null, stdout: '', stderr: '' })
      return base(file, args, opts)
    }
    const { job } = await jobFor('linux')
    expect(await formatInHelper(job, helperDeps('linux', fake))).toMatchObject({ status: 'failed', cardTouched: true })
  })

  it('a failed umount changes nothing and says so', async () => {
    const fake = fakeComputer('linux', { mount: '/media/x' })
    fake.state.partitions = [part('SPARE', 'vfat', CARD_SIZE - 4 * MB, '/media/x', `${LINUX_CARD}1`)]
    const base = fake.runner
    fake.runner = async (file, args, opts) => {
      if (file === '/usr/bin/umount') throw new Error('busy')
      return base(file, args, opts)
    }
    const { job } = await jobFor('linux')
    expect(await formatInHelper(job, helperDeps('linux', fake))).toMatchObject({ status: 'failed', cardTouched: false })
    expect(fake.calls.some((c) => c.file === '/usr/sbin/sfdisk')).toBe(false)
  })
})

describe('the helper on macOS and Windows, with fake runners', () => {
  it('macOS: one diskutil call, with the disk named without /dev/', async () => {
    const fake = fakeComputer('darwin')
    const { job } = await jobFor('darwin')
    expect(await formatInHelper(job, helperDeps('darwin', fake))).toMatchObject({ status: 'done' })
    expect(fake.calls).toEqual([{ file: '/usr/sbin/diskutil', args: ['partitionDisk', 'disk4', '1', 'MBRFormat', 'ExFAT', 'ROMS2', 'R'], input: undefined }])
  })

  it('Windows: a refusal printed by the script is refused, not failed', async () => {
    const fake = fakeComputer('win32')
    fake.state.refuseOn = 'REFUSED-SIZE'
    const { job } = await jobFor('win32')
    expect(await formatInHelper(job, helperDeps('win32', fake))).toMatchObject({ status: 'refused' })
  })

  it('Windows: a finished script is done', async () => {
    const fake = fakeComputer('win32')
    const { job } = await jobFor('win32')
    expect(await formatInHelper(job, helperDeps('win32', fake))).toMatchObject({ status: 'done' })
  })
})

describe('runFormatHelper writes its result and exit code', () => {
  it('refuses a job that was edited after it was written, with exit code 3 and no command run', async () => {
    const fake = fakeComputer('linux')
    const { folder, path } = await jobFor('linux')
    const raw = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>
    await writeFile(path, JSON.stringify({ ...raw, label: 'ROMS2 -x' }))
    const code = await runFormatHelper([path], helperDeps('linux', fake))
    expect(code).toBe(3)
    expect(fake.calls).toEqual([])
    expect(folder).toBeTruthy()
  })

  it('writes a result file with the job token for a good job', async () => {
    const fake = fakeComputer('linux')
    const { folder, path, job } = await jobFor('linux')
    expect(await runFormatHelper([path], helperDeps('linux', fake))).toBe(0)
    const result = JSON.parse(await readFile(jobPaths(folder).result, 'utf8')) as { token: string; status: string }
    expect(result).toMatchObject({ token: job.token, status: 'done' })
  })
})

describe('the whole flow from the app, with the helper run in-process', () => {
  /**
   * The app's runner: the privileged launch runs the real format helper on the job file the app wrote. The job folder is
   * found in this test's own job root, so every launch program (pkexec, osascript, PowerShell) is handled the same way.
   */
  async function appDeps(platform: NodeJS.Platform, fake: ReturnType<typeof fakeComputer>, extra: Partial<FormatDeps> = {}, helperExists?: (p: string) => Promise<boolean>): Promise<FormatDeps> {
    const jobRoot = await mkdtemp(join(ROOT, 'jobs-'))
    const launcher: CommandRunner = async () => {
      const [name] = (await readdir(jobRoot)).filter((n) => n.startsWith('rk3326-flash-'))
      if (!name) throw new Error('no job folder')
      const code = await runFormatHelper([join(jobRoot, name, 'job.json')], helperDeps(platform, fake, helperExists))
      if (code !== 0) throw Object.assign(new Error('helper'), { code, stdout: '', stderr: '' })
      return { stdout: '', stderr: '' }
    }
    return {
      enabled: true,
      platform,
      listDrives: fake.listDrives,
      runner: launcher,
      execPath: '/opt/rk3326/electron',
      helperPath: '/opt/rk3326/helper.js',
      jobRoot,
      protectedPaths: [],
      exists: () => true,
      ...extra
    }
  }

  function requestFor(platform: NodeJS.Platform, over: Partial<FormatRequest> = {}): FormatRequest {
    return { target: targetFor(platform), label: 'roms2', folders: ['gba', 'nes', 'pico-8/carts'], typedName: 'SD Card Reader', systemCards: [SYSTEM_CARD], rememberedFingerprints: [], ...over }
  }

  it('Linux: a card with no files is formatted, checked, and reported ready with its folders', async () => {
    const mount = join(ROOT, 'ready-linux')
    await mkdir(mount, { recursive: true })
    const fake = fakeComputer('linux', { mount })
    const outcome = await formatGamesCard(requestFor('linux'), await appDeps('linux', fake))
    expect(outcome).toMatchObject({ status: 'ready', label: 'ROMS2', folders: ['gba', 'nes', 'pico-8'], left: [] })
    const names = (await readdir(mount)).sort()
    expect(names).toEqual(['gba', 'nes', 'pico-8'])
    expect(names).not.toContain('rk3326-format-check.txt')
  })

  it('a card with files needs the name typed, and refuses without it', async () => {
    const fake = fakeComputer('linux')
    const outcome = await formatGamesCard(requestFor('linux', { typedName: 'wrong' }), await appDeps('linux', fake))
    expect(outcome).toMatchObject({ status: 'refused', reason: 'name-not-typed' })
    expect(fake.calls).toEqual([])
  })

  it('a card whose files cannot be counted needs the name typed too', async () => {
    const fake = fakeComputer('linux')
    const outcome = await formatGamesCard(requestFor('linux', { typedName: null }), await appDeps('linux', fake))
    expect(outcome).toMatchObject({ status: 'refused', reason: 'name-not-typed' })
  })

  it('a bad name is refused before anything is listed or run', async () => {
    const fake = fakeComputer('linux')
    const outcome = await formatGamesCard(requestFor('linux', { label: 'ROMS2 -x' }), await appDeps('linux', fake))
    expect(outcome).toMatchObject({ status: 'refused', reason: 'label' })
    expect(fake.calls).toEqual([])
  })

  it('a second card in the reader with the same name as the confirmed one is refused, not formatted', async () => {
    const fake = fakeComputer('linux', { swapAfterFirstList: true })
    const outcome = await formatGamesCard(requestFor('linux'), await appDeps('linux', fake))
    expect(['refused', 'failed']).toContain((outcome as { status: string }).status)
    expect(fake.calls.some((c) => c.file === '/usr/sbin/sfdisk')).toBe(false)
  })

  it('no mkfs.exfat on the computer: refused before the password prompt', async () => {
    const fake = fakeComputer('linux')
    const outcome = await formatGamesCard(requestFor('linux'), await appDeps('linux', fake, { exists: (p) => p === '/usr/sbin/sfdisk' }))
    expect(outcome).toMatchObject({ status: 'refused', reason: 'no-tool' })
    expect(fake.calls).toEqual([])
  })

  it('a refused password prompt is "declined" and changes nothing', async () => {
    const fake = fakeComputer('linux')
    const deps = await appDeps('linux', fake)
    deps.runner = async () => {
      throw Object.assign(new Error('dismissed'), { code: 126, stdout: '', stderr: '' })
    }
    expect(await formatGamesCard(requestFor('linux'), deps)).toEqual({ status: 'declined' })
    expect(fake.calls).toEqual([])
  })

  it('macOS: a card the Mac will not open is refused before the password prompt: nothing runs, the words say why', async () => {
    const fake = fakeComputer('darwin')
    const deps = await appDeps('darwin', fake, { rawOpen: async () => { throw Object.assign(new Error('EPERM'), { code: 'EPERM' }) } })
    const events: string[] = []
    deps.runner = async (file) => {
      events.push(`launch ${file}`)
      throw new Error('must not run')
    }
    const outcome = await formatGamesCard(requestFor('darwin'), deps)
    expect(outcome).toEqual({ status: 'failed', cardTouched: false, reason: 'not-permitted', text: NOT_PERMITTED_TEXT })
    expect(events).toEqual([])
  })

  it('macOS: the card check runs before the launch, and a yes from it goes on to the password prompt', async () => {
    const fake = fakeComputer('darwin')
    const events: string[] = []
    const deps = await appDeps('darwin', fake, { rawOpen: async (path) => { events.push(`open ${path}`); return { close: async () => undefined } } })
    deps.runner = async (file) => {
      events.push(`launch ${file}`)
      throw Object.assign(new Error('dismissed'), { code: 1, stdout: '', stderr: 'User canceled. (-128)' })
    }
    expect(await formatGamesCard(requestFor('darwin'), deps)).toEqual({ status: 'declined' })
    expect(events).toEqual(['open /dev/rdisk4', 'launch /usr/bin/osascript'])
  })

  it('a stopped format is failed with the card state, never ready', async () => {
    const mount = join(ROOT, 'stopped')
    await mkdir(mount, { recursive: true })
    const fake = fakeComputer('linux', { mount })
    fake.state.failOn = '/usr/sbin/mkfs.exfat'
    const outcome = await formatGamesCard(requestFor('linux'), await appDeps('linux', fake))
    expect(outcome).toMatchObject({ status: 'failed', cardTouched: true })
    expect(outcome).not.toMatchObject({ status: 'ready' })
  })

  it('a check afterwards that fails leaves the card not ready, with the reason', async () => {
    const mount = join(ROOT, 'check-fails')
    await mkdir(mount, { recursive: true })
    const fake = fakeComputer('linux', { mount })
    const base = fake.runner
    fake.runner = async (file, args, opts) => {
      const out = await base(file, args, opts)
      if (file === '/usr/sbin/mkfs.exfat') fake.state.partitions = [part('ROMS2', 'vfat', CARD_SIZE - 2 * MB, mount, `${LINUX_CARD}1`)]
      return out
    }
    const outcome = await formatGamesCard(requestFor('linux'), await appDeps('linux', fake))
    expect(outcome).toMatchObject({ status: 'not-ready' })
    expect((outcome as { text: string }).text).toMatch(/not exFAT/)
  })

  it('macOS: the format reads back as exFAT (the name drives.ts gives), so the card is ready', async () => {
    const mount = join(ROOT, 'mac-mount')
    await mkdir(mount, { recursive: true })
    const fake = fakeComputer('darwin', { mount })
    const outcome = await formatGamesCard(requestFor('darwin'), await appDeps('darwin', fake))
    expect(outcome).toMatchObject({ status: 'ready' })
  })

  it('the check only passes for exFAT: NTFS, FAT32 and Linux names are not ready', async () => {
    const dir = join(ROOT, 'names')
    await mkdir(dir, { recursive: true })
    for (const fsName of ['NTFS', 'FAT32', 'Linux']) {
      const list = async () => [card(LINUX_CARD, 'x', CARD_SIZE, [part('ROMS2', fsName, CARD_SIZE, dir, `${LINUX_CARD}1`)])]
      expect(await checkFormattedCard(LINUX_CARD, CARD_SIZE, 'ROMS2', ['gba'], 'linux', list)).toMatchObject({ ok: false })
    }
    const ok = async () => [card(LINUX_CARD, 'x', CARD_SIZE, [part('ROMS2', 'exFAT', CARD_SIZE, dir, `${LINUX_CARD}1`)])]
    expect(await checkFormattedCard(LINUX_CARD, CARD_SIZE, 'ROMS2', ['gba'], 'linux', ok)).toMatchObject({ ok: true })
  })

  it('checkFormattedCard refuses a card that is not mounted, and says why', async () => {
    const id = LINUX_CARD
    const list = async () => [card(id, 'x', CARD_SIZE, [part('ROMS2', 'exfat', CARD_SIZE, null, `${id}1`)])]
    expect(await checkFormattedCard(id, CARD_SIZE, 'ROMS2', ['gba'], 'linux', list)).toMatchObject({ ok: false })
  })
})

describe('ledger-style result and the file check', () => {
  it('the check uses one test file and removes it', async () => {
    const dir = join(ROOT, 'check-file')
    await mkdir(dir, { recursive: true })
    const id = LINUX_CARD
    const list = async () => [card(id, 'x', CARD_SIZE, [part('ROMS2', 'exfat', CARD_SIZE, dir, `${id}1`)])]
    const ready = await checkFormattedCard(id, CARD_SIZE, 'ROMS2', ['gba'], 'linux', list)
    expect(ready).toEqual({ ok: true, text: 'The card is ready to be the games card.' })
    await expect(stat(join(dir, 'rk3326-format-check.txt'))).rejects.toThrow()
    expect((await readdir(dir)).sort()).toEqual(['gba'])
  })

  it('an odd test: the default folders all pass the folder rules', () => {
    for (const name of ['gba', 'nes', 'snes', 'genesis', 'pico-8', 'psp', '3do', 'amiga']) {
      expect(folderProblem(name)).toBeNull()
    }
  })
})

import { decideFormat, rememberedSystem, systemLook, unreadableDecision, visibleNames } from '../src/core/flash/format-look'
import { fingerprintOf } from '../src/core/save-vault'

describe('without the system card plugged in (one card reader)', () => {
  const plain = (...parts: Partition[]): Drive => card(LINUX_CARD, 'SD Card Reader', CARD_SIZE, parts)
  const none = new Map<string, string[] | null>()
  const asTarget = (c: Drive) => ({ id: c.id, name: c.name, size: c.size ?? 0, partitions: c.partitions })

  it('a: refuses a card that looks like a system card, whatever else is known', () => {
    expect(systemLook(plain(part('BOOT', 'vfat', MB)), none)).toMatch(/BOOT/)
    expect(systemLook(plain(part('EMUELEC', 'vfat', MB)), none)).toMatch(/EMUELEC/)
    expect(systemLook(plain(part('EASYROMS', 'exfat', MB)), none)).toMatch(/EASYROMS/)
    expect(systemLook(plain(part(null, 'ext4', MB)), none)).toMatch(/Linux/)
    expect(systemLook(plain(part(null, 'Linux', MB)), none)).toMatch(/Linux/)
    expect(systemLook(plain(part(null, 'vfat', MB), part(null, 'vfat', MB), part(null, 'vfat', MB)), none)).toMatch(/more than two/)
    expect(systemLook(plain(part('ROMS2', 'exfat', CARD_SIZE)), none)).toBeNull()
  })

  it('a: refuses start-up files (boot.ini, extlinux, .dtb) at the top of a mounted partition', async () => {
    for (const name of ['boot.ini', 'extlinux', 'rk3326-v12.dtb']) {
      const dir = await mkdtemp(join(ROOT, 'look-'))
      await mkdir(join(dir, 'extlinux' === name ? 'extlinux' : ''), { recursive: true }).catch(() => undefined)
      if (name !== 'extlinux') await writeFile(join(dir, name), 'x')
      const c = plain(part(null, 'vfat', CARD_SIZE, dir))
      const tops = new Map([[dir, await readdir(dir)]])
      expect(systemLook(c, tops)).toMatch(/start-up files/)
    }
    const quiet = await mkdtemp(join(ROOT, 'look-'))
    await writeFile(join(quiet, 'notes.txt'), 'x')
    expect(systemLook(plain(part(null, 'vfat', CARD_SIZE, quiet)), new Map([[quiet, ['notes.txt']]]))).toBeNull()
  })

  it('b: refuses a card whose fingerprint is remembered as a system card, and allows others', async () => {
    const c = plain(part(null, 'vfat', CARD_SIZE - 4 * MB))
    const fp = fingerprintOf(c)!
    expect(rememberedSystem(c, [fp])).toBe(true)
    expect(await decideFormat(asTarget(c), [c], [], 'linux', [fp], [])).toMatchObject({ ok: false, reason: 'system-card' })
    expect(await decideFormat(asTarget(c), [c], [], 'linux', ['000000000000'], [])).toMatchObject({ ok: true })
  })

  it('c: an unreadable partition is refused, except one common type (name typed) or no partitions', async () => {
    const two = plain(part(null, 'vfat', MB), part(null, 'vfat', MB))
    expect(unreadableDecision(two, none)).toMatchObject({ refuse: expect.stringMatching(/can't read/) })
    expect(await decideFormat(asTarget(two), [two], [], 'linux', [], [])).toMatchObject({ ok: false, reason: 'unreadable' })

    const unknownType = plain(part(null, null, CARD_SIZE))
    expect(await decideFormat(asTarget(unknownType), [unknownType], [], 'linux', [], [])).toMatchObject({ ok: false, reason: 'unreadable' })

    const common = plain(part(null, 'vfat', CARD_SIZE - 4 * MB))
    expect(await decideFormat(asTarget(common), [common], [], 'linux', [], [])).toMatchObject({ ok: true, needsName: true, files: null })

    const empty = card(LINUX_CARD, 'SD Card Reader', CARD_SIZE, [])
    expect(await decideFormat(asTarget(empty), [empty], [], 'linux', [], [])).toMatchObject({ ok: true, needsName: false })
  })

  it('d: with both cards in, the system card is refused by its size and layout as before', async () => {
    const c = plain(part(null, 'vfat', CARD_SIZE - 4 * MB))
    const d = await decideFormat(asTarget(c), [c], [{ size: CARD_SIZE, partitions: c.partitions }], 'linux', [], [])
    expect(d).toMatchObject({ ok: false, reason: 'system-card' })
  })

  it('counting: hidden and system folders are not files, so an empty new card needs no name', async () => {
    expect(visibleNames(['System Volume Information', '.Trashes', '.fseventsd', '.Spotlight-V100', 'gba'])).toEqual(['gba'])
    const dir = await mkdtemp(join(ROOT, 'count-'))
    for (const n of ['System Volume Information', '.Trashes', '.fseventsd', '.Spotlight-V100']) await mkdir(join(dir, n))
    const c = plain(part(null, 'exfat', CARD_SIZE, dir))
    const quiet = await decideFormat(asTarget(c), [c], [], 'linux', [], [])
    expect(quiet).toMatchObject({ ok: true, needsName: false, files: 0 })
    await writeFile(join(dir, 'game.zip'), 'x')
    expect(await decideFormat(asTarget(c), [c], [], 'linux', [], [])).toMatchObject({ ok: true, needsName: true, files: 1 })
  })

  it('the helper repeats the look from its own listing, even when the job says nothing', async () => {
    const fake = fakeComputer('linux')
    fake.state.partitions = [part('BOOT', 'vfat', CARD_SIZE - 4 * MB, null, `${LINUX_CARD}1`)]
    const folder = await createJobFolder(ROOT)
    const path = await writeFormatJob(
      folder,
      {
        targetId: LINUX_CARD,
        targetName: 'SD Card Reader',
        expectedSize: CARD_SIZE,
        partitions: [{ label: 'BOOT', filesystem: 'vfat', size: CARD_SIZE - 4 * MB, mountPath: null }],
        label: 'ROMS2',
        systemCards: [],
        rememberedFingerprints: []
      },
      'linux'
    )
    const verdict = await readFormatJob(path, 'linux')
    expect(verdict.ok).toBe(true)
    const result = await formatInHelper((verdict as { ok: true; job: Parameters<typeof formatInHelper>[0] }).job, helperDeps('linux', fake))
    expect(result).toMatchObject({ status: 'refused' })
    expect(fake.calls).toEqual([])
  })
})
