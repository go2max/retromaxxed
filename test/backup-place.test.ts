import { createHash } from 'node:crypto'
import { createReadStream as realCreateReadStream, createWriteStream as realCreateWriteStream, existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, sep } from 'node:path'
import { Readable, Writable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Drive } from '../src/core/types'
import {
  CARD_ROOTS,
  checkPlace,
  copyVerified,
  forbiddenMounts,
  listCopyFiles,
  readyVault,
  type PlaceState,
  onDisk,
  parseMounts,
  PLACE_MARK_FILE,
  removeCopied,
  within,
  writePlaceMark,
  type CopyEntry
} from '../src/core/backup-place'
import { TEMP_SUFFIX } from '../src/core/backup'

/**
 * Failure hooks. Running as root or on Windows makes chmod useless, so a denied write and an unreadable file
 * are simulated here instead. Everything else uses real folders.
 */
const hooks = vi.hoisted(() => ({
  /** Writes (the write probe) into a folder that starts with this text fail with EACCES. */
  denyWriteIn: null as string | null,
  /** Reads of these exact paths fail with EIO straight away, like a file a sync app keeps online only. */
  failRead: new Set<string>()
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...real,
    open: (path: unknown, flags?: unknown, ...rest: unknown[]) => {
      const p = String(path)
      if (hooks.denyWriteIn && p.startsWith(hooks.denyWriteIn) && p.includes('.rk3326-write-')) {
        return Promise.reject(Object.assign(new Error('permission denied'), { code: 'EACCES' }))
      }
      return (real.open as (...a: unknown[]) => Promise<unknown>)(path, flags, ...rest)
    }
  }
})

vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs')>()
  return {
    ...real,
    createReadStream: (path: unknown, options?: unknown) => {
      if (hooks.failRead.has(String(path))) {
        return Readable.from(
          (async function* () {
            throw Object.assign(new Error('input/output error'), { code: 'EIO' })
          })()
        ) as unknown as ReturnType<typeof realCreateReadStream>
      }
      return (real.createReadStream as (p: unknown, o?: unknown) => ReturnType<typeof realCreateReadStream>)(path, options)
    }
  }
})

let root: string
let oldFolder: string
let newFolder: string

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'rk3326-place-test-')))
  oldFolder = join(root, 'old place')
  newFolder = join(root, 'new place')
  await mkdir(oldFolder, { recursive: true })
  await mkdir(newFolder, { recursive: true })
})

afterEach(async () => {
  hooks.denyWriteIn = null
  hooks.failRead.clear()
  await rm(root, { recursive: true, force: true })
})

const COMPUTER = 'computer-under-test'
const rules = (over: Partial<Parameters<typeof checkPlace>[1]> = {}) => ({ forbidden: [], appFolders: [], computer: COMPUTER, ...over })

function sha(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/** Writes a file under a folder with "/" record names, making folders as needed. */
async function put(folder: string, rel: string, bytes: Buffer | string): Promise<void> {
  const abs = onDisk(folder, rel)
  await mkdir(dirname(abs), { recursive: true })
  await writeFile(abs, bytes)
}

/** Every regular file under a folder as "rel -> sha256", so two folders can be compared exactly. */
async function digest(folder: string): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  const listed = await listCopyFiles(folder)
  expect(listed.problems).toEqual([])
  for (const f of listed.files) out.set(f.rel, sha(await readFile(onDisk(folder, f.rel))))
  return out
}

describe('checkPlace: refusals', () => {
  it('says a missing folder is missing and does not create it', async () => {
    const gone = join(root, 'not here')
    expect(await checkPlace(gone, rules())).toEqual({ ok: false, reason: 'missing' })
    expect(existsSync(gone)).toBe(false)
  })

  it('refuses a file where a folder was expected', async () => {
    const file = join(root, 'a file.txt')
    await writeFile(file, 'x')
    expect(await checkPlace(file, rules())).toEqual({ ok: false, reason: 'not-folder' })
  })

  it('follows a link to the real folder, runs every check on it, and reports it as a link', async () => {
    const link = join(root, 'Dropbox')
    await symlink(newFolder, link, process.platform === 'win32' ? 'junction' : 'dir')
    const check = await checkPlace(link, rules())
    expect(check).toMatchObject({ ok: true, folder: newFolder, viaLink: true })
    // The real folder's own checks still apply: a link into the app is refused.
    const app = join(root, 'app');
    await mkdir(app)
    const inApp = join(app, 'into-app')
    await symlink(inApp, join(root, 'link to app'), process.platform === 'win32' ? 'junction' : 'dir').catch(() => {})
    await mkdir(inApp)
    expect(await checkPlace(join(root, 'link to app'), rules({ appFolders: [app] }))).toEqual({ ok: false, reason: 'inside-app' })
  })

  it('a link that points to nothing says the folder is missing', async () => {
    const dangling = join(root, 'dangling')
    await symlink(join(root, 'nowhere'), dangling, process.platform === 'win32' ? 'junction' : 'dir').catch(() => {})
    expect(await checkPlace(dangling, rules())).toEqual({ ok: false, reason: 'missing' })
  })

  it('refuses a new folder inside the current one, and the current one inside the new one, but not the same folder', async () => {
    const inside = join(newFolder, 'deeper')
    await mkdir(inside)
    expect(await checkPlace(inside, rules({ current: newFolder }))).toEqual({ ok: false, reason: 'overlap' })
    expect(await checkPlace(newFolder, rules({ current: inside }))).toEqual({ ok: false, reason: 'overlap' })
    expect((await checkPlace(newFolder, rules({ current: newFolder }))).ok).toBe(true)
    const sibling = join(root, 'sibling')
    await mkdir(sibling)
    expect((await checkPlace(sibling, rules({ current: newFolder }))).ok).toBe(true)
  })

  it('refuses folders under the usual card and drive roots even when the drive list says nothing', () => {
    for (const path of ['/media/user/SD', '/run/media/user/SD', '/mnt/usb', '/Volumes/Card']) {
      expect(CARD_ROOTS.some((root) => within(path, root))).toBe(true)
    }
    expect(CARD_ROOTS.some((root) => within('/home/user/Backups', root))).toBe(false)
  })

  it('forbids only removable drives and drives whose removable flag is unknown, never the system drive', () => {
    const drive = (mounts: string[], extra: Record<string, unknown>) =>
      ({ id: 'x', name: 'x', size: 1, bus: 'x', removable: null, system: false, partitions: mounts.map((m) => ({ label: null, filesystem: null, size: 1, mountPath: m })), ...extra }) as unknown as Drive
    const drives = [
      drive(['/'], { system: true, removable: false }),
      drive(['/home'], { removable: false }),
      drive(['/media/user/SD'], { removable: true }),
      drive(['/mnt/unknown'], { removable: null })
    ]
    expect(forbiddenMounts(drives)).toEqual(['/media/user/SD', '/mnt/unknown'])
  })

  it('a home folder on an internal partition is allowed while the card next to it is refused', async () => {
    const internalHome = join(root, 'home partition')
    const card = join(root, 'card')
    await mkdir(join(internalHome, 'Backups'), { recursive: true })
    await mkdir(card)
    const drives = [
      { id: 'a', name: 'a', size: 1, bus: 'x', removable: false, system: false, partitions: [{ label: null, filesystem: null, size: 1, mountPath: internalHome }] },
      { id: 'b', name: 'b', size: 1, bus: 'x', removable: true, system: false, partitions: [{ label: null, filesystem: null, size: 1, mountPath: card }] }
    ] as unknown as Drive[]
    const forbidden = forbiddenMounts(drives)
    expect((await checkPlace(join(internalHome, 'Backups'), rules({ forbidden }))).ok).toBe(true)
    expect(await checkPlace(card, rules({ forbidden }))).toEqual({ ok: false, reason: 'on-card' })
  })

  it('a folder removed after a good look is not created again, and the vault is closed', async () => {
    const synced = join(root, 'synced')
    await mkdir(synced)
    const good = await checkPlace(synced, rules())
    expect(good.ok).toBe(true)
    await rm(synced, { recursive: true })
    const state: PlaceState = { kind: 'ok', folder: synced, freeBytes: null }
    const after = readyVault(state)
    expect(after.vault).toBeNull()
    expect(after.state).toEqual({ kind: 'missing', folder: synced })
    expect(existsSync(synced)).toBe(false)
    expect(await checkPlace(synced, rules())).toEqual({ ok: false, reason: 'missing' })
    expect(existsSync(synced)).toBe(false)
  })

  it('a folder that is still there is used as it is', () => {
    expect(readyVault({ kind: 'ok', folder: newFolder, freeBytes: 1 }).vault).toBe(newFolder)
    expect(readyVault({ kind: 'missing', folder: newFolder }).vault).toBeNull()
  })

  it('refuses a folder on a card or removable drive the app lists, and anything inside it', async () => {
    const card = join(root, 'card mount')
    await mkdir(join(card, 'backups'), { recursive: true })
    expect(await checkPlace(card, rules({ forbidden: [card] }))).toEqual({ ok: false, reason: 'on-card' })
    expect(await checkPlace(join(card, 'backups'), rules({ forbidden: [card] }))).toEqual({ ok: false, reason: 'on-card' })
    // A folder beside the card is not the card: the name only starts the same.
    const sibling = join(root, 'card mount two')
    await mkdir(sibling)
    expect((await checkPlace(sibling, rules({ forbidden: [card] }))).ok).toBe(true)
  })

  it('refuses a folder inside the app itself', async () => {
    const app = join(root, 'Apps', 'RK3326 Studio')
    await mkdir(join(app, 'inside'), { recursive: true })
    expect(await checkPlace(join(app, 'inside'), rules({ appFolders: [app] }))).toEqual({ ok: false, reason: 'inside-app' })
  })

  it('does not treat an app folder that holds the home folder as the app', async () => {
    const home = join(root, 'home user')
    await mkdir(home)
    // The app folder holds the home folder, so it is not read as "the app": folders in home are allowed.
    expect((await checkPlace(home, rules({ appFolders: [root], home }))).ok).toBe(true)
    expect((await checkPlace(newFolder, rules({ appFolders: [root], home }))).ok).toBe(true)
  })

  // The list of mounts is Linux's own (/proc/mounts), with Linux paths. Windows shares have their own test.
  it.skipIf(process.platform === 'win32')('refuses a Linux network share that is mounted', async () => {
    const share = join(root, 'share')
    await mkdir(join(share, 'sub'), { recursive: true })
    const mounts = parseMounts(`//nas/backups ${share} cifs rw 0 0\n/dev/sda1 / ext4 rw 0 0`)
    expect(await checkPlace(join(share, 'sub'), rules({ mounts }))).toEqual({ ok: false, reason: 'network' })
    expect((await checkPlace(newFolder, rules({ mounts }))).ok).toBe(true)
  })

  it('says "not writable" when the write probe fails, and does not claim the folder', async () => {
    hooks.denyWriteIn = newFolder + sep
    expect(await checkPlace(newFolder, rules())).toEqual({ ok: false, reason: 'not-writable' })
  })

  it('refuses a folder another computer has marked, and says the marker could not be read when it is damaged', async () => {
    await writePlaceMark(newFolder, 'someone-else')
    expect(await checkPlace(newFolder, rules())).toEqual({ ok: false, reason: 'other-computer' })

    const damaged = join(root, 'damaged mark')
    await mkdir(damaged)
    await writeFile(join(damaged, PLACE_MARK_FILE), '{not json')
    expect(await checkPlace(damaged, rules())).toEqual({ ok: false, reason: 'mark-unreadable' })
  })

  it('accepts its own mark, an unmarked folder, and reports free space', async () => {
    await writePlaceMark(newFolder, COMPUTER)
    const mine = await checkPlace(newFolder, rules())
    expect(mine).toMatchObject({ ok: true, marked: true })
    expect(await checkPlace(join(root, 'fresh'), rules())).toEqual({ ok: false, reason: 'missing' })
    await mkdir(join(root, 'fresh'))
    expect(await checkPlace(join(root, 'fresh'), rules())).toMatchObject({ ok: true, marked: false })
  })

  it('reads escaped spaces in mount lines', () => {
    expect(parseMounts('a\\040b /mnt/a\\040b cifs rw 0 0')).toEqual([{ mount: '/mnt/a b', type: 'cifs' }])
  })
})

describe('within', () => {
  it('matches a folder and what is inside it, not names that only start the same', () => {
    expect(within(join(root, 'a'), join(root, 'a'))).toBe(true)
    expect(within(join(root, 'a', 'b'), join(root, 'a'))).toBe(true)
    expect(within(join(root, 'ab'), join(root, 'a'))).toBe(false)
  })

  it('does not let a file-system root match everything', () => {
    expect(within(join(root, 'x'), sep)).toBe(false)
    expect(within(sep, sep)).toBe(true)
  })
})

describe('copyVerified: 3,000 files, odd names', () => {
  const ODD = [
    'plain.zip',
    'with space.zip',
    'accent é ü.zip',
    '# hash & [brackets] (paren).zip',
    '.hidden-looking.zip',
    'emoji 🎮 name.zip',
    'x'.repeat(120) + '.zip',
    'semi;colon, comma.zip'
  ]

  async function fill(count: number): Promise<CopyEntry[]> {
    const entries: CopyEntry[] = []
    for (let i = 0; i < count; i += 1) {
      const name = (ODD[i % ODD.length] ?? 'x.zip').replace(/\.zip$/, `-${i}.zip`)
      const folder = i % 7 === 0 ? 'saves/card one/objects' : i % 5 === 0 ? 'deep/a/b/c' : ''
      const rel = folder ? `${folder}/${name}` : name
      const bytes = Buffer.from(`file ${i} `.repeat(1 + (i % 40)))
      await put(oldFolder, rel, bytes)
      entries.push({ rel, size: bytes.length })
    }
    return entries
  }

  it('copies every file, checks each one, and the two folders then hold the same bytes', async () => {
    const entries = await fill(3000)
    const report = await copyVerified(oldFolder, newFolder)
    expect(report.stopped).toBeNull()
    expect(report.problems).toEqual([])
    expect(report.copied).toHaveLength(3000)
    expect(report.files).toBe(3000)
    expect(report.bytes).toBe(entries.reduce((n, e) => n + e.size, 0))
    expect(await digest(newFolder)).toEqual(await digest(oldFolder))
    // Nothing is left under a temporary name.
    expect((await listCopyFiles(newFolder)).unfinished).toBe(0)
  })

  it('a second run keeps what is already there and copies nothing again', async () => {
    await fill(40)
    await copyVerified(oldFolder, newFolder)
    const again = await copyVerified(oldFolder, newFolder)
    expect(again.copied).toEqual([])
    expect(again.kept).toHaveLength(40)
    expect(again.problems).toEqual([])
  })

  it('leaves unfinished temporary files out and says how many there were', async () => {
    await put(oldFolder, `finished.zip`, 'done')
    await put(oldFolder, `half.zip${TEMP_SUFFIX}`, 'cut off')
    const report = await copyVerified(oldFolder, newFolder)
    expect(report.unfinished).toBe(1)
    expect(report.copied.map((c) => c.rel)).toEqual(['finished.zip'])
    expect(existsSync(onDisk(newFolder, `half.zip${TEMP_SUFFIX}`))).toBe(false)
  })

  it('never overwrites a different file that is already in the new place', async () => {
    await put(oldFolder, 'save.zip', 'old bytes')
    await put(newFolder, 'save.zip', 'a different file')
    const report = await copyVerified(oldFolder, newFolder)
    expect(report.problems).toEqual([{ rel: 'save.zip', why: 'a different file is already in the new place; not overwritten' }])
    expect(await readFile(onDisk(newFolder, 'save.zip'), 'utf8')).toBe('a different file')
  })

  it('reports a file that cannot be read (a sync app keeping it online only), and does not call it empty', async () => {
    await put(oldFolder, 'ok.zip', 'fine')
    await put(oldFolder, 'online-only.zip', 'in the cloud')
    hooks.failRead.add(onDisk(oldFolder, 'online-only.zip'))
    const report = await copyVerified(oldFolder, newFolder)
    expect(report.copied.map((c) => c.rel)).toEqual(['ok.zip'])
    expect(report.problems).toHaveLength(1)
    expect(report.problems[0]?.rel).toBe('online-only.zip')
    expect(report.problems[0]?.why).toContain("couldn't be read")
    expect(existsSync(onDisk(newFolder, 'online-only.zip'))).toBe(false)
    expect(existsSync(onDisk(newFolder, `online-only.zip${TEMP_SUFFIX}`))).toBe(false)
  })

  it('does not follow a link in the old place; it is reported and left alone', async () => {
    await put(oldFolder, 'real.zip', 'real')
    await symlink(onDisk(oldFolder, 'real.zip'), onDisk(oldFolder, 'linked.zip'), 'file').catch(() => {
      throw new Error('could not make the link for this test')
    })
    const report = await copyVerified(oldFolder, newFolder)
    expect(report.copied.map((c) => c.rel)).toEqual(['real.zip'])
    expect(report.problems).toEqual([{ rel: 'linked.zip', why: 'a link, not copied' }])
    expect(existsSync(onDisk(newFolder, 'linked.zip'))).toBe(false)
  })

  it('refuses to start when the new place has less free space than the copies need, and copies nothing', async () => {
    await fill(30)
    const report = await copyVerified(oldFolder, newFolder, { freeBytes: 10 })
    expect(report.stopped).toBe('disk-full')
    expect(report.copied).toEqual([])
    expect((await listCopyFiles(newFolder)).files).toEqual([])
  })

  it('a full disk half-way leaves no partial file, keeps the old copies, and a later run finishes the job', async () => {
    const entries = await fill(200)
    const before = await digest(oldFolder)
    let written = 0
    const fullDisk = (dst: string) => {
      const real = realCreateWriteStream(dst)
      return new Writable({
        write(chunk: Buffer, _enc, done) {
          written += chunk.length
          if (written > 12_000) {
            real.destroy()
            done(Object.assign(new Error('no space left on device'), { code: 'ENOSPC' }))
            return
          }
          real.write(chunk, done)
        },
        final(done) {
          real.end(done)
        },
        destroy(error, done) {
          real.destroy()
          done(error)
        }
      })
    }
    const stopped = await copyVerified(oldFolder, newFolder, { openWrite: fullDisk as unknown as typeof realCreateWriteStream })
    expect(stopped.stopped).toBe('disk-full')
    expect(stopped.copied.length).toBeGreaterThan(0)
    expect(stopped.copied.length).toBeLessThan(entries.length)
    // Nothing unfinished is left, and the old place is untouched.
    expect((await listCopyFiles(newFolder)).unfinished).toBe(0)
    expect(await digest(oldFolder)).toEqual(before)

    const finished = await copyVerified(oldFolder, newFolder)
    expect(finished.stopped).toBeNull()
    expect(finished.problems).toEqual([])
    expect(finished.kept.length).toBe(stopped.copied.length)
    expect(await digest(newFolder)).toEqual(before)
  })

  it('catches a copy that does not match its original, removes it, and never renames it into place', async () => {
    await put(oldFolder, 'save.zip', 'the real bytes of the save')
    const flipping = (dst: string) => {
      const real = realCreateWriteStream(dst)
      let first = true
      return new Writable({
        write(chunk: Buffer, _enc, done) {
          const bytes = Buffer.from(chunk)
          if (first && bytes.length > 0) {
            bytes[0] = (bytes[0] ?? 0) ^ 0xff
            first = false
          }
          real.write(bytes, done)
        },
        final(done) {
          real.end(done)
        }
      })
    }
    const report = await copyVerified(oldFolder, newFolder, { openWrite: flipping as unknown as typeof realCreateWriteStream })
    expect(report.copied).toEqual([])
    expect(report.problems).toEqual([{ rel: 'save.zip', why: "the new copy didn't match the original" }])
    expect(existsSync(onDisk(newFolder, 'save.zip'))).toBe(false)
    expect(existsSync(onDisk(newFolder, `save.zip${TEMP_SUFFIX}`))).toBe(false)
  })

  it('a folder that cannot be listed is reported, never shown as empty', async () => {
    const missing = join(root, 'nothing here')
    const listed = await listCopyFiles(missing)
    expect(listed.files).toEqual([])
    expect(listed.problems).toEqual([{ rel: '/', why: "couldn't read this folder" }])
  })
})

describe('removeCopied: only verified old copies go', () => {
  it('removes a copy that is still in the new place with the same size, and nothing else', async () => {
    await put(oldFolder, 'a.zip', 'aaaa')
    await put(oldFolder, 'keep.zip', 'bbbb')
    await copyVerified(oldFolder, newFolder)
    await put(oldFolder, 'extra-after.zip', 'not copied yet')
    const result = await removeCopied(oldFolder, newFolder, [{ rel: 'a.zip', size: 4 }])
    expect(result).toEqual({ removed: 1, failed: [] })
    expect(existsSync(onDisk(oldFolder, 'a.zip'))).toBe(false)
    expect(existsSync(onDisk(oldFolder, 'keep.zip'))).toBe(true)
    expect(existsSync(onDisk(oldFolder, 'extra-after.zip'))).toBe(true)
  })

  it('keeps the old copy when the new one has gone or changed size', async () => {
    await put(oldFolder, 'gone.zip', 'data')
    await put(oldFolder, 'changed.zip', 'data')
    await put(newFolder, 'changed.zip', 'short')
    const result = await removeCopied(oldFolder, newFolder, [
      { rel: 'gone.zip', size: 4 },
      { rel: 'changed.zip', size: 4 }
    ])
    expect(result.removed).toBe(0)
    expect(result.failed.map((f) => f.rel)).toEqual(['gone.zip', 'changed.zip'])
    expect(existsSync(onDisk(oldFolder, 'gone.zip'))).toBe(true)
    expect(existsSync(onDisk(oldFolder, 'changed.zip'))).toBe(true)
  })
})

describe('the mark file', () => {
  it('is written through a temporary name, and the file says which computer wrote it', async () => {
    await writePlaceMark(newFolder, COMPUTER)
    const text = await readFile(join(newFolder, PLACE_MARK_FILE), 'utf8')
    expect(JSON.parse(text).computer).toBe(COMPUTER)
    expect((await stat(join(newFolder, PLACE_MARK_FILE))).isFile()).toBe(true)
    expect(existsSync(join(newFolder, PLACE_MARK_FILE + TEMP_SUFFIX))).toBe(false)
  })
})
