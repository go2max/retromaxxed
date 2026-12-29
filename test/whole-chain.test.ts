/**
 * The whole chain with the real code on both sides (issue 365): createNewCards with makeRealWork, and the REAL helper
 * entry (helper-dispatch.ts, the same one helper.ts runs) started in process with the real launch arguments.
 *
 * Only these are replaced:
 *   - the drive listing: the card in the reader is a file; its partitions come from its MBR, and its labels from blkid;
 *   - opening the device: the card's file (read, or read and write);
 *   - the commands: unmount, mount, eject (lsblk, udisksctl), partition table (sfdisk, written in JS here) and the file
 *     system step (mkfs.exfat runs for real on a temporary partition file, which is then copied into the card file);
 *   - a mounted partition is a folder: the games part's folder and the boot part's folder (extracted with mtools).
 * Anything else that runs a program is refused by the fake runner, so a command the test does not know fails the test.
 *
 * Linux only (needs mkfs.vfat, mtools, mkfs.ext4, mkfs.exfat and blkid). Elsewhere the test is skipped and says so.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { open } from 'node:fs/promises'
import { createHash, randomBytes } from 'node:crypto'
import { chownSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, readSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ ipcMain: { handle: () => undefined } }))

import type { Drive, Partition } from '../src/core/types'
import type { CommandRunner } from '../src/core/flash/platform'
import { runHelperEntry, type HelperEntryOverrides } from '../src/core/flash/helper-dispatch'
import { buildVolume, type VolumeSpec } from './exfat-image'
import { makeSparse } from './sparse-file'
import { createNewCards, makeRealWork, readSaved, type NewCardsHost, type RealDeps, type WindowEvent } from '../src/main/new-cards'
import { freeBytesOf } from '../src/core/flash/copy-card'

const MB = 1024 * 1024
/** The new cards: sparse, so they take no room until written. The app needs 1 GB beyond the system part. */
const NEW_CARD_BYTES = 1200 * MB
const DRIVE_ID = '/dev/sdb'
const ROUTE = process.platform === 'linux'
const TOOLS = ['mkfs.vfat', 'mmd', 'mcopy', 'mkfs.ext4', 'mkfs.exfat', 'blkid']
const have = (t: string) => spawnSync('sh', ['-c', `command -v ${t}`], { encoding: 'utf8' }).status === 0
const MISSING = ROUTE ? TOOLS.filter((t) => !have(t)) : ['Linux (this test needs Linux image tools)']
if (MISSING.length > 0) console.log(`whole-chain: skipped, needs: ${MISSING.join(', ')}`)

// ---- The made-up cards ----------------------------------------------------------------------------------------

/** The files on the games part and on the look. Content is a repeatable pattern (see patternBytes), so it can be checked. */
const GAMES: Array<{ path: string; bytes: number }> = [
  { path: 'gb/Tetris.gb', bytes: 1 * MB },
  { path: 'gb/Pokemon.gb', bytes: 2 * MB },
  { path: 'gba/Metroid.gba', bytes: 3 * MB },
  { path: 'psp/ULUS10001.iso', bytes: 4 * MB },
  { path: 'psp/ppsspp/PSP/SAVEDATA/ULUS10001/PARAM.SFO', bytes: 4096 },
  { path: 'psp/ppsspp/PSP/SAVEDATA/ULUS10001/SAVE.DAT', bytes: 200 * 1024 },
  { path: 'bios/gba_bios.bin', bytes: 16 * 1024 },
  { path: 'themes/Default/theme.cfg', bytes: 1200 },
  { path: 'themes/Default/bg.png', bytes: 300 * 1024 },
  { path: 'tools/fix-clock.sh', bytes: 2048 },
  { path: 'rk3326-studio/settings.json', bytes: 900 }
]
const GAMES_CLUSTERS = 10000
const THEME_BYTES: Record<string, number> = { 'themes/Default/theme.cfg': 1200, 'themes/Default/bg.png': 300 * 1024, 'bios/gba_bios.bin': 16 * 1024, 'tools/fix-clock.sh': 2048 }
const BOOT_FILES: Array<{ path: string; bytes: number }> = [
  { path: 'boot/zImage', bytes: 300_000 },
  { path: 'boot/uInitrd', bytes: 70_000 },
  { path: 'config.txt', bytes: 1200 }
]

/** The bytes a pattern file has once the exFAT test builder writes it (see test/exfat-image.ts writeData). */
function patternBytes(name: string, size: number): Buffer {
  const out = Buffer.alloc(size)
  const cluster = 4096
  for (let p = 0; p < size; p++) {
    const i = Math.floor(p / cluster)
    const k = p % cluster
    out[p] = (i * 7 + k * 13 + name.length) & 0xff
  }
  return out
}

const sha = (b: Buffer | Uint8Array) => createHash('sha256').update(b).digest('hex')
/** SHA-256 of a file, read in pieces (a card file can be 2 GB: it is never read whole). */
function shaFile(path: string): string {
  const h = createHash('sha256')
  const fd = openSync(path, 'r')
  const chunk = Buffer.alloc(4 * MB)
  try {
    for (let n = readSync(fd, chunk, 0, chunk.length, null); n > 0; n = readSync(fd, chunk, 0, chunk.length, null)) h.update(chunk.subarray(0, n))
  } finally {
    closeSync(fd)
  }
  return h.digest('hex')
}

function walkFiles(root: string, rel = ''): string[] {
  const out: string[] = []
  for (const name of readdirSync(join(root, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${name.name}` : name.name
    if (name.isDirectory()) out.push(...walkFiles(root, r))
    else out.push(r)
  }
  return out.sort()
}

// ---- The fake reader: one card in the reader at a time, all with the same id ----------------------------------

interface Card {
  name: string
  image: string
  /** The games part as a folder (the "mounted" games). */
  games: string
  /** The boot part, extracted from the card when it is listed. */
  boot: string
}

interface Reader {
  card: Card | null
  root: string
}

const readMbr = (image: string) => {
  const fd = openSync(image, 'r')
  const b = Buffer.alloc(512)
  readSync(fd, b, 0, 512, 0)
  const parts: Array<{ type: number; start: number; sectors: number }> = []
  for (let i = 0; i < 4; i++) {
    const at = 446 + 16 * i
    const type = b[at + 4]!
    if (type === 0) continue
    parts.push({ type, start: b.readUInt32LE(at + 8), sectors: b.readUInt32LE(at + 12) })
  }
  return parts
}

/** Label and file system as the OS's own probe reports them (blkid, low level, at the partition's offset). */
function probe(image: string, offset: number): { type: string | null; label: string | null } {
  const r = spawnSync('blkid', ['-p', '-O', String(offset), '-o', 'export', image], { encoding: 'utf8' })
  const get = (key: string) => (r.stdout.split('\n').find((l) => l.startsWith(`${key}=`)) ?? '').slice(key.length + 1) || null
  return { type: get('TYPE'), label: get('LABEL') }
}

function listCard(c: Card): Drive {
  const parts = readMbr(c.image)
  const partitions: Partition[] = parts.map((p, i) => {
    const info = probe(c.image, p.start * 512)
    const isGames = info.type === 'exfat'
    return {
      label: info.label,
      filesystem: info.type,
      size: p.sectors * 512,
      // The boot part is a FAT part: it is extracted to its folder when listed. The games part is the exFAT part.
      mountPath: info.type === 'vfat' ? c.boot : isGames ? c.games : null,
      device: `${DRIVE_ID}${i + 1}`
    }
  })
  if (partitions.some((p) => p.mountPath === c.boot)) extractBoot(c)
  return { id: DRIVE_ID, name: 'USB Reader', size: statSync(c.image).size, bus: 'usb', removable: true, system: false, partitions }
}

/** The boot part's files, as the OS would show them: copied out of the FAT part with mtools (never the whole card). */
function extractBoot(c: Card): void {
  const parts = readMbr(c.image)
  const boot = parts.find((p) => probe(c.image, p.start * 512).type === 'vfat')
  if (!boot) return
  rmSync(c.boot, { recursive: true, force: true })
  mkdirSync(c.boot, { recursive: true })
  const r = spawnSync('mcopy', ['-s', '-i', `${c.image}@@${boot.start * 512}`, '::/', `${c.boot}/`], { encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`mcopy: ${r.stderr}`)
}

// ---- Setup: build the old card, and make the two new cards empty ------------------------------------------------

interface World {
  dir: string
  old: Card
  sys: Card
  games: Card
  oldBytesBefore: string
  reader: Reader
  calls: string[]
}

function buildOldCard(dir: string): { image: string; boot: string; games: string } {
  const boot = join(dir, 'old-boot.img')
  const root = join(dir, 'old-root.img')
  const rootTree = join(dir, 'old-rootfs')
  const bootTree = join(dir, 'old-boot-tree')
  mkdirSync(join(bootTree, 'boot'), { recursive: true })
  for (const f of BOOT_FILES) {
    const b = patternBytes(f.path, f.bytes)
    writeFileSync(join(bootTree, f.path), b)
  }
  execFileSync('mkfs.vfat', ['-C', '-n', 'BOOT', boot, '16384'], { stdio: 'ignore' })
  execFileSync('mmd', ['-i', boot, '::/boot'], { stdio: 'ignore' })
  for (const f of BOOT_FILES) execFileSync('mcopy', ['-i', boot, '-o', join(bootTree, f.path), `::/${f.path}`], { stdio: 'ignore' })
  mkdirSync(join(rootTree, 'etc'), { recursive: true })
  mkdirSync(join(rootTree, 'usr/bin'), { recursive: true })
  writeFileSync(join(rootTree, 'etc/hostname'), 'rk3326\n')
  execFileSync('mkfs.ext4', ['-q', '-F', '-L', 'ROOTFS', '-d', rootTree, root, '32M'], { stdio: 'ignore' })

  const games = join(dir, 'old-games-volume.bin')
  const spec: VolumeSpec = { clusterCount: GAMES_CLUSTERS, folders: [], files: GAMES.map((g) => ({ path: g.path, bytes: g.bytes })) }
  const gamesBytes = Buffer.from(buildVolume(spec).bytes)
  writeFileSync(games, gamesBytes)

  const image = join(dir, 'old-card.img')
  const BOOT_START = 2048
  const ROOT_START = BOOT_START + (16 * MB) / 512
  const GAMES_START = ROOT_START + (32 * MB) / 512
  const size = (GAMES_START * 512) + gamesBytes.length
  makeSparse(image, size)
  const put = (file: string, sector: number) => writeAt(image, sector * 512, readFileSync(file))
  put(boot, BOOT_START)
  put(root, ROOT_START)
  put(games, GAMES_START)
  writeMbr(image, [
    { type: 0x0c, start: BOOT_START, sectors: (16 * MB) / 512 },
    { type: 0x83, start: ROOT_START, sectors: (32 * MB) / 512 },
    { type: 0x07, start: GAMES_START, sectors: gamesBytes.length / 512 }
  ])

  const gamesFolder = join(dir, 'old-games')
  for (const g of GAMES) {
    mkdirSync(dirname(join(gamesFolder, g.path)), { recursive: true })
    writeFileSync(join(gamesFolder, g.path), patternBytes(g.path.split('/').pop()!, g.bytes))
  }
  return { image, boot: join(dir, 'old-boot-folder'), games: gamesFolder }
}

function writeMbr(image: string, parts: Array<{ type: number; start: number; sectors: number }>): void {
  const mbr = Buffer.alloc(512)
  parts.forEach((p, i) => {
    const at = 446 + 16 * i
    mbr[at + 4] = p.type
    mbr.writeUInt32LE(p.start, at + 8)
    mbr.writeUInt32LE(p.sectors, at + 12)
  })
  mbr[510] = 0x55
  mbr[511] = 0xaa
  writeAt(image, 0, mbr)
}

/** Writes bytes at an offset of a file (the card file is never truncated or replaced). */
function writeAt(file: string, offset: number, bytes: Buffer): void {
  const fd = openSync(file, 'r+')
  try {
    let done = 0
    while (done < bytes.length) done += writeSync(fd, bytes, done, bytes.length - done, offset + done)
  } finally {
    closeSync(fd)
  }
}

/**
 * A new card as a shop sells it: one empty FAT partition over the whole card, with no files. (A card with no partition
 * table at all is refused by the app as "couldn't read this card": see the work log. The test does not use one.)
 */
function emptyCard(dir: string, name: string, bytes: number): Card {
  const image = join(dir, `${name}.img`)
  makeSparse(image, bytes)
  const start = 2048
  const sectors = (64 * MB) / 512
  const part = join(dir, `${name}-part.img`)
  makeSparse(part, sectors * 512)
  execFileSync('mkfs.vfat', ['-n', 'NEW', part], { stdio: 'ignore' })
  writeAt(image, start * 512, readFileSync(part))
  rmSync(part, { force: true })
  writeMbr(image, [{ type: 0x0c, start, sectors }])
  const games = join(dir, `${name}-games`)
  mkdirSync(games, { recursive: true })
  return { name, image, games, boot: join(dir, `${name}-boot`) }
}

// ---- The stand-ins: commands, device, launch ---------------------------------------------------------------------

/** mkfs.exfat on the card's one partition: made for real on a temporary file of the partition's size, then copied in. */
function formatPartition(world: World, card: Card, label: string): void {
  const parts = readMbr(card.image)
  const part = parts[0]!
  const offset = part.start * 512
  const bytes = part.sectors * 512
  const tmp = join(world.dir, 'mkfs-part.img')
  makeSparse(tmp, bytes)
  execFileSync('mkfs.exfat', ['-n', label, tmp], { stdio: 'ignore' })
  const fdIn = openSync(tmp, 'r')
  const chunk = Buffer.alloc(4 * MB)
  try {
    for (let at = 0; at < bytes; at += chunk.length) {
      const n = readSync(fdIn, chunk, 0, Math.min(chunk.length, bytes - at), at)
      // Zeros are skipped: the card file stays sparse where nothing was written.
      if (chunk.subarray(0, n).some((b) => b !== 0)) writeAt(card.image, offset + at, Buffer.from(chunk.subarray(0, n)))
    }
  } finally {
    closeSync(fdIn)
  }
  rmSync(tmp, { force: true })
  // A formatted card holds no files: its folder is emptied, as the OS shows it after the format.
  rmSync(card.games, { recursive: true, force: true })
  mkdirSync(card.games, { recursive: true })
}

function makeWorld(platform: NodeJS.Platform): World {
  const dir = mkdtempSync(join(tmpdir(), 'whole-chain-'))
  const built = buildOldCard(dir)
  const old: Card = { name: 'old', image: built.image, games: built.games, boot: built.boot }
  const sys = emptyCard(dir, 'system', NEW_CARD_BYTES)
  const games = emptyCard(dir, 'games', NEW_CARD_BYTES)
  void platform
  return { dir, old, sys, games, oldBytesBefore: shaFile(built.image), reader: { card: old, root: dir }, calls: [] }
}

// ---- The rig: the real app (createNewCards, makeRealWork) and the real helper entry, with the stand-ins ---------

const REPO_HELPER = join(__dirname, '..', 'src', 'core', 'flash', 'helper.ts')

interface Rig {
  world: World
  /** The card in the reader, or null. Its id is always DRIVE_ID (one reader, as on a Mac). */
  current: Card | null
  calls: string[]
  list(): Promise<Drive[]>
  overrides(): HelperEntryOverrides
  host: NewCardsHost
  realDeps: RealDeps
  dataDir: string
  copiesDir: string
  jobsDir: string
}

function makeRig(world: World): Rig {
  const dataDir = join(world.dir, 'data')
  const copiesDir = join(world.dir, 'copies')
  const jobsDir = join(world.dir, 'jobs')
  for (const d of [dataDir, copiesDir, jobsDir]) mkdirSync(d, { recursive: true })
  let busy = false
  const rig: Rig = {
    world,
    current: null,
    calls: [],
    async list() {
      if (!rig.current) return []
      return [listCard(rig.current)]
    },
    overrides() {
      return {
        platform: 'linux',
        listDrives: () => rig.list(),
        runner: commands(rig),
        openDevice: async (id, purpose) => {
          if (id !== DRIVE_ID || !rig.current) throw new Error('no card in the reader')
          const handle = await open(rig.current.image, purpose === 'read' ? 'r' : 'r+')
          return handle as never
        },
        flashingEnabled: true,
        exists: async () => true,
        partprobe: '/usr/sbin/partprobe',
        umount: '/usr/bin/umount',
        pollMs: 10
      }
    },
    dataDir,
    copiesDir,
    jobsDir,
    host: undefined as never,
    realDeps: undefined as never
  }
  // The launch: the same arguments as privilegedLaunch on Linux; the job file is the last one. The helper runs in process.
  const launch: CommandRunner = async (file, args) => {
    rig.calls.push(`launch ${file}`)
    const jobPath = args[args.length - 1]!
    // In the app the job folder belongs to the user who made it, and the helper refuses a root folder. This test runs
    // as root, so the folder is given to a user (nobody) first, as the app's own folder would be.
    if (typeof process.getuid === 'function' && process.getuid() === 0) {
      chownSync(dirname(jobPath), 65534, 65534)
      chownSync(jobPath, 65534, 65534)
    }
    const outs: string[] = []
    const realWrite = process.stdout.write.bind(process.stdout)
    process.stdout.write = ((c: string) => { outs.push(String(c)); return true }) as typeof process.stdout.write
    let code: number
    try {
      code = await runHelperEntry([jobPath], rig.overrides())
    } finally {
      process.stdout.write = realWrite
    }
    console.log('DEBUG stdout', outs.join(''))
    console.log('DEBUG helper code', code, readdirSync(dirname(jobPath)).join(','), (() => { try { return readFileSync(join(dirname(jobPath), 'result.json'), 'utf8') } catch (e) { return String(e) } })())
    if (code !== 0) throw Object.assign(new Error(`helper exit ${code}`), { code, stdout: '', stderr: '' })
    return { stdout: '', stderr: '' }
  }
  rig.realDeps = {
    platform: 'linux',
    helper: { platform: 'linux', execPath: '/usr/bin/node', helperPath: REPO_HELPER, runner: launch, jobRoot: jobsDir, pollMs: 10 },
    minCardBytes: 4 * MB,
    computerFolders: [],
    dataFolder: dataDir,
    writesEnabled: true,
    flashingEnabled: true,
    listDrives: () => rig.list(),
    runner: commands(rig)
  }
  const work = makeRealWork(rig.realDeps)
  rig.host = {
    writesEnabled: true,
    findCard: async (id) => (id === DRIVE_ID ? (await rig.list())[0] ?? null : null),
    writeBlocked: async () => false,
    claimBusy: () => {
      if (busy) return false
      busy = true
      return true
    },
    releaseBusy: () => {
      busy = false
    },
    dataFolder: () => dataDir,
    copiesFolder: () => copiesDir,
    freeBytes: (folder) => freeBytesOf(folder),
    context: () => ({ minSystemBytes: 128 * MB, minGamesBytes: 64 * MB }),
    work
  }
  return rig
}

/** The commands the helper and the app run. Each one is named here; anything else fails the test. */
function commands(rig: Rig): CommandRunner {
  return async (file, args, opts) => {
    const name = file.split('/').pop()!
    rig.calls.push(`${name} ${args.join(' ')}`)
    const ok = { stdout: '', stderr: '' }
    switch (name) {
      case 'lsblk':
        // Nothing is mounted by the OS: the mounts are folders that the test keeps.
        return { stdout: JSON.stringify({ blockdevices: [{ path: DRIVE_ID, type: 'disk', mountpoints: [null], children: [] }] }), stderr: '' }
      case 'findmnt': {
        // The device a folder is mounted from: the card's partition whose folder it is (or is inside).
        const target = args[args.indexOf('--target') + 1]!
        const hit = rig.current ? listCard(rig.current).partitions.find((p) => p.mountPath && (target === p.mountPath || target.startsWith(`${p.mountPath}/`))) : undefined
        if (!hit?.device) throw Object.assign(new Error('findmnt: not mounted'), { code: 1, stdout: '', stderr: '' })
        return { stdout: `${hit.device}\n`, stderr: '' }
      }
      case 'udisksctl':
      case 'partprobe':
      case 'umount':
      case 'mount':
        return ok
      case 'sfdisk': {
        // The real program, on the card's file instead of the device: the device id is the last argument.
        if (!rig.current) throw new Error('sfdisk with no card')
        if (args[args.length - 1] !== DRIVE_ID) throw new Error(`sfdisk asked for ${args[args.length - 1]}`)
        const r = spawnSync(file, [...args.slice(0, -1), rig.current.image], { input: opts.input, encoding: 'utf8' })
        if (r.status !== 0) throw Object.assign(new Error(`sfdisk: ${r.stderr}`), { code: r.status, stdout: r.stdout, stderr: r.stderr })
        return { stdout: r.stdout, stderr: r.stderr }
      }
      case 'mkfs.exfat':
        if (!rig.current) throw new Error('mkfs with no card')
        formatPartition(rig.world, rig.current, args[1]!)
        return ok
      default:
        throw Object.assign(new Error(`whole-chain: command not replaced: ${name}`), { code: 127, stdout: '', stderr: '' })
    }
  }
}

/** Starts the app's controller from the saved state on disk, as a new app run does. */
async function openApp(rig: Rig) {
  const { saved, damaged } = await readSaved(join(rig.dataDir, 'new-cards.json'))
  return createNewCards(rig.host, saved, damaged)
}

const readRange = (file: string, offset: number, length: number): Buffer => {
  const fd = openSync(file, 'r')
  try {
    const b = Buffer.alloc(length)
    let done = 0
    while (done < length) done += readSync(fd, b, done, length - done, offset + done)
    return b
  } finally {
    closeSync(fd)
  }
}

const sizeOf = (rel: string) => GAMES.find((g) => g.path === rel)?.bytes ?? THEME_BYTES[rel]!

/** Relative path and SHA-256 of every file under a folder (sorted). */
const treeHashes = (root: string) => walkFiles(root).map((rel) => `${rel} ${sha(readFileSync(join(root, rel)))}`)

type Stage = 'copy' | 'system' | 'look' | 'games'
/** What the run does on top of the plain chain. */
interface Plan {
  /** The app is closed and opened again after each step (a new controller from the saved steps). */
  restartEachStep: boolean
  /** Each listed long stage is stopped once, while it shows progress, and then gone on with. */
  stopIn: Stage[]
  /** The system card is pulled out while it is being written, then put back and written again. */
  pullSystemWrite: boolean
}

const STAGE: Record<Stage, { step: string; progress: string }> = {
  copy: { step: 'old-card', progress: 'reading' },
  system: { step: 'system-card', progress: 'writing' },
  look: { step: 'system-card', progress: 'look' },
  games: { step: 'games-card', progress: 'writing' }
}

/**
 * Runs the whole chain once. Every step's page is checked; the old card and the result are checked at the end.
 * A stop or a pull is armed for one stage; it fires once the stage shows progress, then the step is gone on with.
 */
async function runChain(world: World, plan: Plan, label: string): Promise<void> {
  const rig = makeRig(world)
  let app = await openApp(rig)
  const lines = (v: { page: unknown }) => (v.page as { lines: string[] }).lines.join(' | ')
  const buttonOf = (v: { page: unknown }) => (v.page as { button: { id: string } | null }).button?.id ?? null
  const stepOf = (v: { page: unknown }) => (v.page as { step: string }).step
  const log = (what: string, v: { page: unknown; notice: unknown }) => {
    if (process.env.WHOLE_CHAIN_LOG) console.log(`CHAIN ${label} ${what}: ${lines(v)} [button ${buttonOf(v)}] notice=${JSON.stringify(v.notice)}`)
  }
  const after = async (what: string, ev: WindowEvent) => {
    const v = await app.event(ev)
    log(what, v)
    if (plan.restartEachStep) app = await openApp(rig)
    return v
  }

  // Stops and pulls: armed for one stage, fired from the poll once that stage shows progress.
  let armed: Stage | null = null
  let fired: Stage[] = []
  let pullArmed = plan.pullSystemWrite
  let pulled = false
  const poll = setInterval(() => {
    const v = app.view()
    const p = v.progress
    if (armed && stepOf(v) === STAGE[armed].step && p && p.stage === STAGE[armed].progress && p.done > 0) {
      const stage = armed
      armed = null
      fired.push(stage)
      void app.event({ type: 'stop' })
    }
    if (pullArmed && stepOf(v) === 'system-card' && p && p.stage === 'writing' && p.done > 0) {
      pullArmed = false
      pulled = true
      rig.current = null
    }
  }, 2)

  try {
    // 1. The old card is copied, and the copy is checked.
    rig.current = world.old
    armed = plan.stopIn.includes('copy') ? 'copy' : null
    await after('old seen', { type: 'check-card', driveId: DRIVE_ID })
    if (armed === 'copy') {
      await after('old copy (stopped)', { type: 'start' })
      expect(fired).toEqual(['copy'])
      expect(buttonOf(app.view())).toBe('start')
      rig.current = world.old
      await after('old seen again', { type: 'check-card', driveId: DRIVE_ID })
    }
    await after('old copy', { type: 'start' })
    expect(buttonOf(app.view())).toBe('next')
    expect(readdirSync(rig.copiesDir).filter((f) => f.endsWith('.img'))).toHaveLength(1)
    await after('old go on', { type: 'next' })

    // 2. The old card put in for the system step: refused, and not one byte of it changes.
    await after('system: old card in', (rig.current = world.old, { type: 'check-card', driveId: DRIVE_ID }))
    expect(lines(app.view())).toMatch(/your old card/)
    expect(shaFile(world.old.image)).toBe(world.oldBytesBefore)

    // 3. A new card for the system: erased (ERASE typed), written, its look copied, ejected.
    rig.current = world.sys
    await after('system: new card in', { type: 'check-card', driveId: DRIVE_ID })
    const writeSystem = async () => {
      await after('system: typed', { type: 'type-erase', text: 'ERASE' })
      await after('system: start', { type: 'start' })
    }
    await writeSystem()
    if (pulled) {
      // The card was pulled during the write: nothing is called ready, and the card is put back and written again.
      expect(buttonOf(app.view())).not.toBe('next')
      rig.current = world.sys
      await after('system: put back', { type: 'check-card', driveId: DRIVE_ID })
      await writeSystem()
    }
    if (armed === 'system' || fired.includes('system')) {
      // (the stop was armed for the write)
    }
    if (plan.stopIn.includes('system') && !fired.includes('system')) armed = 'system'
    if (armed === 'system') {
      await after('system: go on (stopped)', { type: 'start' })
      expect(fired).toContain('system')
    }
    if (plan.stopIn.includes('look') && !fired.includes('look')) armed = 'look'
    expect(buttonOf(app.view())).toBe('next')
    expect(stepOf(app.view())).toBe('system-card')
    await after('system: go on', { type: 'next' })

    // 4. The system card put in for the games step: refused, and nothing is written to it.
    const sysBefore = shaFile(world.sys.image.replace(/\.img$/, '.img')) && readRange(world.sys.image, 0, 2048 * 512 + 100 * MB)
    rig.current = world.sys
    await after('games: system card in', { type: 'check-card', driveId: DRIVE_ID })
    expect(lines(app.view())).toMatch(/system card we just made/)
    expect(sha(readRange(world.sys.image, 0, 2048 * 512 + 100 * MB))).toBe(sha(sysBefore))

    // 5. The second new card: formatted, filled from the copy, read back, ejected.
    rig.current = world.games
    await after('games: new card in', { type: 'check-card', driveId: DRIVE_ID })
    await after('games: typed', { type: 'type-erase', text: 'ERASE' })
    if (plan.stopIn.includes('games') && !fired.includes('games')) armed = 'games'
    await after('games: start', { type: 'start' })
    if (fired.includes('games')) {
      expect(buttonOf(app.view())).toBe('start')
      rig.current = world.games
      await after('games: check again', { type: 'check-card', driveId: DRIVE_ID })
      await after('games: typed again', { type: 'type-erase', text: 'ERASE' })
      await after('games: go on again', { type: 'start' })
    }
    expect(buttonOf(app.view())).toBe('next')
    await after('games: go on', { type: 'next' })

    // 6. The end page, then Finish: the next pair starts at the first step.
    await after('end: next', { type: 'next' })
    expect(stepOf(app.view())).toBe('compare')
    await after('end: finish', { type: 'finish' })
    expect(stepOf(app.view())).toBe('old-card')
  } finally {
    clearInterval(poll)
  }

  // The stops and pulls that were asked for all happened.
  for (const stage of plan.stopIn) expect(fired, `stop in ${stage}`).toContain(stage)
  if (plan.pullSystemWrite) expect(pulled).toBe(true)

  // Checks on the result. The old card is byte for byte as it was.
  expect(shaFile(world.old.image)).toBe(world.oldBytesBefore)
  const oldParts = readMbr(world.old.image)
  const sysParts = readMbr(world.sys.image)
  const sysSize = statSync(world.sys.image).size
  expect(sysParts.map((p) => p.type)).toEqual([0x0c, 0x83, 0x07])
  // The boot and root parts are the old ones, byte for byte.
  for (const i of [0, 1]) {
    expect(sysParts[i]!.sectors).toBe(oldParts[i]!.sectors)
    const a = readRange(world.old.image, oldParts[i]!.start * 512, oldParts[i]!.sectors * 512)
    const b = readRange(world.sys.image, sysParts[i]!.start * 512, sysParts[i]!.sectors * 512)
    expect(sha(b)).toBe(sha(a))
  }
  // The last part fills the card.
  const last = sysParts[2]!
  expect((last.start + last.sectors) * 512).toBe(sysSize)
  expect(probe(world.sys.image, last.start * 512).type).toBe('exfat')
  // The boot folder on the new card is the old one.
  expect(treeHashes(world.sys.boot)).toEqual(treeHashes(world.old.boot))
  // The look is on the new system card: themes, BIOS and tools.
  for (const rel of ['themes/Default/theme.cfg', 'themes/Default/bg.png', 'bios/gba_bios.bin', 'tools/fix-clock.sh']) {
    expect(existsSync(join(world.sys.games, rel)), rel).toBe(true)
    expect(sha(readFileSync(join(world.sys.games, rel))), rel).toBe(sha(patternBytes(rel.split('/').pop()!, sizeOf(rel))))
  }
  // Every game and save is on the games card, with the same bytes.
  for (const g of GAMES.filter((g) => !g.path.startsWith('tools/') && !g.path.startsWith('rk3326-studio/'))) {
    const file = join(world.games.games, g.path)
    expect(existsSync(file), g.path).toBe(true)
    expect(sha(readFileSync(file)), g.path).toBe(sha(patternBytes(g.path.split('/').pop()!, g.bytes)))
  }
}

describe.skipIf(MISSING.length > 0)('the whole chain: old card to new system card to games card', () => {
  const cases: Array<[string, Plan]> = [
    ['clean, the app closed and opened after each step', { restartEachStep: true, stopIn: [], pullSystemWrite: false }],
    ['stopped in every long stage and gone on', { restartEachStep: false, stopIn: ['copy', 'system', 'look', 'games'], pullSystemWrite: false }],
    ['the system card pulled out during its write', { restartEachStep: false, stopIn: [], pullSystemWrite: true }]
  ]
  for (const [label, plan] of cases) {
    it(label, async () => {
      const world = makeWorld('linux')
      try {
        await runChain(world, plan, label)
      } finally {
        rmSync(world.dir, { recursive: true, force: true })
      }
    }, 120_000)
  }
})
