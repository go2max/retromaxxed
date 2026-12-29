import { readFileSync, realpathSync } from 'node:fs'
import { mkdir, mkdtemp, rm, symlink, writeFile, chmod, chown, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { checkFlash, resolveForCheck, type SourceCard } from '../src/core/flash/check'
import { FLASHING_ENABLED } from '../src/core/flash/switch'
import { assertNoFlash, FlashBusyError, isFlashRunning, startFlash, type FlashDeps } from '../src/core/flash'
import { tryAcquireFlashLock } from '../src/core/flash/lock'
import { isSafePath, digestOf, createJobFolder, readJobFile, validateJob, writeJob, JOB_FILE, type JobFields, FOLDER_PREFIX } from '../src/core/flash/job'
import {
  afterHeadWrite, afterProof, appleScriptQuote, clearDiskScript, encodePowerShell, hideCardLetters, hideLettersScript, prepareCard, privilegedLaunch, type CommandRunner
} from '../src/core/flash/platform'
import { isInside, isValidDriveId, rawDevicePath, samePath, windowsDiskNumber } from '../src/core/flash/guard'
import type { Drive, Partition } from '../src/core/types'
import type { FlashTarget, ImageCheck } from '../src/core/move-types'

// The OS temporary folder, resolved to its real path. Nothing is written anywhere else.
const SCRATCH = realpathSync.native(tmpdir())
const WORK = join(SCRATCH, `flash-${process.pid}`)
const isRoot = typeof process.getuid === 'function' && process.getuid() === 0
/** The computer this runs on. Tests that play the real part use these; pure logic tests keep explicit fake platforms. */
const HOST = process.platform
const IS_WIN = HOST === 'win32'
const HOST_CARD = IS_WIN ? '\\\\.\\PHYSICALDRIVE2' : HOST === 'darwin' ? '/dev/disk4' : '/dev/sdb'
/** An absolute folder for this computer, for paths that a job must hold. */
const ABS = IS_WIN ? 'C:\\srv' : '/srv'
const LINUX_CARD = '/dev/sdb'
const PROTECTED = ['/home/someone', '/tmp/app-install']
const MIN = 1_000_000_000

const part = (over: Partial<Partition> = {}): Partition => ({ label: 'BOOT', filesystem: 'vfat', size: 100_000_000, mountPath: null, ...over })
const card = (over: Partial<Drive> = {}): Drive => ({
  id: LINUX_CARD, name: 'Reader', size: 32_000_000_000, bus: 'usb', removable: true, system: false,
  partitions: [part(), part({ label: 'ROOT', filesystem: 'ext4', size: 31_000_000_000 })], ...over
})
const targetOf = (d: Drive): FlashTarget => ({ id: d.id, name: d.name, size: d.size ?? 0, partitions: d.partitions.map((p) => ({ ...p })) })
const IMAGE: Extract<ImageCheck, { ok: true }> = {
  ok: true, path: '/srv/images/arkos.img', size: 2_000_000_000, sha256: 'a'.repeat(64), sha1: 'b'.repeat(40), partitions: []
}
const opts = { platform: 'linux' as const, minCardBytes: MIN, protectedPaths: PROTECTED }

describe('checkFlash: refusals, in order', () => {
  it('allows a card that is what the person confirmed', () => {
    const d = card()
    expect(checkFlash(targetOf(d), [d], IMAGE, null, opts)).toEqual({ ok: true })
  })

  it.each<[string, () => Partial<Drive>, string]>([
    ['the system drive', () => ({ system: true }), 'not-allowed'],
    ['a fixed drive', () => ({ removable: false }), 'not-allowed'],
    ['an internal connection', () => ({ bus: 'nvme' }), 'not-allowed'],
    ['a size over the safety limit', () => ({ size: 3_000_000_000_000 }), 'not-allowed'],
    ['a mount holding the home folder', () => ({ partitions: [part({ mountPath: '/home' })] }), 'not-allowed'],
    ['a mount holding the temporary folder', () => ({ partitions: [part({ mountPath: '/tmp' })] }), 'not-allowed'],
    ['a mount holding the app', () => ({ partitions: [part({ mountPath: '/tmp/app-install' })] }), 'not-allowed'],
    ['a mount holding the app, nested', () => ({ partitions: [part({ mountPath: '/tmp' })] }), 'not-allowed'],
    ['a card over the 1.1 TB write limit', () => ({ size: 1_200_000_000_000 }), 'not-allowed']
  ])('refuses %s as not-allowed', (_name, change, reason) => {
    const d = card(change())
    const r = checkFlash(targetOf(d), [d], IMAGE, null, { ...opts, protectedPaths: [...PROTECTED] })
    expect(r).toEqual({ ok: false, reason })
  })

  it('refuses a drive that is not in the fresh list', () => {
    const d = card()
    expect(checkFlash(targetOf(d), [card({ id: '/dev/sdc' })], IMAGE, null, opts)).toEqual({ ok: false, reason: 'not-allowed' })
    expect(checkFlash(targetOf(d), [], IMAGE, null, opts)).toEqual({ ok: false, reason: 'not-allowed' })
  })

  it.each([
    ['empty id', ''],
    ['a shell line', '/dev/sdb; rm -rf /'],
    ['a glob', '/dev/sd*'],
    ['a partition, not the disk', '/dev/sdb1'],
    ['an id from another system', '\\\\.\\PHYSICALDRIVE2'],
    ['a newline', '/dev/sdb\n'],
    ['a dollar expansion', '/dev/$(sdb)']
  ])('refuses a bad id (%s) as not-allowed, even if listed', (_name, id) => {
    const d = card({ id })
    expect(checkFlash(targetOf(d), [d], IMAGE, null, opts)).toEqual({ ok: false, reason: 'not-allowed' })
  })

  it('refuses a card whose size, name or partitions changed since the person confirmed', () => {
    const confirmed = card()
    const t = targetOf(confirmed)
    expect(checkFlash(t, [card({ size: 64_000_000_000 })], IMAGE, null, opts)).toEqual({ ok: false, reason: 'changed' })
    expect(checkFlash(t, [card({ name: 'Other reader' })], IMAGE, null, opts)).toEqual({ ok: false, reason: 'changed' })
    expect(checkFlash(t, [card({ partitions: [part({ label: 'GAMES' })] })], IMAGE, null, opts)).toEqual({ ok: false, reason: 'changed' })
    expect(checkFlash(t, [card({ partitions: [part({ size: 1 })] })], IMAGE, null, opts)).toEqual({ ok: false, reason: 'changed' })
  })

  it('does not count a mount appearing as a change', () => {
    const confirmed = card()
    const t = targetOf(confirmed)
    const mounted = card({ partitions: confirmed.partitions.map((p) => ({ ...p, mountPath: '/media/user/BOOT' })) })
    expect(checkFlash(t, [mounted], { ...IMAGE, path: '/srv/x.img' }, null, opts)).toEqual({ ok: true })
  })

  it('with one card reader, takes a new card that shows up under the old card\'s id', () => {
    const d = card()
    const bigger: SourceCard = { id: LINUX_CARD, size: d.size! * 2, partitions: d.partitions }
    expect(checkFlash(targetOf(d), [d], IMAGE, bigger, opts)).toEqual({ ok: true })
    const otherParts: SourceCard = { id: LINUX_CARD, size: d.size!, partitions: [part({ size: 1 }), part({ size: 2 }), part({ size: 3 })] }
    expect(checkFlash(targetOf(d), [d], IMAGE, otherParts, opts)).toEqual({ ok: true })
  })

  it('keeps the old card safe when it comes back under another id, before its names have been read', () => {
    const old = card({ id: '/dev/sdb' })
    const source: SourceCard = { id: '/dev/sdb', size: old.size!, partitions: old.partitions }
    const back = card({ id: '/dev/sdc', partitions: old.partitions.map((p) => ({ ...p, label: null, filesystem: null, mountPath: null })) })
    expect(checkFlash(targetOf(back), [back], IMAGE, source, opts)).toEqual({ ok: false, reason: 'is-source-card' })
    const unread = card({ id: '/dev/sdc', partitions: [] })
    expect(checkFlash(targetOf(unread), [unread], IMAGE, source, opts)).toEqual({ ok: false, reason: 'is-source-card' })
    // Only the helper may say that it emptied the card itself, after the first look had passed.
    expect(checkFlash(targetOf(unread), [unread], IMAGE, source, { ...opts, clearedByUs: true })).toEqual({ ok: true })
    expect(checkFlash(targetOf(back), [back], IMAGE, source, { ...opts, clearedByUs: true })).toEqual({ ok: false, reason: 'is-source-card' })
  })

  it('refuses a card with the same size and partitions as the source, even under another id', () => {
    const d = card({ id: '/dev/sdc' })
    const source: SourceCard = { id: '/dev/sdb', size: d.size!, partitions: d.partitions.map((p) => ({ ...p, mountPath: '/media/x' })) }
    expect(checkFlash(targetOf(d), [d], IMAGE, source, opts)).toEqual({ ok: false, reason: 'is-source-card' })
  })

  it('allows a different card when the source has different partitions', () => {
    const d = card({ id: '/dev/sdc' })
    const source: SourceCard = { id: '/dev/sdb', size: d.size!, partitions: [part({ label: 'OTHER', size: 5_000_000 })] }
    expect(checkFlash(targetOf(d), [d], IMAGE, source, opts)).toEqual({ ok: true })
  })

  it('refuses an image that sits on the target card', () => {
    const d = card({ partitions: [part({ mountPath: '/media/user/BOOT' }), part({ label: 'ROOT', mountPath: '/media/user/ROOT' })] })
    const onCard = { ...IMAGE, path: '/media/user/BOOT/images/arkos.img' }
    expect(checkFlash(targetOf(d), [d], onCard, null, opts)).toEqual({ ok: false, reason: 'image-on-card' })
    // A folder whose name only starts the same way is not the card.
    const similar = { ...IMAGE, path: '/media/user/BOOT2/arkos.img' }
    expect(checkFlash(targetOf(d), [d], similar, null, opts)).toEqual({ ok: true })
  })

  it('refuses an image bigger than the card', () => {
    const d = card({ size: 1_500_000_000 })
    expect(checkFlash(targetOf(d), [d], IMAGE, null, { ...opts, minCardBytes: 0 })).toEqual({ ok: false, reason: 'too-small' })
  })

  it('refuses a card under the system minimum', () => {
    const d = card({ size: 4_000_000_000 })
    expect(checkFlash(targetOf(d), [d], { ...IMAGE, size: 1 }, null, { ...opts, minCardBytes: 8_000_000_000 })).toEqual({ ok: false, reason: 'too-small' })
  })

  it('the first failing check decides: a changed, source, too-small card reports changed', () => {
    const d = card({ size: 1 })
    const t = targetOf(card())
    expect(checkFlash(t, [d], IMAGE, { id: LINUX_CARD, size: 1, partitions: [] }, opts)).toEqual({ ok: false, reason: 'changed' })
  })

  it('handles macOS and Windows ids on their own systems only', () => {
    const mac = card({ id: '/dev/disk4', bus: 'Secure Digital' })
    expect(checkFlash(targetOf(mac), [mac], IMAGE, null, { ...opts, platform: 'darwin' })).toEqual({ ok: true })
    expect(checkFlash(targetOf(mac), [mac], IMAGE, null, { ...opts, platform: 'linux' })).toEqual({ ok: false, reason: 'not-allowed' })
    const win = card({ id: '\\\\.\\PHYSICALDRIVE2', bus: 'USB', partitions: [part({ mountPath: 'E:\\' })] })
    expect(checkFlash(targetOf(win), [win], { ...IMAGE, path: 'D:\\img\\x.img' }, null, { ...opts, platform: 'win32', protectedPaths: ['C:\\Users\\me'] })).toEqual({ ok: true })
    expect(checkFlash(targetOf(win), [win], { ...IMAGE, path: 'E:\\x.img' }, null, { ...opts, platform: 'win32', protectedPaths: ['C:\\Users\\me'] })).toEqual({ ok: false, reason: 'image-on-card' })
  })

  it('leaves the target untouched: it only reads its inputs', () => {
    const d = card()
    const before = JSON.stringify(d)
    checkFlash(targetOf(d), [d], IMAGE, null, opts)
    expect(JSON.stringify(d)).toBe(before)
  })
})

describe('ids and paths', () => {
  it('matches the strict id patterns per system', () => {
    expect(isValidDriveId('/dev/sdb', 'linux')).toBe(true)
    expect(isValidDriveId('/dev/mmcblk0', 'linux')).toBe(true)
    expect(isValidDriveId('/dev/mmcblk0p1', 'linux')).toBe(false)
    expect(isValidDriveId('/dev/disk4', 'darwin')).toBe(true)
    expect(isValidDriveId('/dev/disk4s1', 'darwin')).toBe(false)
    expect(isValidDriveId('\\\\.\\PHYSICALDRIVE2', 'win32')).toBe(true)
    expect(isValidDriveId('\\\\.\\PHYSICALDRIVE2', 'linux')).toBe(false)
    expect(isValidDriveId('/dev/sdb', 'freebsd' as NodeJS.Platform)).toBe(false)
  })

  it('maps the write device, and reads the Windows disk number', () => {
    expect(rawDevicePath('/dev/disk4', 'darwin')).toBe('/dev/rdisk4')
    expect(rawDevicePath('/dev/sdb', 'linux')).toBe('/dev/sdb')
    expect(windowsDiskNumber('\\\\.\\PHYSICALDRIVE12')).toBe(12)
    expect(windowsDiskNumber('\\\\.\\PHYSICALDRIVE12x')).toBeNull()
  })

  it('isInside and samePath respect folder boundaries and case where the system does', () => {
    expect(isInside('/home/user/x', '/home', 'linux')).toBe(true)
    expect(isInside('/homes/x', '/home', 'linux')).toBe(false)
    expect(isInside('/media/a', '/media/a', 'linux')).toBe(true)
    expect(isInside('C:\\Users\\Me', 'c:\\users', 'win32')).toBe(true)
    expect(isInside('/Users/Me', '/users', 'linux')).toBe(false)
    expect(samePath('/dev/sdb', '/dev/sdb/', 'linux')).toBe(true)
    expect(isInside('/x', '', 'linux')).toBe(false)
  })
})

describe('the switch and the lock', () => {
  it('is on, because the app itself asks for a separate opt-in before every write', () => {
    expect(FLASHING_ENABLED).toBe(true)
  })

  it('startFlash refuses with the switch off, without listing drives or running anything', async () => {
    const calls: string[] = []
    const deps: FlashDeps = {
      platform: 'linux',
      listDrives: async () => {
        calls.push('list')
        return []
      },
      runner: async () => {
        calls.push('run')
        return { stdout: '', stderr: '' }
      },
      execPath: '/usr/bin/node',
      helperPath: '/x/helper.js',
      enabled: false
    }
    const d = card()
    const outcome = await startFlash({ target: targetOf(d), image: IMAGE, sourceCard: null, minCardBytes: MIN }, deps)
    expect(outcome).toEqual({ status: 'refused', reason: 'not-allowed' })
    expect(calls).toEqual([])
  })

  it('only one holder at a time; assertNoFlash throws while held', () => {
    const release = tryAcquireFlashLock()
    expect(release).not.toBeNull()
    expect(isFlashRunning()).toBe(true)
    expect(tryAcquireFlashLock()).toBeNull()
    expect(() => assertNoFlash()).toThrow(FlashBusyError)
    release!()
    release!()
    expect(isFlashRunning()).toBe(false)
    expect(() => assertNoFlash()).not.toThrow()
  })
})

describe('the job file', () => {
  let folder: string
  const fields = (over: Partial<JobFields> = {}): Omit<JobFields, 'token'> => ({
    targetId: HOST_CARD,
    targetName: 'Reader',
    expectedSize: 32_000_000_000,
    partitions: [part()],
    sourceCard: null,
    minCardBytes: MIN,
    imagePath: `${ABS}/images/arkos.img`,
    imageSize: 2_000_000_000,
    imageSha256: 'a'.repeat(64),
    verify: true,
    ...over
  })

  beforeAll(async () => {
    await mkdir(WORK, { recursive: true })
  })
  afterAll(async () => {
    await rm(WORK, { recursive: true, force: true })
  })

  /** A job as the app makes it: in a folder the user owns, so the helper's root-owned check does not apply. */
  async function freshJob(over: Partial<JobFields> = {}, owner: 'user' | 'root' = 'user') {
    folder = await createJobFolder(WORK)
    if (isRoot && owner === 'user') await chown(folder, 65534, 65534)
    const path = await writeJob(folder, fields(over), HOST)
    if (isRoot && owner === 'user') await chown(path, 65534, 65534)
    return path
  }

  async function rewrite(path: string, change: (o: Record<string, unknown>) => void) {
    const o = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>
    change(o)
    await writeFile(path, JSON.stringify(o))
  }

  it('writes a private folder and reads back a valid job', async () => {
    const path = await freshJob()
    expect(basename(folder).startsWith(FOLDER_PREFIX)).toBe(true)
    const verdict = await readJobFile(path, HOST)
    expect(verdict.ok).toBe(true)
    if (verdict.ok) expect(verdict.job.token).toMatch(/^[0-9a-f]{64}$/)
  })

  it('refuses a job changed after it was written, whichever field', async () => {
    const otherCard = IS_WIN ? '\\\\.\\PHYSICALDRIVE3' : HOST === 'darwin' ? '/dev/disk5' : '/dev/sdc'
    for (const [key, value] of [['imageSha256', 'b'.repeat(64)], ['targetId', otherCard], ['expectedSize', 1], ['imagePath', `${ABS}/other.img`], ['minCardBytes', 0]] as const) {
      const path = await freshJob()
      await rewrite(path, (o) => {
        o[key] = value
      })
      const verdict = await readJobFile(path, HOST)
      expect(verdict, key).toEqual({ ok: false, reason: 'job changed after it was written' })
    }
  })

  it('refuses extra or missing fields, and an unknown version', async () => {
    let path = await freshJob()
    await rewrite(path, (o) => {
      o.extra = 'x'
    })
    expect((await readJobFile(path, HOST)).ok).toBe(false)
    path = await freshJob()
    await rewrite(path, (o) => {
      delete o.token
    })
    expect((await readJobFile(path, HOST)).ok).toBe(false)
    path = await freshJob()
    await rewrite(path, (o) => {
      o.version = 2
    })
    expect(await readJobFile(path, HOST)).toEqual({ ok: false, reason: 'unknown version' })
  })

  it.each<[string, Partial<JobFields>, string]>([
    ['a shell line as the target', { targetId: '/dev/sdb; reboot' }, 'bad target id'],
    ['a partition as the target', { targetId: '/dev/sdb1' }, 'bad target id'],
    ['a relative image path', { imagePath: 'images/a.img' }, 'bad image path'],
    ['a parent step in the image path', { imagePath: '/srv/../etc/a.img' }, 'bad image path'],
    ['a newline in the image path', { imagePath: '/srv/a\n.img' }, 'bad image path'],
    ['a control character in the name', { targetName: 'Reader\u0007' }, 'bad target name'],
    ['a negative expected size', { expectedSize: -1 }, 'bad expected size'],
    ['a fractional image size', { imageSize: 1.5 }, 'bad image size'],
    ['a short hash', { imageSha256: 'abc' }, 'bad image hash']
  ])('refuses %s', async (_name, change, reason) => {
    const path = await freshJob()
    const raw = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>
    const forged: Record<string, unknown> = { ...raw, ...change }
    // Re-seal the digest, so only the field check can refuse it.
    forged.digest = digestOf({ ...forged, token: forged.token } as unknown as JobFields)
    expect(validateJob(forged, HOST)).toEqual({ ok: false, reason })
  })

  it('paths with apostrophes and letters from any language are accepted: they are data, never a shell', async () => {
    const cases = [`${ABS}/O'Brien/arkos.img`, `${ABS}/Ärger/é/arkos.img`, `${ABS}/$(reboot).img`]
    // A backtick is refused on Windows, where PowerShell and cmd treat it as an escape. It is data elsewhere.
    if (!IS_WIN) cases.push(`${ABS}/\`id\`.img`)
    for (const imagePath of cases) {
      expect(validateJob(forgeWith({ imagePath }), HOST).ok, imagePath).toBe(true)
    }
    expect(isSafePath('/srv/Ärger/é/a.img', 'linux')).toBe(true)
    expect(isSafePath('C:\\srv\\O\'Brien\\a.img', 'win32')).toBe(true)
  })

  it('a quote in a label is data, refused only if it has control characters, and never reaches a command', async () => {
    const quoted = validateJob(
      forgeWith({ partitions: [part({ label: "x'; reboot #" })] }),
      HOST
    )
    expect(quoted.ok).toBe(true)
    expect(validateJob(forgeWith({ partitions: [part({ label: 'x\n;reboot' })] }), HOST)).toEqual({ ok: false, reason: 'bad partitions' })
  })

  it('refuses partitions with extra fields, and a source card with a bad id', () => {
    expect(validateJob(forgeWith({ partitions: [{ ...part(), extra: 1 }] }), HOST).ok).toBe(false)
    expect(validateJob(forgeWith({ sourceCard: { id: '/dev/sd;x', size: 1, partitions: [] } }), HOST)).toEqual({ ok: false, reason: 'bad source card id' })
  })

  it('refuses a job file that is not in a flash folder', async () => {
    const path = await freshJob()
    const outside = join(WORK, 'plain')
    await mkdir(outside, { recursive: true })
    await writeFile(join(outside, JOB_FILE), await readFile(path))
    expect(await readJobFile(join(outside, JOB_FILE), HOST)).toEqual({ ok: false, reason: 'job is not in a flash folder' })
  })

  // Windows has no file modes in this sense: its private folder is per user. Checked on Linux and macOS.
  it.skipIf(IS_WIN)('refuses a folder that is not private, or a file others can read (skipped on Windows: no Unix modes)', async () => {
    const path = await freshJob()
    const outside = join(WORK, 'plain')
    await mkdir(outside, { recursive: true })
    await writeFile(join(outside, JOB_FILE), await readFile(path))
    expect(await readJobFile(join(outside, JOB_FILE), HOST)).toEqual({ ok: false, reason: 'job is not in a flash folder' })
    await chmod(folder, 0o755)
    expect(await readJobFile(path, HOST)).toEqual({ ok: false, reason: 'job folder is not private' })
    await chmod(folder, 0o700)
    await chmod(path, 0o644)
    expect(await readJobFile(path, HOST)).toEqual({ ok: false, reason: 'job file is readable by others' })
    await chmod(path, 0o600)
    expect((await readJobFile(path, HOST)).ok).toBe(true)
  })

  // Creating symbolic links needs a Windows right that normal accounts do not have, so this runs on Linux and macOS only.
  it.skipIf(IS_WIN)('refuses a job that is a symbolic link (skipped on Windows: links need a privilege)', async () => {
    const path = await freshJob()
    const link = join(folder, 'link-src')
    await writeFile(link, '{}')
    await rm(path)
    await symlink(link, path)
    expect((await readJobFile(path, HOST)).ok).toBe(false)
  })

  it.runIf(isRoot)('when the helper runs as root, refuses a folder root owns (runs only as root, so only on Linux and macOS)', async () => {
    const path = await freshJob({}, 'root')
    expect(await readJobFile(path, HOST)).toEqual({ ok: false, reason: 'job folder belongs to root' })
  })

  it('refuses to write an invalid job', async () => {
    const f = await createJobFolder(WORK)
    await expect(writeJob(f, fields({ imagePath: 'relative.img' }), HOST)).rejects.toThrow(/invalid job/)
  })
})

function forgeWith(change: Record<string, unknown>): Record<string, unknown> {
  const base: Record<string, unknown> = {
    version: 1,
    targetId: HOST_CARD,
    targetName: 'Reader',
    expectedSize: 32_000_000_000,
    partitions: [part()],
    sourceCard: null,
    minCardBytes: MIN,
    imagePath: `${ABS}/images/arkos.img`,
    imageSize: 2_000_000_000,
    imageSha256: 'a'.repeat(64),
    verify: true,
    token: 'c'.repeat(64)
  }
  const merged = { ...base, ...change }
  const { digest: _ignored, ...fields } = merged as Record<string, unknown> & { digest?: string }
  return { ...merged, digest: digestOf(fields as unknown as JobFields) }
}

describe('per-system commands (text only, run through a fake runner)', () => {
  const paths = { execPath: '/opt/rk3326/electron', helperPath: '/opt/rk3326/helper.js', jobPath: '/tmp/rk3326-flash-abc/job.json' }

  it('Linux launches the helper through pkexec, with fixed arguments', () => {
    const launch = privilegedLaunch('linux', paths)!
    expect(launch.file).toBe('/usr/bin/pkexec')
    expect(launch.args).toEqual(['/usr/bin/env', 'ELECTRON_RUN_AS_NODE=1', paths.execPath, paths.helperPath, paths.jobPath])
  })

  it('macOS launches it with osascript and administrator privileges, with quoted fixed paths', () => {
    const launch = privilegedLaunch('darwin', paths)!
    expect(launch.file).toBe('/usr/bin/osascript')
    expect(launch.args[0]).toBe('-e')
    expect(launch.args[1]).toContain('with administrator privileges')
    expect(launch.args[1]).toContain("'/tmp/rk3326-flash-abc/job.json'")
  })

  it('Windows launches it with -EncodedCommand, through Start-Process -Verb RunAs', () => {
    const wpaths = { execPath: 'C:\\Apps\\RK3326\\electron.exe', helperPath: 'C:\\Apps\\RK3326\\helper.js', jobPath: 'C:\\Users\\me\\AppData\\Local\\Temp\\rk3326-flash-x\\job.json' }
    const launch = privilegedLaunch('win32', wpaths)!
    expect(launch.file).toBe('powershell.exe')
    expect(launch.args.slice(0, 3)).toEqual(['-NoProfile', '-NonInteractive', '-EncodedCommand'])
    const script = Buffer.from(launch.args[3]!, 'base64').toString('utf16le')
    expect(script).toContain('Start-Process')
    expect(script).toContain('-Verb RunAs')
    expect(script).toContain('DECLINED')
  })

  it('refuses paths that cannot be passed safely, and accepts unusual ones as data', () => {
    expect(privilegedLaunch('linux', { ...paths, jobPath: '/tmp/x\nreboot/job.json' })).toBeNull()
    expect(privilegedLaunch('linux', { ...paths, helperPath: 'relative/helper.js' })).toBeNull()
    expect(privilegedLaunch('linux', { ...paths, jobPath: "/tmp/O'Brien/job.json" })).not.toBeNull()
    const winPaths = { execPath: 'C:\\Apps\\R\\electron.exe', helperPath: 'C:\\Apps\\R\\helper.js', jobPath: 'C:\\x\\job.json' }
    expect(privilegedLaunch('win32', { ...winPaths, jobPath: 'C:\\x\\a"b\\job.json' })).toBeNull()
    expect(privilegedLaunch('win32', { ...winPaths, jobPath: 'C:\\x\\\u2019b\\job.json' })).toBeNull()
    expect(privilegedLaunch('win32', { ...winPaths, jobPath: '\\\\server\\share\\job.json' })).toBeNull()
    expect(privilegedLaunch('win32', { ...winPaths, jobPath: 'C:\\Users\\Zoë\\rk3326-flash-x\\job.json' })).not.toBeNull()
    expect(privilegedLaunch('freebsd' as NodeJS.Platform, paths)).toBeNull()
  })

  it('macOS shell-quotes the paths, so an apostrophe cannot end the quoting', () => {
    const launch = privilegedLaunch('darwin', { ...paths, jobPath: "/tmp/O'Brien/job.json" })!
    // sh quoting gives '/tmp/O'\''Brien/job.json'; AppleScript escaping doubles the backslash.
    expect(launch.args[1]).toContain(`'/tmp/O'\\\\''Brien/job.json'`)
  })

  it('Windows: the paths only reach PowerShell inside base64 and single quotes, with apostrophes doubled', () => {
    const launch = privilegedLaunch('win32', { execPath: 'C:\\Apps\\R\\electron.exe', helperPath: 'C:\\Apps\\R\\helper.js', jobPath: "C:\\Users\\O'Brien\\rk3326-flash-x\\job.json" })!
    const outer = Buffer.from(launch.args[3]!, 'base64').toString('utf16le')
    const b64 = /'-EncodedCommand','([A-Za-z0-9+/=]+)'/.exec(outer)![1]!
    const inner = Buffer.from(b64, 'base64').toString('utf16le')
    expect(inner).toContain("$env:ELECTRON_RUN_AS_NODE = '1'")
    expect(inner).toContain("'C:\\Users\\O''Brien\\rk3326-flash-x\\job.json'")
    expect(outer).not.toContain('cmd.exe')
    expect(outer).toContain('-Verb RunAs')
  })

  it('Windows rescan and letter hooks run the expected commands; a failing letter step does not stop them', async () => {
    const calls: string[] = []
    const runner: CommandRunner = async (_f, args) => {
      calls.push(Buffer.from(args.at(-1)!, 'base64').toString('utf16le'))
      return { stdout: '', stderr: '' }
    }
    await afterHeadWrite('win32', '\\\\.\\PHYSICALDRIVE2', runner)
    expect(calls[0]).toContain('Update-HostStorageCache')
    expect(calls[1]).toContain('Remove-PartitionAccessPath -DiskNumber 2')
    calls.length = 0
    await afterProof('win32', '\\\\.\\PHYSICALDRIVE2', runner)
    expect(calls[0]).toContain('Add-PartitionAccessPath -DiskNumber 2')
  })

  it('Linux partprobe is best effort: its failure is ignored; macOS and Windows run nothing else after the write without the letter steps', async () => {
    const calls: string[] = []
    const runner: CommandRunner = async (file) => {
      calls.push(file)
      throw new Error('partprobe not installed')
    }
    await expect(afterHeadWrite('linux', '/dev/sdb', runner)).resolves.toBeUndefined()
    expect(calls).toEqual(['/usr/sbin/partprobe'])
    calls.length = 0
    await afterHeadWrite('darwin', '/dev/disk4', runner)
    await afterProof('linux', '/dev/sdb', runner)
    expect(calls).toEqual([])
  })

  it('AppleScript quoting escapes quotes and backslashes', () => {
    expect(appleScriptQuote('a"b\\c')).toBe('"a\\"b\\\\c"')
  })

  it('the Windows scripts only take an integer disk number and check size, bus and system flags first', () => {
    const script = clearDiskScript(2, 32_000_000_000)
    expect(script).toContain('Get-Disk -Number 2')
    expect(script).toContain('IsSystem -or $d.IsBoot')
    expect(script).toContain("'USB','SD','MMC'")
    expect(script.indexOf('REFUSED-SYSTEM')).toBeLessThan(script.indexOf('Clear-Disk'))
    expect(() => clearDiskScript(Number.NaN, 1)).toThrow(RangeError)
    expect(() => clearDiskScript(2, -5)).toThrow(RangeError)
    expect(() => hideLettersScript(1.5)).toThrow(RangeError)
    expect(hideLettersScript(3)).toContain('Remove-PartitionAccessPath -DiskNumber 3')
    expect(encodePowerShell('x')).toBe(Buffer.from('x', 'utf16le').toString('base64'))
  })

  it('prepareCard on Linux unmounts each mounted partition by its path, and changes no data', async () => {
    const calls: string[][] = []
    const runner: CommandRunner = async (file, args) => {
      calls.push([file, ...args])
      return { stdout: '', stderr: '' }
    }
    const result = await prepareCard('linux', { id: LINUX_CARD, expectedSize: 1, partitions: [part({ mountPath: '/media/a b' }), part({ mountPath: null })] }, runner)
    expect(result).toEqual({ ok: true, touched: false })
    expect(calls).toEqual([['/usr/bin/umount', '/media/a b']])
  })

  it('prepareCard on macOS force-unmounts the whole disk', async () => {
    const calls: string[][] = []
    const runner: CommandRunner = async (file, args) => {
      calls.push([file, ...args])
      return { stdout: '', stderr: '' }
    }
    await prepareCard('darwin', { id: '/dev/disk4', expectedSize: 1, partitions: [] }, runner)
    expect(calls).toEqual([['/usr/sbin/diskutil', 'unmountDisk', 'force', '/dev/disk4']])
  })

  it('prepareCard on Windows clears the disk and says it touched the card only when cleared', async () => {
    const runner: CommandRunner = async () => ({ stdout: 'CLEARED\n', stderr: '' })
    expect(await prepareCard('win32', { id: '\\\\.\\PHYSICALDRIVE2', expectedSize: 1, partitions: [] }, runner)).toEqual({ ok: true, touched: true })
    const refused: CommandRunner = async () => {
      throw Object.assign(new Error('exit 3'), { stdout: 'REFUSED-SIZE\n' })
    }
    expect(await prepareCard('win32', { id: '\\\\.\\PHYSICALDRIVE2', expectedSize: 1, partitions: [] }, refused)).toEqual({ ok: false, touched: false })
    const broken: CommandRunner = async () => {
      throw new Error('powershell died')
    }
    expect(await prepareCard('win32', { id: '\\\\.\\PHYSICALDRIVE2', expectedSize: 1, partitions: [] }, broken)).toEqual({ ok: false, touched: true })
  })

  it('hideCardLetters runs only on Windows', async () => {
    const calls: string[] = []
    const runner: CommandRunner = async (file) => {
      calls.push(file)
      return { stdout: '', stderr: '' }
    }
    await hideCardLetters('linux', '/dev/sdb', runner)
    await hideCardLetters('darwin', '/dev/disk4', runner)
    expect(calls).toEqual([])
    await hideCardLetters('win32', '\\\\.\\PHYSICALDRIVE2', runner)
    expect(calls).toEqual(['powershell.exe'])
  })
})

describe('reading a job from disk never follows a bad path', () => {
  it('refuses a relative job path and a path that is not job.json', async () => {
    expect(await readJobFile('job.json', 'linux')).toEqual({ ok: false, reason: 'bad job path' })
    expect(await readJobFile('/tmp/rk3326-flash-x/other.json', 'linux')).toEqual({ ok: false, reason: 'bad job path' })
  })

  it('reads nothing that is not there', async () => {
    expect((await readJobFile('/tmp/rk3326-flash-nope-xyz/job.json', 'linux')).ok).toBe(false)
  })
})

describe('a file that is not a job cannot be sealed by hand', () => {
  it('a hand-made file without a valid digest is refused', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rk3326-flash-hand-'))
    const path = join(dir, JOB_FILE)
    await writeFile(path, JSON.stringify({ version: 1 }))
    expect((await readJobFile(path, 'linux')).ok).toBe(false)
    await rm(dir, { recursive: true, force: true })
  })
})

describe('the Windows size comes from the same place everywhere', () => {
  it('drives.ts and the clear script both read Get-Disk.Size, not the rounded Win32_DiskDrive value', () => {
    const drivesSource = readFileSync(join(process.cwd(), 'src/core/drives.ts'), 'utf8')
    expect(drivesSource).toContain('Get-Disk')
    expect(drivesSource).not.toContain('Win32_DiskDrive')
    const script = clearDiskScript(2, 32_000_000_000)
    expect(script).toContain('Get-Disk -Number 2')
    expect(script).toContain('$d.Size')
    expect(script).not.toContain('Win32_DiskDrive')
  })
})

describe('folders are compared by their real paths (links, short names, letter case)', () => {
  it.skipIf(IS_WIN)('an image in a folder that does not exist yet, reached through a link into the card, is image-on-card (skipped on Windows: links need a privilege)', async () => {
    const mount = join(WORK, 'card-mount')
    await mkdir(mount, { recursive: true })
    const link = join(WORK, 'to-card')
    await symlink(mount, link)
    const d = card({ id: HOST_CARD, partitions: [part({ mountPath: mount })] })
    const img = { ...IMAGE, path: join(link, 'not-made-yet', 'a.img') }
    const r = await resolveForCheck([d], img, { platform: HOST, minCardBytes: MIN, protectedPaths: PROTECTED })
    expect(checkFlash(targetOf(d), r.drives, r.image, null, r.options)).toEqual({ ok: false, reason: 'image-on-card' })
  })

  it.skipIf(!(IS_WIN || HOST === 'darwin'))('an image whose letters differ in case from the card folder is image-on-card (checked on Windows and macOS)', async () => {
    const mount = join(WORK, 'Card-Case')
    await mkdir(mount, { recursive: true })
    const d = card({ id: HOST_CARD, partitions: [part({ mountPath: mount })] })
    const img = { ...IMAGE, path: join(mount.toUpperCase(), 'new', 'a.img') }
    const r = await resolveForCheck([d], img, { platform: HOST, minCardBytes: MIN, protectedPaths: PROTECTED })
    expect(checkFlash(targetOf(d), r.drives, r.image, null, r.options)).toEqual({ ok: false, reason: 'image-on-card' })
  })

  it('a folder on the computer that is not on a card is allowed after resolving', async () => {
    const mount = join(WORK, 'card-mount-2')
    await mkdir(mount, { recursive: true })
    const d = card({ id: HOST_CARD, partitions: [part({ mountPath: mount })] })
    const img = { ...IMAGE, path: join(WORK, 'elsewhere', 'a.img') }
    const r = await resolveForCheck([d], img, { platform: HOST, minCardBytes: MIN, protectedPaths: PROTECTED })
    expect(checkFlash(targetOf(d), r.drives, r.image, null, r.options)).toEqual({ ok: true })
  })
})
