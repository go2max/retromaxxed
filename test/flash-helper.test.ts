import { clearDiskScript } from '../src/core/flash/platform'
import { createHash, randomBytes } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { chown, mkdir, open, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { runHelper, type HelperDeps } from '../src/core/flash/helper-run'
import { cancelFlash, planFlash, startFlash, type FlashDeps } from '../src/core/flash'
import { createJobFolder, JOB_FILE, jobPaths, writeJob, FOLDER_PREFIX, digestOf, type JobFields } from '../src/core/flash/job'
import type { CommandRunner } from '../src/core/flash/platform'
import type { DeviceHandle } from '../src/core/flash/write'
import type { Drive, Partition } from '../src/core/types'

import type { FlashProgress, FlashOutcome, ImageCheck } from '../src/core/move-types'

interface SystemState {
  unmounted: boolean
  cleared: boolean
  cancelFile: string | null
}

// Temporary regular files only. The "card" is a file; the drive list is fake.
// The OS temporary folder, resolved to its real path. Nothing is written anywhere else.
const SCRATCH = realpathSync.native(tmpdir())
const WORK = join(SCRATCH, `helper-${process.pid}`)
const MB = 1024 * 1024
const IMAGE_SIZE = 6 * MB + 1536
const CARD_SIZE = 8 * MB
const LINUX_CARD = '/dev/sdb'
const MAC_CARD = '/dev/disk4'
const WIN_CARD = '\\\\.\\PHYSICALDRIVE2'
const PROTECTED = ['/home/someone', '/tmp/app-install']
/** The computer this runs on. Default tests use it; the cross-platform tables pass a fake platform explicitly. */
const HOST = process.platform
const IS_WIN = HOST === 'win32'
const LINUX = HOST === 'linux'
const HOST_CARD = cardIdFor(HOST)
const HOST_MOUNT = mountFor(HOST)

function cardIdFor(platform: NodeJS.Platform): string {
  return platform === 'win32' ? WIN_CARD : platform === 'darwin' ? MAC_CARD : LINUX_CARD
}
function otherCardIdFor(platform: NodeJS.Platform): string {
  return platform === 'win32' ? '\\\\.\\PHYSICALDRIVE3' : platform === 'darwin' ? '/dev/disk5' : '/dev/sdc'
}
function mountFor(platform: NodeJS.Platform): string {
  return platform === 'win32' ? 'E:\\' : platform === 'darwin' ? '/Volumes/BOOT' : '/media/user/BOOT'
}
/** The app's and helper's program paths, valid for this computer. The tests never run them. */
function programPaths(platform: NodeJS.Platform): { execPath: string; helperPath: string } {
  return platform === 'win32'
    ? { execPath: 'C:\\Apps\\RK3326\\electron.exe', helperPath: 'C:\\Apps\\RK3326\\helper.js' }
    : { execPath: '/opt/rk3326/electron', helperPath: '/opt/rk3326/helper.js' }
}
/** What a declined password prompt looks like on each system. */
function declinedError(platform: NodeJS.Platform): Error {
  if (platform === 'linux') return Object.assign(new Error('dismissed'), { code: 126, stdout: '', stderr: '' })
  if (platform === 'darwin') return Object.assign(new Error('User canceled'), { code: 1, stdout: '', stderr: 'execution error: User canceled. (-128)' })
  return Object.assign(new Error('declined'), { code: 1, stdout: 'DECLINED\n', stderr: '' })
}
/** The job folder the app made for this run: the only one in its root. */
async function onlyJobFolder(root: string): Promise<string> {
  const names = (await readdir(root)).filter((n) => n.startsWith(FOLDER_PREFIX))
  if (names.length !== 1) throw new Error(`expected one job folder, found ${names.length}`)
  return join(root, names[0]!, JOB_FILE)
}
const isRoot = typeof process.getuid === 'function' && process.getuid() === 0

let seq = 0
const file = (label: string) => join(WORK, `${label}-${seq++}.bin`)

function sha256(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex')
}
/** SHA-256 of the first `length` bytes: what the card holds where the image was written. */
async function prefixHash(path: string, length: number): Promise<string> {
  const h = createHash('sha256')
  const fh = await open(path, 'r')
  try {
    const buf = Buffer.alloc(length)
    await fh.read(buf, 0, length, 0)
    h.update(buf)
  } finally {
    await fh.close()
  }
  return h.digest('hex')
}

function hashFile(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256')
    createReadStream(path).on('data', (c) => h.update(c)).on('end', () => resolve(h.digest('hex'))).on('error', reject)
  })
}

const part = (over: Partial<Partition> = {}): Partition => ({ label: 'BOOT', filesystem: 'vfat', size: 100_000_000, mountPath: null, ...over })
const drive = (over: Partial<Drive> = {}): Drive => ({
  id: HOST_CARD, name: 'Reader', size: CARD_SIZE, bus: 'usb', removable: true, system: false, partitions: [part()], ...over
})

interface Fixture {
  image: { path: string; sha256: string }
  card: string
  cardHash: string
}

async function fixture(): Promise<Fixture> {
  const imagePath = file('image')
  const data = randomBytes(IMAGE_SIZE)
  data[510] = 0x55
  data[511] = 0xaa
  await writeFile(imagePath, data)
  const card = file('card')
  await writeFile(card, Buffer.alloc(CARD_SIZE, 0xaa))
  return { image: { path: imagePath, sha256: sha256(data) }, card, cardHash: await hashFile(card) }
}

const imageCheck = (f: Fixture): Extract<ImageCheck, { ok: true }> => ({
  ok: true, path: f.image.path, size: IMAGE_SIZE, sha256: f.image.sha256, sha1: 'x', partitions: []
})

/** A device handle backed by the card file. Reads and writes at the same offsets the real device would. */
async function openFile(card: string, purpose: 'write' | 'read'): Promise<DeviceHandle> {
  return (await open(card, purpose === 'write' ? 'r+' : 'r')) as unknown as DeviceHandle
}

/** The helper's own dependencies, with the drive listing and commands replaced. */
/** A fake computer: the card's state moves when the prepare commands run, as the real system's would. */
function system(platform: NodeJS.Platform, options: { clearLeavesPartitions?: boolean; onCommand?: (script: string, state: SystemState) => void } = {}) {
  const state: SystemState = { unmounted: false, cleared: false, cancelFile: null }
  const commands: string[] = []
  const id = platform === 'win32' ? WIN_CARD : platform === 'darwin' ? MAC_CARD : LINUX_CARD
  const mounted = platform === 'win32' ? part({ mountPath: 'E:\\' }) : part({ mountPath: platform === 'darwin' ? '/Volumes/BOOT' : '/media/user/BOOT' })
  const runner: CommandRunner = async (file, args) => {
    const text = file === 'powershell.exe' ? Buffer.from(args.at(-1)!, 'base64').toString('utf16le') : `${file} ${args.join(' ')}`
    commands.push(text)
    if (file === '/usr/bin/umount' || file === '/usr/sbin/diskutil') state.unmounted = true
    if (text.includes('Clear-Disk')) {
      state.cleared = true
      options.onCommand?.(text, state)
      return { stdout: 'CLEARED\n', stderr: '' }
    }
    options.onCommand?.(text, state)
    return { stdout: '', stderr: '' }
  }
  const listDrives = async (): Promise<Drive[]> => {
    const partitions: Partition[] =
      platform === 'win32'
        ? state.cleared && !options.clearLeavesPartitions ? [] : [mounted]
        : [state.unmounted ? { ...mounted, mountPath: null } : mounted]
    return [drive({ id, partitions, name: 'Reader' })]
  }
  return { state, commands, runner, listDrives, id }
}

function helperDeps(f: Fixture, over: Partial<HelperDeps> & { listings?: Drive[][]; commands?: string[][] } = {}): Partial<HelperDeps> {
  const platform = over.platform ?? HOST
  // The default computer is the fake system for this platform: its drive list changes as the commands run.
  const sys = system(platform)
  let listing = 0
  const { listings, commands, ...rest } = over
  const runner: CommandRunner = async (file, args, options) => {
    commands?.push([file, ...args])
    return sys.runner(file, args, options)
  }
  return {
    platform,
    flashingEnabled: true,
    protectedPaths: PROTECTED,
    pollMs: 5,
    staleMs: 60_000,
    missedChecks: 60,
    listDrives: async () => {
      if (listings) {
        const list = listings[Math.min(listing, listings.length - 1)]!
        listing++
        return list
      }
      return sys.listDrives()
    },
    runner,
    openDevice: (_id, purpose) => openFile(f.card, purpose),
    ...rest
  }
}

async function makeJob(f: Fixture, over: Partial<JobFields> = {}, owner: 'user' | 'root' = 'user', platform: NodeJS.Platform = HOST): Promise<string> {
  const folder = await createJobFolder(WORK)
  if (isRoot && owner === 'user') await chown(folder, 65534, 65534)
  const path = await writeJob(folder, {
    targetId: cardIdFor(platform),
    targetName: 'Reader',
    expectedSize: CARD_SIZE,
    partitions: [part({ mountPath: mountFor(platform) })],
    sourceCard: null,
    minCardBytes: 1_000_000,
    imagePath: f.image.path,
    imageSize: IMAGE_SIZE,
    imageSha256: f.image.sha256,
    verify: true,
    ...over
  }, platform)
  if (isRoot && owner === 'user') await chown(path, 65534, 65534)
  // The app keeps the job's alive file fresh; the helper stops if it goes stale.
  await writeFile(jobPaths(folder).alive, String(Date.now()))
  return path
}

async function resultOf(jobPath: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(jobPaths(join(jobPath, '..')).result, 'utf8')) as Record<string, unknown>
}

beforeAll(async () => {
  await mkdir(WORK, { recursive: true })
})
afterAll(async () => {
  await rm(WORK, { recursive: true, force: true })
})

describe('the helper: arguments and switch', () => {
  it('refuses with no argument, or with an extra one, and changes nothing', async () => {
    const f = await fixture()
    expect(await runHelper([], helperDeps(f))).toBe(2)
    const job = await makeJob(f)
    expect(await runHelper([job, 'extra'], helperDeps(f))).toBe(2)
    expect(await hashFile(f.card)).toBe(f.cardHash)
    expect(await readdir(join(job, '..')).then((n) => n.includes('progress.jsonl'))).toBe(false)
  })

  it('refuses everything while the switch is off', async () => {
    const f = await fixture()
    const job = await makeJob(f)
    expect(await runHelper([job], helperDeps(f, { flashingEnabled: false }))).toBe(3)
    expect(await hashFile(f.card)).toBe(f.cardHash)
  })
})

describe('the helper: the job is checked, not trusted', () => {
  it('a job altered after it was written is refused and the card is not touched', async () => {
    const f = await fixture()
    const job = await makeJob(f)
    const o = JSON.parse(await readFile(job, 'utf8')) as Record<string, unknown>
    o.expectedSize = CARD_SIZE + 1
    await writeFile(job, JSON.stringify(o))
    expect(await runHelper([job], helperDeps(f))).toBe(3)
    expect(await hashFile(f.card)).toBe(f.cardHash)
  })

  it('a control character in the image path is refused by the helper, even with a valid digest', async () => {
    const f = await fixture()
    const job = await makeJob(f)
    const o = JSON.parse(await readFile(job, 'utf8')) as Record<string, unknown> & { digest: string }
    o.imagePath = '/srv/x.img\n;reboot'
    const { digest: _old, ...fields } = o
    o.digest = digestOf(fields as unknown as JobFields)
    await writeFile(job, JSON.stringify(o))
    expect(await runHelper([job], helperDeps(f))).toBe(3)
    expect(await hashFile(f.card)).toBe(f.cardHash)
  })

  it('a job whose folder is not a flash folder is refused', async () => {
    const f = await fixture()
    const job = await makeJob(f)
    const other = join(WORK, 'plain-folder')
    await mkdir(other, { recursive: true })
    await writeFile(join(other, JOB_FILE), await readFile(job))
    expect(await runHelper([join(other, JOB_FILE)], helperDeps(f))).toBe(3)
    expect(await hashFile(f.card)).toBe(f.cardHash)
  })

  it.runIf(isRoot)('a job in a root-owned folder is refused when the helper runs as root (runs only as root, so only on Linux and macOS)', async () => {
    const f = await fixture()
    const job = await makeJob(f, {}, 'root')
    expect(await runHelper([job], helperDeps(f))).toBe(3)
    expect(await hashFile(f.card)).toBe(f.cardHash)
  })
})

describe('the helper: the drives are listed again and checked again', () => {
  it('writes, checks, and reports done with the token', async () => {
    const f = await fixture()
    const job = await makeJob(f)
    const token = (JSON.parse(await readFile(job, 'utf8')) as { token: string }).token
    expect(await runHelper([job], helperDeps(f))).toBe(0)
    expect(await prefixHash(f.card, IMAGE_SIZE)).toBe(f.image.sha256)
    const result = await resultOf(job)
    expect(result).toEqual({ token, status: 'done', bytes: IMAGE_SIZE, checked: true })
    const lines = (await readFile(jobPaths(join(job, '..')).progress, 'utf8')).split('\n').filter(Boolean).map((l) => JSON.parse(l) as { token: string; stage: string })
    expect(lines.every((l) => l.token === token)).toBe(true)
    expect(new Set(lines.map((l) => l.stage))).toEqual(new Set(['preparing', 'writing', 'checking']))
  })

  it('a card swapped after the person confirmed it is refused: changed, card untouched (on Windows the second listing comes after Clear-Disk, so the card is touched)', async () => {
    const f = await fixture()
    const job = await makeJob(f)
    const sys = system(HOST)
    let calls = 0
    // The first listing is what the person confirmed; the second, after the first change, shows another size.
    const listDrives = async () => {
      calls++
      const list = await sys.listDrives()
      return calls === 1 ? list : list.map((d) => ({ ...d, size: CARD_SIZE * 2 }))
    }
    if (IS_WIN) {
      expect(await runHelper([job], helperDeps(f, { listDrives }))).toBe(4)
      expect(await resultOf(job)).toMatchObject({ outcome: { reason: 'other', cardTouched: true } })
    } else {
      expect(await runHelper([job], helperDeps(f, { listDrives }))).toBe(3)
      expect(await resultOf(job)).toMatchObject({ status: 'refused', reason: 'changed' })
    }
    expect(await hashFile(f.card)).toBe(f.cardHash)
  })

  it('a card that is gone at the first listing is refused, untouched, and no command runs', async () => {
    const f = await fixture()
    const job = await makeJob(f)
    const commands: string[][] = []
    expect(await runHelper([job], helperDeps(f, { listings: [[]], commands }))).toBe(3)
    expect(commands).toEqual([])
    expect(await resultOf(job)).toMatchObject({ status: 'refused' })
    expect(await hashFile(f.card)).toBe(f.cardHash)
  })
  it('a card that is a copy of the source card is refused as is-source-card', async () => {
    const f = await fixture()
    const job = await makeJob(f, { sourceCard: { id: otherCardIdFor(HOST), size: CARD_SIZE, partitions: [part()] } })
    expect(await runHelper([job], helperDeps(f))).toBe(3)
    expect(await resultOf(job)).toMatchObject({ reason: 'is-source-card' })
    expect(await hashFile(f.card)).toBe(f.cardHash)
  })

  it('a card that disappears before the write is failed as card-removed; touched only where a change ran (Windows: Clear-Disk ran first)', async () => {
    const f = await fixture()
    const job = await makeJob(f)
    const sys = system(HOST)
    let calls = 0
    const listDrives = async () => {
      calls++
      return calls === 1 ? sys.listDrives() : []
    }
    expect(await runHelper([job], helperDeps(f, { listDrives }))).toBe(4)
    expect(await resultOf(job)).toMatchObject({ outcome: { reason: 'card-removed', cardTouched: IS_WIN } })
  })
})

describe('the helper: the image, cancel and the app going away', () => {
  it('an image changed after it was checked: failed as other, card untouched', async () => {
    const f = await fixture()
    const job = await makeJob(f)
    const bytes = await readFile(f.image.path)
    bytes[100]! ^= 0x01
    await writeFile(f.image.path, bytes)
    expect(await runHelper([job], helperDeps(f))).toBe(4)
    expect(await resultOf(job)).toMatchObject({ outcome: { reason: 'other', cardTouched: false } })
    expect(await hashFile(f.card)).toBe(f.cardHash)
  })

  it('a cancel file written while the card is being prepared stops it: cancelled; touched only where Clear-Disk ran (Windows)', async () => {
    const f = await fixture()
    const job = await makeJob(f)
    const paths = jobPaths(join(job, '..'))
    const sys = system(HOST)
    const runner: CommandRunner = async (file, args) => {
      // The app asks to cancel just before the first change; the helper must notice and stop before writing.
      await writeFile(paths.cancel, '')
      await new Promise((r) => setTimeout(r, 80))
      return sys.runner(file, args, { timeout: 1 })
    }
    expect(await runHelper([job], helperDeps(f, { runner, listDrives: sys.listDrives }))).toBe(4)
    expect(await resultOf(job)).toMatchObject({ outcome: { reason: 'cancelled', cardTouched: IS_WIN } })
  })
  it('an app that goes away (alive file stale) stops the helper; touched only where Clear-Disk ran (Windows)', async () => {
    const f = await fixture()
    const job = await makeJob(f)
    const sys = system(HOST)
    // The helper's clock jumps ahead only once the card is being prepared, so a slow computer can't trip it sooner.
    let ahead = 0
    const runner: CommandRunner = async (file, args) => {
      // An app that has gone no longer touches its alive file. A minute of that passes, and the helper notices.
      ahead = 60_000
      await new Promise((r) => setTimeout(r, 300))
      return sys.runner(file, args, { timeout: 1 })
    }
    const deps = helperDeps(f, { runner, listDrives: sys.listDrives, staleMs: 30_000, missedChecks: 3, now: () => Date.now() + ahead })
    expect(await runHelper([job], deps)).toBe(4)
    expect(await resultOf(job)).toMatchObject({ outcome: { reason: 'cancelled', cardTouched: IS_WIN } })
    expect(await hashFile(f.card)).toBe(IS_WIN ? await hashFile(f.card) : f.cardHash)
  })
  it('no alive file for long enough (time and missed checks) stops the helper', async () => {
    const f = await fixture()
    const job = await makeJob(f)
    await rm(jobPaths(join(job, '..')).alive)
    const runner: CommandRunner = async () => {
      await new Promise((r) => setTimeout(r, 120))
      return { stdout: '', stderr: '' }
    }
    const deps = helperDeps(f, { runner, staleMs: 50, missedChecks: 2, listDrives: async () => [drive({ partitions: [part({ mountPath: HOST_MOUNT })] })] })
    expect(await runHelper([job], deps)).toBe(4)
    expect(await hashFile(f.card)).toBe(f.cardHash)
  })
})

describe('the app side: startFlash', () => {
  const jobRoot = () => join(WORK, 'app-root')
  const appDeps = (f: Fixture, over: Partial<FlashDeps> = {}): FlashDeps => ({
    enabled: true,
    platform: HOST,
    listDrives: async () => [drive()],
    runner: async () => ({ stdout: '', stderr: '' }),
    ...programPaths(HOST),
    jobRoot: jobRoot(),
    protectedPaths: PROTECTED,
    pollMs: 5,
    ...over
  })
  const request = (f: Fixture, over: Partial<Parameters<typeof startFlash>[0]> = {}) => ({
    target: { id: HOST_CARD, name: 'Reader', size: CARD_SIZE, partitions: [part()] },
    image: imageCheck(f),
    sourceCard: null,
    minCardBytes: 1_000_000,
    ...over
  })
  async function noLeftovers(): Promise<boolean> {
    await mkdir(jobRoot(), { recursive: true })
    return (await readdir(jobRoot())).filter((n) => n.startsWith(FOLDER_PREFIX)).length === 0
  }

  beforeAll(async () => {
    await mkdir(jobRoot(), { recursive: true })
  })

  it.each<[string, Partial<Drive>, Partial<Parameters<typeof startFlash>[0]>, string]>([
    ['changed', { name: 'Other reader' }, {}, 'changed'],
    ['too-small', { size: 1_000_000 }, { target: { id: HOST_CARD, name: 'Reader', size: 1_000_000, partitions: [part()] } }, 'too-small'],
    ['is-source-card', {}, { sourceCard: { id: otherCardIdFor(HOST), size: CARD_SIZE, partitions: [part()] } }, 'is-source-card'],
    ['not-allowed', { system: true }, {}, 'not-allowed']
  ])('refusal %s: the card file is proven unchanged by hash, and no privileged command runs', async (_name, change, req, reason) => {
    const f = await fixture()
    const commands: unknown[] = []
    const before = await hashFile(f.card)
    const outcome = await startFlash(
      request(f, req),
      appDeps(f, {
        listDrives: async () => [drive(change)],
        runner: async (file, args) => {
          commands.push([file, ...args])
          return { stdout: '', stderr: '' }
        }
      })
    )
    expect(outcome).toEqual({ status: 'refused', reason });
    expect(commands).toEqual([])
    expect(await hashFile(f.card)).toBe(before)
    expect(await noLeftovers()).toBe(true)
  })

  it('an image that did not pass its check is failed as other, without anything running', async () => {
    const f = await fixture()
    const commands: unknown[] = []
    const outcome = await startFlash(
      { ...request(f), image: { ok: false, reason: 'damaged' } },
      appDeps(f, { runner: async (...a) => { commands.push(a); return { stdout: '', stderr: '' } } })
    )
    expect(outcome).toEqual({ status: 'failed', reason: 'other', cardTouched: false })
    expect(commands).toEqual([])
  })

  it('the person says no to the password prompt: declined, card untouched, nothing left behind', async () => {
    const f = await fixture()
    const before = await hashFile(f.card)
    const outcome = await startFlash(
      request(f),
      appDeps(f, {
        runner: async () => {
          throw declinedError(HOST)
        }
      })
    )
    expect(outcome).toEqual({ status: 'declined' })
    expect(await hashFile(f.card)).toBe(before)
    expect(await noLeftovers()).toBe(true)
  })

  it('the launch fails before the helper starts: failed other, untouched', async () => {
    const f = await fixture()
    const outcome = await startFlash(request(f), appDeps(f, { runner: async () => { throw new Error('no pkexec') } }))
    expect(outcome).toEqual({ status: 'failed', reason: 'other', cardTouched: false })
  })

  // macOS: the card check (issue 365) runs before the password prompt. The open is injected; no device is opened.
  const macDeps = (f: Fixture, over: Partial<FlashDeps> = {}): FlashDeps =>
    appDeps(f, { platform: 'darwin', listDrives: async () => [drive({ id: MAC_CARD })], ...programPaths('darwin'), ...over })
  const macRequest = (f: Fixture) => request(f, { target: { id: MAC_CARD, name: 'Reader', size: CARD_SIZE, partitions: [part()] } })
  const eperm = async () => {
    throw Object.assign(new Error('EPERM'), { code: 'EPERM' })
  }

  it('macOS: a card the Mac will not open (EPERM) starts no helper, asks for no password, and changes nothing', async () => {
    const f = await fixture()
    const before = await hashFile(f.card)
    const launches: string[] = []
    const outcome = await startFlash(macRequest(f), macDeps(f, {
      rawOpen: eperm,
      runner: async (file) => {
        launches.push(file)
        return { stdout: '', stderr: '' }
      }
    }))
    expect(outcome).toEqual({ status: 'failed', reason: 'not-permitted', cardTouched: false })
    expect(launches).toEqual([])
    expect(await hashFile(f.card)).toBe(before)
    expect(await noLeftovers()).toBe(true)
  })

  it('macOS: the removable-volume question (the open) comes before the password prompt', async () => {
    const f = await fixture()
    const order: string[] = []
    const outcome = await startFlash(macRequest(f), macDeps(f, {
      rawOpen: async (path) => {
        order.push(`open ${path}`)
        return { close: async () => void order.push('close') }
      },
      runner: async (file) => {
        order.push(`launch ${file}`)
        throw declinedError('darwin')
      }
    }))
    expect(outcome).toEqual({ status: 'declined' })
    expect(order).toEqual([`open /dev/rdisk4`, 'close', 'launch /usr/bin/osascript'])
  })

  it('macOS: EACCES is expected and goes on to the password prompt', async () => {
    const f = await fixture()
    const launches: string[] = []
    const outcome = await startFlash(macRequest(f), macDeps(f, {
      rawOpen: async () => {
        throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
      },
      runner: async (file) => {
        launches.push(file)
        throw declinedError('darwin')
      }
    }))
    expect(outcome).toEqual({ status: 'declined' })
    expect(launches).toEqual(['/usr/bin/osascript'])
  })

  // Windows is not run here: its launch needs a drive-letter job path, which a Linux test folder cannot have. mac-access.test.ts covers win32.
  it('linux: the macOS card check is never run, and the launch goes on', async () => {
    const platform = 'linux' as const
    const f = await fixture()
    let opened = 0
    let launches = 0
    const outcome = await startFlash(request(f, { target: { id: cardIdFor(platform), name: 'Reader', size: CARD_SIZE, partitions: [part()] } }), appDeps(f, {
      platform,
      listDrives: async () => [drive({ id: cardIdFor(platform) })],
      ...programPaths(platform),
      rawOpen: async () => {
        opened++
        throw Object.assign(new Error('EPERM'), { code: 'EPERM' })
      },
      runner: async () => {
        launches++
        throw declinedError(platform)
      }
    }))
    // Off macOS the card is not opened by this check: the launch goes on (the helper's own checks run there).
    expect(opened).toBe(0)
    expect(launches).toBe(1)
    expect(outcome).not.toEqual({ status: 'failed', reason: 'not-permitted', cardTouched: false })
  })

  it('an unsafe path to the helper is refused before the job is made', async () => {
    const f = await fixture()
    const outcome = await startFlash(request(f), appDeps(f, { helperPath: '/opt/a;b/helper.js' }))
    expect(outcome).toEqual({ status: 'failed', reason: 'other', cardTouched: false })
    expect(await noLeftovers()).toBe(true)
  })

  it('a full write through the launch: the helper runs in-process with the same arguments as the real one', async () => {
    const f = await fixture()
    const seen: FlashProgress[] = []
    const launches: string[][] = []
    const outcome: FlashOutcome = await startFlash(request(f, { onProgress: (p) => seen.push(p) }), appDeps(f, {
      runner: async (file, args) => {
        launches.push([file, ...args])
        const jobPath = await onlyJobFolder(jobRoot())
        // Stands in for pkexec: it runs the helper as root, and the folder is the user's.
        if (isRoot) await chown(join(jobPath, '..'), 65534, 65534)
        const code = await runHelper([jobPath], helperDeps(f))
        if (code !== 0) throw Object.assign(new Error('helper failed'), { code })
        return { stdout: '', stderr: '' }
      }
    }))
    expect(outcome).toEqual({ status: 'done', bytes: IMAGE_SIZE, checked: true })
    // Each system starts the helper its own way; on Windows the job path is inside base64, so decode it.
    expect(launches[0]![0]).toBe(IS_WIN ? 'powershell.exe' : HOST === 'darwin' ? '/usr/bin/osascript' : '/usr/bin/pkexec')
    if (IS_WIN) {
      const outer = Buffer.from(launches[0]!.at(-1)!, 'base64').toString('utf16le')
      const inner = Buffer.from(/'-EncodedCommand','([A-Za-z0-9+/=]+)'/.exec(outer)![1]!, 'base64').toString('utf16le')
      expect(inner).toContain('job.json')
      expect(inner).not.toContain('cmd.exe')
    }
    expect(seen[0]).toEqual({ stage: 'waiting-for-permission', done: 0, total: 0 })
    expect(seen.some((p) => p.stage === 'checking')).toBe(true)
    expect(await prefixHash(f.card, IMAGE_SIZE)).toBe(f.image.sha256)
    expect(await noLeftovers()).toBe(true)
  })

  it('a helper that stops after writing with a wrong token is not believed: failed, card touched', async () => {
    const f = await fixture()
    const outcome = await startFlash(request(f), appDeps(f, {
      runner: async (_file, args) => {
        const jobPath = await onlyJobFolder(jobRoot())
        if (isRoot) await chown(join(jobPath, '..'), 65534, 65534)
        await runHelper([jobPath], helperDeps(f))
        // Replace the result with one carrying a different token.
        await writeFile(jobPaths(join(jobPath, '..')).result, JSON.stringify({ token: 'f'.repeat(64), status: 'done', bytes: 1 }))
        return { stdout: '', stderr: '' }
      }
    }))
    expect(outcome).toEqual({ status: 'failed', reason: 'other', cardTouched: true })
  })

  it('cancelling while the password prompt is open stops the launch: cancelled, untouched', async () => {
    const f = await fixture()
    const before = await hashFile(f.card)
    let resolveStarted!: () => void
    const started = new Promise<void>((r) => (resolveStarted = r))
    const pending = startFlash(request(f), appDeps(f, {
      runner: (_file, _args, options) =>
        new Promise((_resolve, reject) => {
          resolveStarted()
          options.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { code: 'ABORT_ERR' })))
        })
    }))
    await started
    expect(await cancelFlash()).toBe(true)
    expect(await pending).toEqual({ status: 'failed', reason: 'cancelled', cardTouched: false })
    expect(await hashFile(f.card)).toBe(before)
    expect(await cancelFlash()).toBe(false)
  })

  it('a second write while one runs is refused, and the first finishes normally', async () => {
    const f = await fixture()
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const first = startFlash(request(f), appDeps(f, {
      runner: async () => {
        await gate
        throw declinedError(HOST)
      }
    }))
    await new Promise((r) => setTimeout(r, 20))
    expect(await startFlash(request(f), appDeps(f))).toEqual({ status: 'refused', reason: 'not-allowed' })
    release()
    expect(await first).toEqual({ status: 'declined' })
  })

  it('a switched-off writer refuses and runs nothing', async () => {
    const f = await fixture()
    const commands: unknown[] = []
    const outcome = await startFlash(request(f), appDeps(f, { enabled: false, runner: async (...a) => { commands.push(a); return { stdout: '', stderr: '' } } }))
    expect(outcome).toEqual({ status: 'refused', reason: 'not-allowed' })
    expect(commands).toEqual([])
  })
})

describe('the watchdog: a sleeping computer is not a dead app', () => {
  it('a few missed checks alone do not stop a write, while the time has not passed', async () => {
    const f = await fixture()
    const job = await makeJob(f)
    const paths = jobPaths(join(job, '..'))
    // Alive file stays old, but only a few checks pass before the write finishes.
    const old = new Date(Date.now() - 120_000)
    await utimes(paths.alive, old, old)
    const deps = helperDeps(f, { staleMs: 60_000, missedChecks: 3, pollMs: 5 })
    expect(await runHelper([job], deps)).toBe(0)
  })
})

describe('per system, the drives really change the way the prepare step changes them', () => {
  it.each(['linux', 'darwin', 'win32'] as const)('%s: a full write through the real order is done', async (platform) => {
    const f = await fixture()
    const job = await makeJob(f, {}, 'user', platform)
    const sys = system(platform)
    const deps = helperDeps(f, { platform, runner: sys.runner, listDrives: sys.listDrives, openDevice: (_id, purpose) => openFile(f.card, purpose) })
    expect(await runHelper([job], deps)).toBe(0)
    expect(await resultOf(job)).toMatchObject({ status: 'done', bytes: IMAGE_SIZE })
    expect(await prefixHash(f.card, IMAGE_SIZE)).toBe(f.image.sha256)
    if (platform === 'win32') {
      expect(sys.commands.some((c) => c.includes('Clear-Disk -Number 2'))).toBe(true)
      expect(sys.commands.some((c) => c.includes('Update-HostStorageCache'))).toBe(true)
    }
    if (platform === 'linux') expect(sys.commands).toContain('/usr/bin/umount /media/user/BOOT')
    if (platform === 'darwin') expect(sys.commands).toContain('/usr/sbin/diskutil unmountDisk force /dev/disk4')
  })

  it('Windows: a clear that leaves partitions behind is refused as other, with the card touched', async () => {
    const f = await fixture()
    const job = await makeJob(f, {}, 'user', 'win32')
    const sys = system('win32', { clearLeavesPartitions: true })
    const deps = helperDeps(f, { platform: 'win32', runner: sys.runner, listDrives: sys.listDrives })
    expect(await runHelper([job], deps)).toBe(4)
    expect(await resultOf(job)).toMatchObject({ outcome: { reason: 'other', cardTouched: true } })
  })

  it('Windows: the card is accepted after Clear-Disk even though its partitions are gone', async () => {
    const f = await fixture()
    const job = await makeJob(f, {}, 'user', 'win32')
    const sys = system('win32')
    const deps = helperDeps(f, { platform: 'win32', runner: sys.runner, listDrives: sys.listDrives })
    expect(await runHelper([job], deps)).toBe(0)
  })

  it('Windows: a card that changes size after the clear is refused as changed, touched', async () => {
    const f = await fixture()
    const job = await makeJob(f, {}, 'user', 'win32')
    const sys = system('win32')
    let calls = 0
    const listDrives = async (platform: NodeJS.Platform) => {
      calls++
      const list = await sys.listDrives()
      return calls >= 2 ? list.map((d) => ({ ...d, size: CARD_SIZE * 2 })) : list
    }
    const deps = helperDeps(f, { platform: 'win32', runner: sys.runner, listDrives: (p) => listDrives(p) })
    expect(await runHelper([job], deps)).toBe(4)
    expect(await resultOf(job)).toMatchObject({ outcome: { reason: 'other', cardTouched: true } })
  })

  it('Windows: a bad image never reaches Clear-Disk, and no powershell command runs at all', async () => {
    const f = await fixture()
    const job = await makeJob(f, {}, 'user', 'win32')
    const bytes = await readFile(f.image.path)
    bytes[500]! ^= 0x01
    await writeFile(f.image.path, bytes)
    const sys = system('win32')
    const deps = helperDeps(f, { platform: 'win32', runner: sys.runner, listDrives: sys.listDrives })
    expect(await runHelper([job], deps)).toBe(4)
    expect(sys.commands).toEqual([])
    expect(await resultOf(job)).toMatchObject({ outcome: { reason: 'other', cardTouched: false } })
  })

  it('Windows: a cancel waiting before the start never reaches Clear-Disk', async () => {
    const f = await fixture()
    const job = await makeJob(f, {}, 'user', 'win32')
    await writeFile(jobPaths(join(job, '..')).cancel, '')
    const sys = system('win32')
    const deps = helperDeps(f, { platform: 'win32', runner: sys.runner, listDrives: sys.listDrives })
    expect(await runHelper([job], deps)).toBe(4)
    expect(sys.commands).toEqual([])
    expect(await resultOf(job)).toMatchObject({ outcome: { reason: 'cancelled', cardTouched: false } })
  })

  it('Windows: a cancel that arrives during Clear-Disk reports the card as touched', async () => {
    const f = await fixture()
    const job = await makeJob(f, {}, 'user', 'win32')
    const cancelPath = jobPaths(join(job, '..')).cancel
    const sys = system('win32', { onCommand: (text) => { if (text.includes('Clear-Disk')) void writeFile(cancelPath, '') } })
    const deps = helperDeps(f, { platform: 'win32', runner: sys.runner, listDrives: sys.listDrives, pollMs: 1 })
    expect(await runHelper([job], deps)).toBe(4)
    expect(await resultOf(job)).toMatchObject({ outcome: { reason: 'cancelled', cardTouched: true } })
    expect(sys.commands.filter((c) => c.includes('Clear-Disk'))).toHaveLength(1)
  })

  it('Windows: a failure hiding the letters after both proofs passed is still done', async () => {
    const f = await fixture()
    const job = await makeJob(f, {}, 'user', 'win32')
    const sys = system('win32', {
      onCommand: (text, state) => {
        if (text.includes('Add-PartitionAccessPath')) state.cancelFile = null
      }
    })
    const runner: CommandRunner = async (file, args) => {
      const text = file === 'powershell.exe' ? Buffer.from(args.at(-1)!, 'base64').toString('utf16le') : ''
      if (text.includes('Add-PartitionAccessPath')) throw new Error('could not give the letter back')
      return sys.runner(file, args, { timeout: 1 })
    }
    const deps = helperDeps(f, { platform: 'win32', runner, listDrives: sys.listDrives })
    expect(await runHelper([job], deps)).toBe(0)
    expect(await resultOf(job)).toMatchObject({ status: 'done' })
  })

  it('Windows: a failure hiding the letters does not undo a proven card', async () => {
    const f = await fixture()
    const job = await makeJob(f, {}, 'user', 'win32')
    const sys = system('win32')
    const runner: CommandRunner = async (file, args) => {
      const text = file === 'powershell.exe' ? Buffer.from(args.at(-1)!, 'base64').toString('utf16le') : ''
      if (text.includes('Remove-PartitionAccessPath')) throw new Error('hide failed')
      return sys.runner(file, args, { timeout: 1 })
    }
    const deps = helperDeps(f, { platform: 'win32', runner, listDrives: sys.listDrives })
    expect(await runHelper([job], deps)).toBe(0)
    expect(await resultOf(job)).toMatchObject({ status: 'done' })
  })

  it('Windows: a blank card left by a stopped write is not cleared again, and diskpart is the second choice', () => {
    const script = clearDiskScript(2, 32_000_000_000)
    expect(script.indexOf('REFUSED-SYSTEM')).toBeLessThan(script.indexOf('PartitionStyle'))
    expect(script).toContain("-ne 'RAW'")
    expect(script).toContain('select disk 2`nclean`nexit')
    expect(script).not.toMatch(/select disk (?!2`)/)
  })

  // partprobe is a Linux tool, and the job is built for Linux here, so this test runs on Linux only.
  it.skipIf(!LINUX)('Linux: a partprobe that is not installed does not stop the write (Linux only: partprobe is a Linux tool)', async () => {
    const f = await fixture()
    const job = await makeJob(f, {}, 'user', 'linux')
    const sys = system('linux')
    const runner: CommandRunner = async (file, args, options) => {
      if (file === '/usr/sbin/partprobe') throw new Error('ENOENT')
      return sys.runner(file, args, options)
    }
    expect(await runHelper([job], helperDeps(f, { platform: 'linux', runner, listDrives: sys.listDrives }))).toBe(0)
  })
  it('a card over the 1.1 TB write limit is refused before anything runs', async () => {
    const f = await fixture()
    const job = await makeJob(f)
    const sys = system('linux')
    const big = async () => (await sys.listDrives()).map((d) => ({ ...d, size: 1_200_000_000_000 }))
    expect(await runHelper([job], helperDeps(f, { runner: sys.runner, listDrives: big }))).toBe(3)
    expect(sys.commands).toEqual([])
  })
})

describe('the dry run changes nothing and says what would happen', () => {
  it.each(['linux', 'darwin', 'win32'] as const)('%s: lists the steps, runs no command, and leaves the card alone', async (platform) => {
    const f = await fixture()
    const commands: string[] = []
    const plan = await planFlash({ target: { id: platform === 'win32' ? WIN_CARD : platform === 'darwin' ? MAC_CARD : LINUX_CARD, name: 'Reader', size: CARD_SIZE, partitions: [part({ mountPath: platform === 'win32' ? 'E:\\' : '/media/user/BOOT' })] }, image: imageCheck(f), sourceCard: null, minCardBytes: 1_000_000 }, {
      enabled: false,
      platform,
      listDrives: async () => [drive({ id: platform === 'win32' ? WIN_CARD : platform === 'darwin' ? MAC_CARD : LINUX_CARD, partitions: [part({ mountPath: platform === 'win32' ? 'E:\\' : '/media/user/BOOT' })] })],
      runner: async (file) => {
        commands.push(file)
        return { stdout: '', stderr: '' }
      },
      execPath: platform === 'win32' ? 'C:\\Apps\\R\\electron.exe' : '/opt/rk3326/electron',
      helperPath: platform === 'win32' ? 'C:\\Apps\\R\\helper.js' : '/opt/rk3326/helper.js',
      protectedPaths: PROTECTED
    })
    expect(plan.status).toBe('ready')
    if (plan.status === 'ready') {
      expect(plan.steps.join('\n')).toMatch(platform === 'win32' ? /Clear-Disk/ : platform === 'darwin' ? /diskutil/ : /umount/)
      expect(plan.problems).toEqual([])
    }
    expect(commands).toEqual([])
    expect(await hashFile(f.card)).toBe(f.cardHash)
  })

  it('a dry run with a changed image says so, without a plan', async () => {
    const f = await fixture()
    const bytes = await readFile(f.image.path)
    bytes[9]! ^= 0x01
    await writeFile(f.image.path, bytes)
    const plan = await planFlash({ target: { id: LINUX_CARD, name: 'Reader', size: CARD_SIZE, partitions: [part()] }, image: imageCheck(f), sourceCard: null, minCardBytes: 1_000_000 }, {
      platform: 'linux',
      listDrives: async () => [drive()],
      runner: async () => {
        throw new Error('must not run')
      },
      execPath: '/opt/rk3326/electron',
      helperPath: '/opt/rk3326/helper.js'
    })
    expect(plan).toMatchObject({ status: 'failed', reason: 'other' })
  })

  it('a dry run reports a path that cannot be passed safely, as a problem', async () => {
    const f = await fixture()
    const plan = await planFlash({ target: { id: WIN_CARD, name: 'Reader', size: CARD_SIZE, partitions: [part()] }, image: imageCheck(f), sourceCard: null, minCardBytes: 1_000_000 }, {
      platform: 'win32',
      listDrives: async () => [drive({ id: WIN_CARD })],
      runner: async () => ({ stdout: '', stderr: '' }),
      execPath: 'C:\\Apps\\R\\electron.exe',
      helperPath: 'C:\\Apps\\R"x\\helper.js',
      protectedPaths: PROTECTED
    })
    expect(plan.status === 'ready' && plan.problems.length).toBe(1)
  })
})

describe('the job digest', () => {
  it('is the same for the same fields whatever the key order', () => {
    const base = { targetId: LINUX_CARD, targetName: 'R', expectedSize: 1, partitions: [], sourceCard: null, minCardBytes: 0, imagePath: '/a/b.img', imageSize: 1, imageSha256: 'a'.repeat(64), verify: true, token: 'b'.repeat(64) } as JobFields
    const reordered = Object.fromEntries(Object.entries(base).reverse()) as unknown as JobFields
    expect(digestOf(reordered)).toBe(digestOf(base))
  })
})

describe('the helper: the skipped read-back', () => {
  it('a job that skips the check writes the card, never opens it for reading, and reports checked: false', async () => {
    const f = await fixture()
    const job = await makeJob(f, { verify: false })
    const purposes: string[] = []
    const deps = helperDeps(f, { openDevice: (_id, purpose) => { purposes.push(purpose); return openFile(f.card, purpose) } })
    expect(await runHelper([job], deps)).toBe(0)
    expect(await resultOf(job)).toMatchObject({ status: 'done', bytes: IMAGE_SIZE, checked: false })
    expect(purposes.includes('read')).toBe(false)
    expect(await prefixHash(f.card, IMAGE_SIZE)).toBe(f.image.sha256)
  })

  it('a job without a verify flag of the right type is refused, so a skip cannot be made by accident', async () => {
    const f = await fixture()
    const job = await makeJob(f)
    const raw = JSON.parse(await readFile(job, 'utf8')) as Record<string, unknown>
    delete raw.verify
    await writeFile(job, JSON.stringify(raw))
    expect(await runHelper([job], helperDeps(f))).toBe(3)
  })
})
