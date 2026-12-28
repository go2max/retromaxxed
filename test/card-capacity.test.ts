import { mkdtemp, rm, writeFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  BLOCK_BYTES,
  cleanupRun,
  describeJudgement,
  describeNotFinished,
  fileRunStore,
  formatDuration,
  isOnThisComputer,
  judge,
  nodeCardFiles,
  patternBytes,
  planRun,
  previewCard,
  verifyRun,
  writeRun,
  type CardEntry,
  type CardFiles,
  type CardReader,
  type CardWriter,
  type RunState,
  type RunStore
} from '../src/core/card-capacity'
import { scanCard } from '../src/core/scan'
import type { Drive } from '../src/core/types'

const KIB = 1024
const MIB = 1024 * KIB
const MNT = join('/mnt', 'card')
const RESERVE = 64 * KIB
const FILE = 256 * KIB

type Mode = 'good' | 'zeros' | 'wrap' | 'enospc' | 'damage' | 'io'

interface FakeOptions {
  /** What the card reports as free. */
  claimed: number
  /** What it really stores. Defaults to claimed. */
  real?: number
  mode?: Mode
  /** For 'io': reads past the real size fail with an I/O error. For 'damage': a global byte position whose 4 KiB block reads back corrupted. */
  damageAt?: number
  /** The card disappears once this many bytes have been written or read. */
  killAfterWrites?: number
  killAfterReads?: number
}

function coded(code: string): Error {
  return Object.assign(new Error(code), { code })
}

/**
 * A fake card. Its files are laid out one after another, as a simple file system would for these writes.
 * Each mode is one way a counterfeit or faulty card can misbehave.
 */
class FakeCard implements CardFiles {
  readonly claimed: number
  readonly real: number
  private readonly mode: Mode
  private readonly disk: Buffer
  private readonly files = new Map<string, { start: number; size: number }>()
  private readonly folders = new Set<string>()
  private writes = 0
  private reads = 0
  private dead = false

  constructor(private readonly options: FakeOptions) {
    this.claimed = options.claimed
    this.real = options.real ?? options.claimed
    this.mode = options.mode ?? 'good'
    this.disk = Buffer.alloc(this.real)
  }

  /** Every byte in every file currently on the card. */
  private live(): number {
    let total = 0
    for (const file of this.files.values()) total += file.size
    return total
  }

  /** Where a new file goes: after the last byte of any file, as a file system allocates it. */
  private nextFree(): number {
    let end = 0
    for (const file of this.files.values()) end = Math.max(end, file.start + file.size)
    return end
  }

  private alive(): void {
    if (this.dead) throw coded('ENODEV')
  }

  /** Stores bytes at a position of the stream. Positions past the real size behave as the mode says. */
  private store(global: number, data: Buffer): void {
    let i = 0
    while (i < data.length) {
      const g = global + i
      const p = this.mode === 'wrap' ? g % this.real : g
      const room = p < this.real ? this.real - p : 0
      if (room === 0) {
        if (this.mode === 'enospc') throw coded('ENOSPC')
        return // zeros: the bytes past the real size are dropped without an error
      }
      const n = Math.min(room, data.length - i)
      data.copy(this.disk, p, i, i + n)
      i += n
    }
  }

  private fetch(global: number, length: number): Buffer {
    const out = Buffer.alloc(length)
    let i = 0
    while (i < length) {
      const g = global + i
      const p = this.mode === 'wrap' ? g % this.real : g
      const room = p < this.real ? this.real - p : 0
      if (room === 0) break
      const n = Math.min(room, length - i)
      this.disk.copy(out, i, p, p + n)
      i += n
    }
    if (this.mode === 'damage' && this.options.damageAt !== undefined) {
      const from = this.options.damageAt
      for (let k = 0; k < length; k++) {
        const g = global + k
        if (g >= from && g < from + BLOCK_BYTES) out[k] = (out[k] ?? 0) ^ 0xff
      }
    }
    return out
  }

  async freeBytes(): Promise<number> {
    this.alive()
    return this.claimed - this.live()
  }

  async list(folder: string): Promise<string[]> {
    this.alive()
    return [...this.files.keys(), ...this.folders].filter((p) => dirname(p) === folder).map((p) => basename(p))
  }

  async makeFolder(folder: string): Promise<void> {
    this.alive()
    if (this.folders.has(folder)) throw coded('EEXIST')
    this.folders.add(folder)
  }

  async create(path: string): Promise<CardWriter> {
    this.alive()
    if (this.files.has(path)) throw coded('EEXIST')
    const meta = { start: this.nextFree(), size: 0 }
    this.files.set(path, meta)
    return {
      write: async (data: Buffer) => {
        this.alive()
        this.writes += data.length
        if (this.options.killAfterWrites !== undefined && this.writes > this.options.killAfterWrites) {
          this.dead = true
          throw coded('ENODEV')
        }
        this.store(meta.start + meta.size, data)
        meta.size += data.length
      },
      sync: async () => this.alive(),
      close: async () => undefined
    }
  }

  async open(path: string): Promise<CardReader> {
    this.alive()
    const meta = this.files.get(path)
    if (!meta) throw coded('ENOENT')
    return {
      size: async () => meta.size,
      read: async (position: number, length: number) => {
        this.alive()
        if (this.mode === 'io' && meta.start + position + length > this.real) throw coded('EIO')
        this.reads += length
        if (this.options.killAfterReads !== undefined && this.reads > this.options.killAfterReads) {
          this.dead = true
          throw coded('ENODEV')
        }
        return this.fetch(meta.start + position, Math.max(0, Math.min(length, meta.size - position)))
      },
      close: async () => undefined
    }
  }

  async describe(path: string): Promise<CardEntry | null> {
    this.alive()
    const file = this.files.get(path)
    if (file) return { kind: 'file', size: file.size }
    if (this.folders.has(path)) return { kind: 'folder', size: 0 }
    return null
  }

  /** Cuts a file short, as a card does when a write is interrupted. */
  shorten(path: string, size: number): void {
    const file = this.files.get(path)
    if (!file) throw coded('ENOENT')
    file.size = size
  }

  async exists(path: string): Promise<boolean> {
    this.alive()
    return this.files.has(path) || this.folders.has(path)
  }

  async remove(path: string): Promise<void> {
    this.alive()
    if (!this.files.delete(path)) throw coded('ENOENT')
  }

  async removeFolder(path: string): Promise<void> {
    this.alive()
    const busy = [...this.files.keys(), ...this.folders].some((p) => dirname(p) === path)
    if (busy) throw coded('ENOTEMPTY')
    this.folders.delete(path)
  }

  /** A file the owner already had on the card. Written straight in, not through the test. */
  addExisting(path: string, bytes: Buffer): void {
    const start = this.nextFree()
    this.store(start, bytes)
    this.files.set(path, { start, size: bytes.length })
  }

  names(): string[] {
    return [...this.files.keys(), ...this.folders].sort()
  }
}

function memoryStore(): RunStore & { state: RunState | null } {
  const store = {
    state: null as RunState | null,
    async load() {
      return store.state
    },
    async save(state: RunState | null) {
      store.state = state
    }
  }
  return store
}

function planFor(freeBytes: number, runId = 'run-under-test'): RunState {
  const planned = planRun(freeBytes, { reserveBytes: RESERVE, fileBytes: FILE, runId })
  if (!planned.ok) throw new Error(planned.reason)
  return {
    ...planned.plan,
    driveId: 'fake-1',
    driveSize: null,
    phase: 'writing',
    mountHint: MNT,
    startedAt: new Date(0).toISOString()
  }
}

const never = new AbortController().signal

/** Writes the test, then reads it back. Returns both outcomes. */
async function runOnFake(card: FakeOptions & { seed?: Buffer }, options: { abortAfterBytes?: number } = {}) {
  const fake = new FakeCard(card)
  const state = planFor(await fake.freeBytes())
  const store = memoryStore()
  const controller = new AbortController()
  const write = await writeRun({
    state,
    mount: MNT,
    files: fake,
    store,
    signal: options.abortAfterBytes === undefined ? never : controller.signal,
    progress(done) {
      if (options.abortAfterBytes !== undefined && done > options.abortAfterBytes) controller.abort()
    }
  })
  if (write.status !== 'written') return { fake, state, write, verify: null }
  const verify = await verifyRun({ state: { ...state, phase: 'waiting' }, mounts: [MNT], files: fake, signal: never, progress() {} })
  return { fake, state, write, verify }
}

describe('planning the test', () => {
  it('splits the free space into files of at most 1 GB, all about the same size, with the reserve left free', () => {
    const planned = planRun(30 * 1024 ** 3)
    expect(planned.ok).toBe(true)
    if (!planned.ok) return
    const { files, totalBytes } = planned.plan
    expect(totalBytes).toBe(30 * 1024 ** 3 - 16 * MIB)
    expect(files.every((f) => f.size <= 1024 ** 3)).toBe(true)
    expect(files.reduce((sum, f) => sum + f.size, 0)).toBe(totalBytes)
    const sizes = files.map((f) => f.size)
    expect(Math.min(...sizes)).toBeGreaterThan(512 * MIB)
    expect(new Set(files.map((f) => f.name)).size).toBe(files.length)
    files.forEach((f, i) => expect(f.start).toBe(i === 0 ? 0 : files[i - 1]!.start + files[i - 1]!.size))
  })

  it('refuses a card with too little free space for a test', () => {
    expect(planRun(MIB).ok).toBe(false)
  })

  it('gives every run its own random folder name and seed', () => {
    const a = planRun(10 * MIB, { reserveBytes: 0 })
    const b = planRun(10 * MIB, { reserveBytes: 0 })
    if (!a.ok || !b.ok) throw new Error('plan failed')
    expect(a.plan.folderName).not.toBe(b.plan.folderName)
    expect(a.plan.seedHex).not.toBe(b.plan.seedHex)
    expect(a.plan.folderName).toMatch(/^rk3326-capacity-test-[0-9a-f]{8}$/)
  })
})

describe('the content', () => {
  it('depends on the seed and the absolute position only', () => {
    const seed = Buffer.alloc(32, 7)
    const whole = patternBytes(seed, 0, 1000)
    expect(patternBytes(seed, 333, 200).equals(whole.subarray(333, 533))).toBe(true)
    expect(patternBytes(Buffer.alloc(32, 8), 0, 1000).equals(whole)).toBe(false)
  })
})

describe('a good card', () => {
  it('passes, and the verified size equals the usable size', async () => {
    const { write, verify, state } = await runOnFake({ claimed: 2 * MIB })
    expect(write.status).toBe('written')
    expect(verify?.status).toBe('finished')
    if (verify?.status !== 'finished') return
    expect(verify.judgement.kind).toBe('pass')
    expect(verify.judgement.realBytes).toBe(2 * MIB - RESERVE)
    expect(verify.judgement.realBytes).toBe(state.totalBytes)
    expect(describeJudgement(verify.judgement).heading).toBe(`All ${((2 * MIB - RESERVE) / 1e9).toFixed(1)} GB written was read back correctly.`)
  })

  it('leaves the owner’s existing files exactly as they were once the run is cleaned up', async () => {
    const fake = new FakeCard({ claimed: 2 * MIB })
    const keep = Buffer.from('games list the owner made')
    fake.addExisting(join(MNT, 'keep.txt'), keep)
    const before = fake.names()
    const state = planFor(await fake.freeBytes())
    const store = memoryStore()
    const write = await writeRun({ state, mount: MNT, files: fake, store, signal: never, progress() {} })
    expect(write.status).toBe('written')
    const cleaned = await cleanupRun({ state, mounts: [MNT], files: fake })
    expect(cleaned.removed).toBe(state.files.length)
    expect(cleaned.complete).toBe(true)
    expect(fake.names()).toEqual(before)
  })
})

describe('fake cards', () => {
  it('a card that returns zeros past its real size fails and shows about the true size', async () => {
    const { verify } = await runOnFake({ claimed: 4 * MIB, real: MIB, mode: 'zeros' })
    expect(verify?.status).toBe('finished')
    if (verify?.status !== 'finished') return
    expect(verify.judgement.kind).toBe('cut-off')
    expect(Math.abs((verify.judgement.realBytes ?? 0) - MIB)).toBeLessThan(2 * BLOCK_BYTES)
    // On a card this small the heading rounds to 0.0 GB; the byte position is what the test checks.
    expect(describeJudgement(verify.judgement).heading).toMatch(/^Only about \d+\.\d GB is real\./)
  })

  it('a card that wraps around back to its start is caught, and the last part that reads back is the true size', async () => {
    const { verify } = await runOnFake({ claimed: 4 * MIB, real: MIB, mode: 'wrap' })
    expect(verify?.status).toBe('finished')
    if (verify?.status !== 'finished') return
    expect(verify.judgement.kind).toBe('wrap')
    expect(verify.judgement.firstBad).toBe(0)
    expect(Math.abs((verify.judgement.realBytes ?? 0) - MIB)).toBeLessThan(2 * BLOCK_BYTES)
  })

  it('one damaged block is reported as damage, not as a size', async () => {
    const { verify } = await runOnFake({ claimed: 2 * MIB, mode: 'damage', damageAt: 700_000 })
    expect(verify?.status).toBe('finished')
    if (verify?.status !== 'finished') return
    expect(verify.judgement.kind).toBe('damaged')
    expect(verify.judgement.realBytes).toBeNull()
    expect(verify.judgement.firstBad).toBeLessThanOrEqual(700_000)
    expect(describeJudgement(verify.judgement).heading).toBe('A few blocks did not read back correctly.')
  })

  it('a single damaged block near the very end is not called a cut-off size', async () => {
    const total = 2 * MIB - RESERVE
    const { verify } = await runOnFake({ claimed: 2 * MIB, mode: 'damage', damageAt: total - 1000 })
    expect(verify?.status).toBe('finished')
    if (verify?.status !== 'finished') return
    expect(verify.judgement.kind).toBe('damaged')
  })

  it('a card that refuses data at its real size stops with a write error, never a pass', async () => {
    const { write, verify } = await runOnFake({ claimed: 4 * MIB, real: MIB, mode: 'enospc' })
    expect(verify).toBeNull()
    expect(write.status).toBe('not-finished')
    if (write.status !== 'not-finished') return
    expect(write.reason).toBe('ran-out-of-space')
    expect(write.atBytes).toBeLessThanOrEqual(MIB)
    expect(write.atBytes).toBeGreaterThanOrEqual(MIB - FILE)
  })
})

describe('never a pass when the run did not finish', () => {
  it('the card is taken out during writing', async () => {
    const { write, verify } = await runOnFake({ claimed: 2 * MIB, killAfterWrites: MIB })
    expect(verify).toBeNull()
    expect(write).toEqual({ status: 'not-finished', reason: 'card-removed', atBytes: expect.any(Number) })
  })

  it('the card is taken out during reading', async () => {
    const fake = new FakeCard({ claimed: 2 * MIB, killAfterReads: MIB / 2 })
    const state = planFor(await fake.freeBytes())
    const write = await writeRun({ state, mount: MNT, files: fake, store: memoryStore(), signal: never, progress() {} })
    expect(write.status).toBe('written')
    const verify = await verifyRun({ state, mounts: [MNT], files: fake, signal: never, progress() {} })
    expect(verify).toEqual({ status: 'not-finished', reason: 'card-removed', atBytes: expect.any(Number) })
  })

  it('the owner cancels during writing', async () => {
    const { write, verify } = await runOnFake({ claimed: 2 * MIB }, { abortAfterBytes: 300 * KIB })
    expect(verify).toBeNull()
    expect(write.status).toBe('not-finished')
    if (write.status === 'not-finished') expect(write.reason).toBe('cancelled')
  })

  it('a test file goes missing before reading', async () => {
    const fake = new FakeCard({ claimed: 2 * MIB })
    const state = planFor(await fake.freeBytes())
    await writeRun({ state, mount: MNT, files: fake, store: memoryStore(), signal: never, progress() {} })
    await fake.remove(join(MNT, state.folderName, state.files[1]!.name))
    const verify = await verifyRun({ state, mounts: [MNT], files: fake, signal: never, progress() {} })
    expect(verify).toEqual({ status: 'not-finished', reason: 'missing-files', atBytes: expect.any(Number) })
  })

  it('the not-finished text says so, and suggests another reader', () => {
    const text = describeNotFinished('card-removed', 3 * 1e9, 'write')
    expect(text.heading).toMatch(/^Not finished/)
    expect(text.lines.join(' ')).toMatch(/another card reader/)
    expect(text.heading).not.toMatch(/All .* read back/)
  })
})

describe('clean-up only touches this run', () => {
  it('removes only this run’s files and keeps one with our name that is larger than planned', async () => {
    const fake = new FakeCard({ claimed: 2 * MIB })
    const state = planFor(await fake.freeBytes())
    await writeRun({ state, mount: MNT, files: fake, store: memoryStore(), signal: never, progress() {} })
    const folder = join(MNT, state.folderName)
    const imposter = state.files[2]!.name
    await fake.remove(join(folder, imposter))
    // Larger than planned, so it cannot be this run's file.
    await fake.create(join(folder, imposter)).then(async (w) => {
      await w.write(Buffer.alloc(state.files[2]!.size + 1, 0x41))
      await w.close()
    })
    const result = await cleanupRun({ state, mounts: [MNT], files: fake })
    expect(result.removed).toBe(state.files.length - 1)
    expect(result.kept).toEqual([imposter])
    expect(result.complete).toBe(false)
    expect(await fake.exists(folder)).toBe(true)
  })
})

describe('the preview', () => {
  const drive = (overrides: Partial<Drive> = {}, mount: string | null = MNT): Drive => ({
    id: 'fake-1',
    name: 'Fake card',
    size: 2 * MIB,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'exfat', size: 2 * MIB, mountPath: mount }],
    ...overrides
  })

  it('reads the card without changing it, and says how long the run will take', async () => {
    const fake = new FakeCard({ claimed: 40 * MIB })
    fake.addExisting(join(MNT, 'keep.txt'), Buffer.from('owner file'))
    const before = fake.names()
    const result = await previewCard(drive({ size: 40 * MIB }), fake, { forbiddenFolders: [], signal: never })
    expect(result.status).toBe('ready')
    if (result.status !== 'ready') return
    expect(result.existingEntries).toBe(1)
    expect(result.testBytes).toBe(40 * MIB - 'owner file'.length - 16 * MIB)
    expect(result.bytesPerSecond).toBeGreaterThan(0)
    expect(result.seconds).toBeGreaterThan(0)
    expect(fake.names()).toEqual(before)
  })

  it('refuses a system drive, a drive that is not removable, and a drive with no open partition', async () => {
    const fake = new FakeCard({ claimed: 2 * MIB })
    const opts = { forbiddenFolders: [], signal: never }
    expect((await previewCard(drive({ system: true }), fake, opts)).status).toBe('refused')
    expect((await previewCard(drive({ removable: false }), fake, opts)).status).toBe('refused')
    const none = await previewCard(drive({}, null), fake, opts)
    expect(none.status).toBe('refused')
  })

  it('refuses a folder the app must never test, such as the home folder', async () => {
    const fake = new FakeCard({ claimed: 2 * MIB })
    const result = await previewCard(drive(), fake, { forbiddenFolders: [MNT], signal: never })
    expect(result.status).toBe('refused')
  })

  it('says how long a run takes, in plain words', () => {
    expect(formatDuration(45)).toBe('about a minute')
    expect(formatDuration(600)).toBe('about 10 minutes')
    expect(formatDuration(3 * 3600 + 20 * 60)).toBe('about 3 hours 20 minutes')
  })
})

describe('the computer’s own folders are never a card', () => {
  const drive = (mount: string | null, id = 'real-card'): Drive => ({
    id,
    name: 'Card',
    size: 32 * 1e9,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'exfat', size: 32 * 1e9, mountPath: mount }]
  })
  const own = [join('/', 'var', 'tmp'), join('/', 'home', 'owner')]

  it('refuses the sample card, whatever folder it sits in', () => {
    expect(isOnThisComputer(drive(join('/', 'media', 'card'), 'sample'), own)).toBe(true)
  })

  it('refuses a drive inside the temporary or home folder, and the folder itself', () => {
    expect(isOnThisComputer(drive(join('/', 'var', 'tmp', 'sample-card')), own)).toBe(true)
    expect(isOnThisComputer(drive(join('/', 'home', 'owner')), own)).toBe(true)
  })

  it('allows a card mounted somewhere else, such as a reader mount', () => {
    expect(isOnThisComputer(drive(join('/', 'media', 'owner', 'EASYROMS')), own)).toBe(false)
    expect(isOnThisComputer(drive(join('/', 'home', 'owner2', 'x')), own)).toBe(false)
  })
})

describe('judging by its own rules', () => {
  it('a clean run is a pass; a region that is too small to be a size is damage', () => {
    expect(judge({ badBytes: 0, badBlocks: 0, firstBad: null, lastBadEnd: null, readErrorFrom: null }, 10 * MIB).kind).toBe('pass')
    const tiny = judge({ badBytes: BLOCK_BYTES, badBlocks: 1, firstBad: 10 * MIB - BLOCK_BYTES, lastBadEnd: 10 * MIB, readErrorFrom: null }, 10 * MIB)
    expect(tiny.kind).toBe('damaged')
  })
})

describe('the real file system, on a folder', () => {
  it('runs write, read back and clean-up on real files, and the state survives a restart', async () => {
    const root = await mkdtemp(join(tmpdir(), 'rk3326-capacity-'))
    try {
      const files = nodeCardFiles()
      const mount = join(root, 'card')
      await files.makeFolder(mount)
      await writeFile(join(mount, 'owner.txt'), 'kept')
      const planned = planRun(2 * MIB, { reserveBytes: 0, fileBytes: FILE })
      if (!planned.ok) throw new Error(planned.reason)
      const state: RunState = {
        ...planned.plan,
        driveId: 'real',
        driveSize: null,
        phase: 'writing',
        mountHint: mount,
        startedAt: new Date(0).toISOString()
      }
      const stateDir = join(root, 'state')
      const store = fileRunStore(stateDir)
      const write = await writeRun({ state, mount, files, store, signal: never, progress() {} })
      expect(write.status).toBe('written')

      // The app restarts: the state comes back from the computer's own file, not from memory.
      const restored = await fileRunStore(stateDir).load()
      expect(restored?.phase).toBe('waiting')
      expect(restored?.runId).toBe(state.runId)

      const verify = await verifyRun({ state: restored!, mounts: [mount], files, signal: never, progress() {} })
      expect(verify.status).toBe('finished')
      if (verify.status === 'finished') expect(verify.judgement.kind).toBe('pass')

      const cleaned = await cleanupRun({ state: restored!, mounts: [mount], files })
      expect(cleaned).toEqual({ found: true, removed: state.files.length, kept: [], complete: true })
      expect((await readdir(mount)).sort()).toEqual(['owner.txt'])
      await fileRunStore(stateDir).save(null)
      expect(await fileRunStore(stateDir).load()).toBeNull()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

describe('an empty card opens in the app', () => {
  it('a card with one exFAT partition and no handheld files still gives a report, so Tools can be reached', async () => {
    const root = await mkdtemp(join(tmpdir(), 'rk3326-blank-'))
    try {
      const drive: Drive = {
        id: 'blank',
        name: 'SD card',
        size: 32 * 1e9,
        bus: 'usb',
        removable: true,
        system: false,
        partitions: [{ label: null, filesystem: 'exfat', size: 32 * 1e9, mountPath: root }]
      }
      const report = await scanCard(drive)
      expect(report.driveId).toBe('blank')
      expect(report.layout).toBe('unknown')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

describe('a changed drive ID or a damaged run does not lock the person out', () => {
  it('finds the folder on whichever partition it is on now, so a changed drive ID does not block reading back or clean-up', async () => {
    const fake = new FakeCard({ claimed: 2 * MIB })
    const state = planFor(await fake.freeBytes())
    await writeRun({ state, mount: MNT, files: fake, store: memoryStore(), signal: never, progress() {} })
    // The card comes back on another port, so its partition is mounted somewhere else with the same folder.
    const moved = [join('/mnt', 'elsewhere'), MNT]
    const verify = await verifyRun({ state: { ...state, phase: 'waiting' }, mounts: moved, files: fake, signal: never, progress() {} })
    expect(verify.status === 'finished' && verify.judgement.kind).toBe('pass')
    const cleaned = await cleanupRun({ state, mounts: moved, files: fake })
    expect(cleaned.found).toBe(true)
    expect(cleaned.complete).toBe(true)
  })

  it('forgetting clears only the saved state on the computer, and the card is left as it is', async () => {
    const fake = new FakeCard({ claimed: 2 * MIB })
    const state = planFor(await fake.freeBytes())
    await writeRun({ state, mount: MNT, files: fake, store: memoryStore(), signal: never, progress() {} })
    const before = fake.names()
    const store = memoryStore()
    await store.save(state)
    await store.save(null)
    expect(await store.load()).toBeNull()
    expect(fake.names()).toEqual(before)
  })

  it('clean-up after a card that wrapped removes this run’s files even though the start of the first file is overwritten', async () => {
    const { fake, state } = await runOnFake({ claimed: 4 * MIB, real: MIB, mode: 'wrap' })
    const cleaned = await cleanupRun({ state, mounts: [MNT], files: fake })
    expect(cleaned).toEqual({ found: true, removed: state.files.length, kept: [], complete: true })
    expect(await fake.exists(join(MNT, state.folderName))).toBe(false)
  })

  it('clean-up removes a first file that was cut short before its header was written', async () => {
    const { fake, state } = await runOnFake({ claimed: 2 * MIB })
    fake.shorten(join(MNT, state.folderName, state.files[0]!.name), 100)
    const cleaned = await cleanupRun({ state, mounts: [MNT], files: fake })
    expect(cleaned.removed).toBe(state.files.length)
    expect(cleaned.complete).toBe(true)
  })

  it('a file that is a planned name but larger than planned is kept and named, and its folder is not removed', async () => {
    const { fake, state } = await runOnFake({ claimed: 2 * MIB })
    const name = state.files[0]!.name
    const folder = join(MNT, state.folderName)
    await fake.remove(join(folder, name))
    await fake.create(join(folder, name)).then(async (w) => {
      await w.write(Buffer.alloc(state.files[0]!.size + 1))
      await w.close()
    })
    const cleaned = await cleanupRun({ state, mounts: [MNT], files: fake })
    expect(cleaned.kept).toEqual([name])
    expect(cleaned.complete).toBe(false)
    expect(await fake.exists(folder)).toBe(true)
  })

  it('an I/O error past the real size is a result: it says where the first one was, and the test still finishes', async () => {
    const { verify } = await runOnFake({ claimed: 4 * MIB, real: MIB, mode: 'io' })
    expect(verify?.status).toBe('finished')
    if (verify?.status !== 'finished') return
    expect(verify.judgement.kind).toBe('read-errors')
    const from = verify.judgement.readErrorFrom ?? -1
    expect(from).toBeLessThanOrEqual(MIB)
    expect(from).toBeGreaterThanOrEqual(MIB - FILE)
    expect(describeJudgement(verify.judgement).heading).toMatch(/^Parts of the card couldn't be read, the first at about \d+\.\d GB\./)
  })

  it('a card pulled out while reading is not blamed, even when the computer reports plain read errors', async () => {
    const { fake, state } = await runOnFake({ claimed: 2 * MIB })
    const open = fake.open.bind(fake)
    vi.spyOn(fake, 'open').mockImplementation(async (path) => {
      const reader = await open(path)
      return {
        size: () => reader.size(),
        close: () => reader.close(),
        read: () => Promise.reject(Object.assign(new Error('io'), { code: 'EIO' }))
      }
    })
    vi.spyOn(fake, 'describe').mockResolvedValueOnce({ kind: 'folder', size: 0 }).mockResolvedValue(null)
    const verify = await verifyRun({ state, mounts: [MNT], files: fake, signal: never, progress() {} })
    expect(verify).toEqual({ status: 'not-finished', reason: 'card-removed', atBytes: 0 })
    expect(describeNotFinished('cancelled', 1e9, 'write').lines.join(' ')).toMatch(/start again/)
    expect(describeNotFinished('cancelled', 1e9, 'read').lines.join(' ')).toMatch(/read them back again/)
  })

  it('sixteen read errors in a row stop the read as not finished, with the same plain result', async () => {
    const { verify } = await runOnFake({ claimed: 8 * MIB, real: MIB, mode: 'io' })
    expect(verify?.status).toBe('not-finished')
    if (verify?.status !== 'not-finished') return
    expect(verify.reason).toBe('read-errors')
    expect(verify.atBytes).toBeLessThanOrEqual(MIB)
    expect(describeNotFinished(verify.reason, verify.atBytes, 'read').heading).toMatch(/^The card couldn't be read from about/)
  })

  it('files gone after a complete write say so, with the warning, and never "nothing is claimed"', async () => {
    const fake = new FakeCard({ claimed: 2 * MIB })
    const state = planFor(await fake.freeBytes())
    await writeRun({ state, mount: MNT, files: fake, store: memoryStore(), signal: never, progress() {} })
    const folder = join(MNT, state.folderName)
    for (const file of state.files) await fake.remove(join(folder, file.name))
    await fake.removeFolder(folder)
    const verify = await verifyRun({ state: { ...state, phase: 'waiting' }, mounts: [MNT], files: fake, signal: never, progress() {} })
    expect(verify).toEqual({ status: 'not-finished', reason: 'missing-files', atBytes: 0 })
    if (verify.status !== 'not-finished') return
    const text = describeNotFinished(verify.reason, verify.atBytes, 'read')
    expect(text.heading).toMatch(/written, but they are gone or changed after the card was put back in/)
    expect(text.lines.join(' ')).toMatch(/strong warning sign/)
    expect(text.lines.join(' ')).toMatch(/same card/)
    expect(text.heading).not.toMatch(/Nothing is claimed/)
  })

  it('cancel while reading, then read again: the second read finishes and gives the same result', async () => {
    const fake = new FakeCard({ claimed: 2 * MIB })
    const state = planFor(await fake.freeBytes())
    await writeRun({ state, mount: MNT, files: fake, store: memoryStore(), signal: never, progress() {} })
    const controller = new AbortController()
    const first = await verifyRun({
      state: { ...state, phase: 'waiting' },
      mounts: [MNT],
      files: fake,
      signal: controller.signal,
      progress(done) {
        if (done > 300 * KIB) controller.abort()
      }
    })
    expect(first).toEqual({ status: 'not-finished', reason: 'cancelled', atBytes: expect.any(Number) })
    const second = await verifyRun({ state: { ...state, phase: 'waiting' }, mounts: [MNT], files: fake, signal: never, progress() {} })
    expect(second.status === 'finished' && second.judgement.kind).toBe('pass')
  })

  it('a damaged card says how much is bad when it is more than 1%', () => {
    const text = describeJudgement({
      kind: 'damaged',
      totalBytes: 10 * MIB,
      realBytes: null,
      firstBad: 100,
      lastBadEnd: 200,
      badBytes: MIB,
      badBlocks: 256,
      readErrorFrom: null
    })
    expect(text.heading).toMatch(/^About 10% of the card/)
    expect(text.lines.join(' ')).toMatch(/smaller than it claims/)
  })
})

