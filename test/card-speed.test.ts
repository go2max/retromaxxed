import { randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  MB,
  checkCard,
  findLeftovers,
  fileStore,
  isOnThisComputer,
  makeNames,
  nodeSpeedFiles,
  parsePending,
  planTestSize,
  previewTokens,
  removeLeftover,
  runSpeedCheck,
  type PendingRun,
  type PendingStore,
  type SpeedFiles,
  type SpeedNames,
  type SpeedOutcome,
  type SpeedReader,
  type SpeedWriter
} from '../src/core/card-speed'
import type { Drive } from '../src/core/types'

// ---- A fake card: an in-memory file system with faults the tests can switch on ----

const MOUNT = join('/', 'media', 'user', 'EASYROMS')

function fail(code: string): Error {
  return Object.assign(new Error(code), { code })
}

class FakeCard implements SpeedFiles {
  readonly canSkipCache: boolean
  files = new Map<string, Buffer>()
  dirs = new Set<string>()
  links = new Set<string>()
  free: number
  mountPresent = true
  writableFlag = true
  /** Reads flip one byte at this absolute position, when set. */
  corruptAt: number | null = null
  /** Writes from this call on fail with `failCode`. */
  failWritesFrom: number | null = null
  failCode = 'EIO'
  /** Removing these exact paths fails. */
  failRemove = new Set<string>()
  writeCalls = 0
  private used = 0

  constructor(options: { free: number; canSkipCache?: boolean }) {
    this.free = options.free
    this.canSkipCache = options.canSkipCache ?? true
    this.dirs.add(MOUNT)
  }

  snapshot(): string {
    const parts = [...this.dirs].sort().map((d) => `dir ${d}`)
    for (const [path, data] of [...this.files].sort(([a], [b]) => (a < b ? -1 : 1))) {
      parts.push(`file ${path} ${data.toString('hex')}`)
    }
    for (const link of [...this.links].sort()) parts.push(`link ${link}`)
    return parts.join('\n')
  }

  private checkPresent(): void {
    if (!this.mountPresent) throw fail('ENODEV')
  }

  async freeBytes(): Promise<number> {
    this.checkPresent()
    return this.free - this.used
  }
  async writable(): Promise<boolean> {
    return this.mountPresent && this.writableFlag
  }
  async mounted(): Promise<boolean> {
    return this.mountPresent
  }
  async makeFolder(path: string): Promise<void> {
    this.checkPresent()
    if (!this.writableFlag) throw fail('EROFS')
    if (this.dirs.has(path) || this.files.has(path) || this.links.has(path)) throw fail('EEXIST')
    this.dirs.add(path)
  }
  async create(path: string): Promise<SpeedWriter> {
    this.checkPresent()
    if (!this.writableFlag) throw fail('EROFS')
    if (!this.dirs.has(dirname(path))) throw fail('ENOENT')
    if (this.files.has(path) || this.links.has(path) || this.dirs.has(path)) throw fail('EEXIST')
    const chunks: Buffer[] = []
    this.files.set(path, Buffer.alloc(0))
    return {
      write: async (data) => {
        this.checkPresent()
        this.writeCalls += 1
        if (this.failWritesFrom !== null && this.writeCalls >= this.failWritesFrom) throw fail(this.failCode)
        if (this.used + data.length > this.free) throw fail('ENOSPC')
        this.used += data.length
        chunks.push(Buffer.from(data))
        this.files.set(path, Buffer.concat(chunks))
      },
      datasync: async () => {
        this.checkPresent()
      },
      close: async () => undefined
    }
  }
  async openRead(path: string): Promise<{ reader: SpeedReader; mode: 'direct' | 'cached' }> {
    this.checkPresent()
    const data = this.files.get(path)
    if (!data) throw fail('ENOENT')
    const reader: SpeedReader = {
      size: async () => data.length,
      read: async (position, length) => {
        this.checkPresent()
        const copy = Buffer.from(data.subarray(position, position + length))
        if (this.corruptAt !== null && this.corruptAt >= position && this.corruptAt < position + length) {
          copy[this.corruptAt - position] = (copy[this.corruptAt - position] ?? 0) ^ 0xff
        }
        return copy
      },
      close: async () => undefined
    }
    return { reader, mode: this.canSkipCache ? 'direct' : 'cached' }
  }
  async describe(path: string): Promise<{ kind: 'file' | 'folder' | 'link' | 'other'; size: number } | null> {
    this.checkPresent()
    if (this.links.has(path)) return { kind: 'link', size: 0 }
    if (this.dirs.has(path)) return { kind: 'folder', size: 0 }
    const data = this.files.get(path)
    return data ? { kind: 'file', size: data.length } : null
  }
  async list(folder: string): Promise<string[]> {
    const names: string[] = []
    for (const path of [...this.files.keys(), ...this.dirs, ...this.links]) {
      if (dirname(path) === folder) names.push(path.slice(folder.length + 1))
    }
    return names
  }
  async remove(path: string): Promise<void> {
    this.checkPresent()
    if (this.failRemove.has(path)) throw fail('EIO')
    if (this.links.has(path)) {
      this.links.delete(path)
      return
    }
    const data = this.files.get(path)
    if (!data) throw fail('ENOENT')
    this.files.delete(path)
    this.used -= data.length
  }
  async removeFolder(path: string): Promise<void> {
    this.checkPresent()
    if ([...this.files.keys(), ...this.links].some((p) => dirname(p) === path)) throw fail('ENOTEMPTY')
    this.dirs.delete(path)
  }
}

class MemoryStore implements PendingStore {
  runs: PendingRun[] = []
  async load(): Promise<PendingRun[]> {
    return this.runs.map((r) => ({ ...r, names: [...r.names] }))
  }
  async save(runs: PendingRun[]): Promise<void> {
    this.runs = runs
  }
}

/** A clock that moves one millisecond per call, so the test never depends on the real speed of anything. */
function fakeClock(): () => number {
  let t = 0
  return () => (t += 1)
}

const FIXED_NAMES: SpeedNames = makeNames(() => Buffer.from('abcd'))
const BYTES = 4 * MB

function run(
  card: FakeCard,
  options: { store?: PendingStore; signal?: AbortSignal; progress?: (d: number, t: number) => void; bytes?: number } = {}
): Promise<SpeedOutcome> {
  return runSpeedCheck({
    mount: MOUNT,
    bytes: options.bytes ?? BYTES,
    files: card,
    store: options.store ?? new MemoryStore(),
    signal: options.signal ?? new AbortController().signal,
    progress: options.progress ?? (() => undefined),
    now: fakeClock(),
    names: FIXED_NAMES
  })
}

/** A card with someone's own files on it. They must come back identical. */
function cardWithOwnFiles(card: FakeCard): void {
  const consoles = join(MOUNT, 'nes')
  card.dirs.add(consoles)
  card.files.set(join(consoles, 'Game.nes'), randomBytes(3000))
  card.files.set(join(consoles, 'gamelist.xml'), Buffer.from('<gameList/>'))
  card.files.set(join(MOUNT, 'readme.txt'), Buffer.from('keep me'))
}

const DRIVE: Drive = {
  id: '/dev/sdb',
  name: 'SD Card Reader',
  size: 32_000_000_000,
  bus: 'usb',
  removable: true,
  system: false,
  partitions: [{ label: 'EASYROMS', filesystem: 'vfat', size: 31_000_000_000, mountPath: MOUNT }]
}

// ---- Sizes, names and places ----

describe('planTestSize', () => {
  it('uses 256 MB when the card has room', () => {
    expect(planTestSize(1024 * MB)).toEqual({ ok: true, bytes: 256 * MB })
  })

  it('uses less on a fuller card and always keeps 64 MB free', () => {
    expect(planTestSize(300 * MB)).toEqual({ ok: true, bytes: 236 * MB })
    expect(planTestSize(96 * MB)).toEqual({ ok: true, bytes: 32 * MB })
  })

  it('refuses below 32 MB of test space', () => {
    const plan = planTestSize(95 * MB)
    expect(plan.ok).toBe(false)
    if (!plan.ok) expect(plan.reason).toContain('64 MB')
    expect(planTestSize(0).ok).toBe(false)
  })
})

describe('makeNames', () => {
  it('makes unique, FAT-safe names that only this tool would use', () => {
    const names = makeNames()
    expect(names.folder).toMatch(/^rk3326-studio-speed-[0-9a-f]{8}$/)
    expect(names.large).toMatch(/^rk3326-studio-speed-[0-9a-f]{8}-large\.tmp$/)
    expect(names.small).toHaveLength(100)
    expect(new Set(names.small).size).toBe(100)
    for (const name of [names.large, ...names.small]) expect(name).toMatch(/^[A-Za-z0-9._-]+$/)
  })
})

describe('isOnThisComputer', () => {
  it('is true for a folder on this computer, or the folder itself', () => {
    const home = join('/', 'home', 'user')
    expect(isOnThisComputer(home, [home])).toBe(true)
    expect(isOnThisComputer(join(home, 'card'), [home])).toBe(true)
  })

  it('is false for a card mounted elsewhere, or a name that only looks similar', () => {
    const home = join('/', 'home', 'user')
    expect(isOnThisComputer(MOUNT, [home])).toBe(false)
    expect(isOnThisComputer(join('/', 'home', 'userx'), [home])).toBe(false)
  })
})

// ---- Refusals: nothing is written ----

describe('checkCard refusals', () => {
  const computer = [join('/', 'home', 'user')]

  it('accepts a removable card with its games part open', async () => {
    const card = new FakeCard({ free: 1024 * MB })
    expect(await checkCard({ drive: DRIVE, computerFolders: computer, files: card })).toEqual({ ok: true, mount: MOUNT })
  })

  it('accepts a brand-new card that has no games partition yet, and uses its biggest open partition', async () => {
    const card = new FakeCard({ free: 1024 * MB })
    const blank: Drive = {
      ...DRIVE,
      partitions: [
        { label: null, filesystem: 'FAT32', size: 100, mountPath: join('/', 'media', 'small') },
        { label: null, filesystem: 'exFAT', size: 64_000_000_000, mountPath: MOUNT }
      ]
    }
    expect(await checkCard({ drive: blank, computerFolders: computer, files: card })).toEqual({ ok: true, mount: MOUNT })
  })

  it('refuses a drive that fails checkDrive, the sample card, and a card with no open games part', async () => {
    const card = new FakeCard({ free: 1024 * MB })
    const before = card.snapshot()
    const cases: Drive[] = [
      { ...DRIVE, system: true },
      { ...DRIVE, removable: null },
      { ...DRIVE, id: 'sample' },
      { ...DRIVE, partitions: [{ label: 'EASYROMS', filesystem: 'vfat', size: 1, mountPath: null }] }
    ]
    for (const drive of cases) {
      const result = await checkCard({ drive, computerFolders: computer, files: card })
      expect(result.ok).toBe(false)
    }
    expect(card.snapshot()).toBe(before)
  })

  it('refuses a folder on this computer and a read-only card', async () => {
    const card = new FakeCard({ free: 1024 * MB })
    const onComputer = { ...DRIVE, partitions: [{ label: 'EASYROMS', filesystem: 'ext4', size: 1, mountPath: join(computer[0]!, 'card') }] }
    const onComputerResult = await checkCard({ drive: onComputer, computerFolders: computer, files: card })
    expect(onComputerResult.ok).toBe(false)

    card.writableFlag = false
    const locked = await checkCard({ drive: DRIVE, computerFolders: computer, files: card })
    expect(locked.ok).toBe(false)
    if (!locked.ok) expect(locked.reason).toContain('read-only')
  })
})

// ---- The run ----

describe('runSpeedCheck', () => {
  it('shows write and read speeds, removes its files, and leaves the card’s own files identical', async () => {
    const card = new FakeCard({ free: 1024 * MB })
    cardWithOwnFiles(card)
    const before = card.snapshot()
    const store = new MemoryStore()
    const progress: number[] = []
    const outcome = await run(card, { store, progress: (done, total) => progress.push(total) })

    expect(outcome.status).toBe('done')
    if (outcome.status !== 'done') return
    expect(outcome.writeMBps).toBeGreaterThan(0)
    expect(outcome.readMBps).toBeGreaterThan(0)
    expect(outcome.readMode).toBe('direct')
    expect(outcome.small).toMatchObject({ files: 100, deleted: 100 })
    expect(outcome.leftover).toEqual([])
    expect(progress.every((total) => total === 2 * BYTES)).toBe(true)
    expect(card.snapshot()).toBe(before)
    expect(store.runs).toEqual([])
  })

  it('does not report a read speed on a computer that cannot skip its cache, and still compares every byte', async () => {
    const card = new FakeCard({ free: 1024 * MB, canSkipCache: false })
    const outcome = await run(card)
    expect(outcome.status).toBe('done')
    if (outcome.status === 'done') {
      expect(outcome.readMBps).toBeNull()
      expect(outcome.readMode).toBe('cached')
    }
  })

  it('can be cancelled, and still removes its files', async () => {
    const card = new FakeCard({ free: 1024 * MB })
    cardWithOwnFiles(card)
    const before = card.snapshot()
    const controller = new AbortController()
    const store = new MemoryStore()
    const outcome = await run(card, {
      store,
      signal: controller.signal,
      progress: (done) => {
        if (done >= 2 * MB) controller.abort()
      }
    })
    expect(outcome).toMatchObject({ status: 'stopped', reason: 'cancelled', leftover: [] })
    expect(card.snapshot()).toBe(before)
    expect(store.runs).toEqual([])
  })

  it('reports data that reads back differently as a failure, with no speed', async () => {
    const card = new FakeCard({ free: 1024 * MB })
    cardWithOwnFiles(card)
    const before = card.snapshot()
    card.corruptAt = 2 * MB + 5
    const outcome = await run(card)
    expect(outcome).toMatchObject({ status: 'mismatch', reason: 'data', firstBadAt: 2 * MB, badChunks: 1, chunks: 4 })
    expect(outcome).not.toHaveProperty('writeMBps')
    expect(outcome).not.toHaveProperty('readMBps')
    card.corruptAt = null
    expect(card.snapshot()).toBe(before)
  })

  it('gives a clear result when the card fills up, and leaves it unchanged', async () => {
    const card = new FakeCard({ free: 1024 * MB })
    cardWithOwnFiles(card)
    const before = card.snapshot()
    card.failWritesFrom = 3
    card.failCode = 'ENOSPC'
    const outcome = await run(card)
    expect(outcome).toMatchObject({ status: 'stopped', reason: 'full', phase: 'write', leftover: [] })
    expect(card.snapshot()).toBe(before)
  })

  it('gives a clear result for a read-only card, without creating anything', async () => {
    const card = new FakeCard({ free: 1024 * MB })
    cardWithOwnFiles(card)
    const before = card.snapshot()
    card.writableFlag = false
    const store = new MemoryStore()
    const outcome = await run(card, { store })
    expect(outcome).toMatchObject({ status: 'stopped', reason: 'read-only', phase: 'setup', leftover: [] })
    expect(card.snapshot()).toBe(before)
    expect(store.runs).toEqual([])
  })

  it('gives an error, not a result, when the card is removed mid-test, and keeps the names for later removal', async () => {
    const card = new FakeCard({ free: 1024 * MB })
    cardWithOwnFiles(card)
    const before = card.snapshot()
    const store = new MemoryStore()
    const progress = (done: number) => {
      if (done >= MB) card.mountPresent = false
    }
    const outcome = await run(card, { store, progress })
    expect(outcome).toMatchObject({ status: 'stopped', reason: 'card-gone' })
    expect(outcome).not.toHaveProperty('writeMBps')
    expect(outcome.leftover).toEqual([FIXED_NAMES.large])
    expect(store.runs).toHaveLength(1)

    // The card goes back in. The saved names find the leftover, and removing them leaves the card as it was.
    card.mountPresent = true
    const leftovers = await findLeftovers(await store.load(), MOUNT, card)
    expect(leftovers.map((r) => r.id)).toEqual([FIXED_NAMES.folder])
    const removed = await removeLeftover(leftovers[0]!, MOUNT, card)
    expect(removed).toEqual({ removed: 1, kept: [], complete: true })
    expect(card.snapshot()).toBe(before)
  })

  it('names any small file it could not remove, and keeps it on the list', async () => {
    const card = new FakeCard({ free: 1024 * MB })
    const stuck = join(MOUNT, FIXED_NAMES.folder, FIXED_NAMES.small[7]!)
    card.failRemove.add(stuck)
    const store = new MemoryStore()
    const outcome = await run(card, { store })
    expect(outcome.status).toBe('done')
    expect(outcome.leftover).toEqual([FIXED_NAMES.small[7]])
    expect(store.runs).toHaveLength(1)
  })

  it('only removes the exact saved names, never a link or a folder with a saved name', async () => {
    const card = new FakeCard({ free: 1024 * MB })
    const folder = join(MOUNT, FIXED_NAMES.folder)
    card.dirs.add(folder)
    card.files.set(join(folder, FIXED_NAMES.large), Buffer.from('ours'))
    card.links.add(join(folder, FIXED_NAMES.small[0]!))
    card.files.set(join(folder, 'someone-else.txt'), Buffer.from('not ours'))
    const runRecord: PendingRun = {
      id: FIXED_NAMES.folder,
      folder: FIXED_NAMES.folder,
      names: [FIXED_NAMES.large, FIXED_NAMES.small[0]!],
      bytes: BYTES,
      startedAt: new Date().toISOString()
    }
    const result = await removeLeftover(runRecord, MOUNT, card)
    expect(result).toEqual({ removed: 1, kept: [FIXED_NAMES.small[0]], complete: false })
    expect(card.files.has(join(folder, 'someone-else.txt'))).toBe(true)
    expect(card.dirs.has(folder)).toBe(true)
  })

  it('refuses a saved list that names anything that is not one of this tool’s names', () => {
    const good = { id: FIXED_NAMES.folder, folder: FIXED_NAMES.folder, names: [FIXED_NAMES.large], bytes: BYTES, startedAt: 'x' }
    const bad = [
      { ...good, id: '../../etc', folder: '../../etc' },
      { ...good, names: ['..\\..\\Documents\\notes.txt'] },
      { ...good, folder: 'other' }
    ]
    const parsed = parsePending(JSON.stringify({ version: 1, runs: [good, ...bad] }))
    expect(parsed).toHaveLength(1)
    expect(parsed[0]!.id).toBe(FIXED_NAMES.folder)
    expect(parsePending('not json')).toEqual([])
  })
})

describe('preview tokens', () => {
  it('gives back the size once, only for a token it issued, and only for a short time', () => {
    let now = 0
    const tokens = previewTokens(() => now, 1000)
    const token = tokens.issue(256 * MB)
    expect(tokens.take('made up')).toBeNull()
    expect(tokens.take(token)).toBe(256 * MB)
    expect(tokens.take(token)).toBeNull()
    const late = tokens.issue(MB)
    now = 5000
    expect(tokens.take(late)).toBeNull()
  })
})

// ---- One round trip on a real folder in a temporary place ----

describe('round trip on a real folder', () => {
  it('writes, reads back, and removes everything it made', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rk3326-speed-test-'))
    try {
      const mount = join(dir, 'card')
      await mkdir(mount)
      const storeDir = join(dir, 'vault')
      const store = fileStore(storeDir)
      const outcome = await runSpeedCheck({
        mount,
        bytes: 2 * MB,
        files: nodeSpeedFiles(),
        store,
        signal: new AbortController().signal,
        progress: () => undefined
      })
      expect(outcome.status).toBe('done')
      if (outcome.status === 'done') {
        expect(outcome.leftover).toEqual([])
        expect(outcome.readMBps === null || outcome.readMBps > 0).toBe(true)
        expect(['direct', 'cached']).toContain(outcome.readMode)
      }
      expect(await readdir(mount)).toEqual([])
      expect(await store.load()).toEqual([])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }, 60_000)
})
