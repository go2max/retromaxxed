#!/usr/bin/env node
// Measures the speed of the guided set-up ("Set up my new cards", issue #365) against plain tools, on CARD FILES.
// No device is opened. Each "card" is a file in a temporary folder, and the app's own helpers are given that file
// in place of a drive (the same injection the app's tests use): the copy helper, the composed write, and the games
// fill with its read-back. The plain tools do the same work on the same files: dd with fsync, cp, sync and sha256sum.
//
//   node scripts/measure-set-up.mjs [--part copy|system|games|all] [--card-mb N] [--slow] [--dir FOLDER]
//
// Parts (run one after the other, each file removed before the next):
//   copy    the old card is copied into one file and read back      app: copy helper      plain: dd, sync, sha256sum
//   system  the copy's system part is written to a new card         app: composed write   plain: dd, sync, cmp
//   games   5,000 small and 20 large files are filled onto a card   app: fill + checkFilled plain: cp -r, sync, sha256sum
//
// --card-mb sets the size of the old card and of each new card (default 2048 MB; 1280 MB with --slow, because the app needs the system part plus 1 GB on the card).
// --slow makes the simulated card slow: writes into the card folder are limited to 20 MB/s, and each write under
//   64 KB waits 3 ms more. This is done with an LD_PRELOAD wrapper that this script compiles with gcc (Linux only),
//   so it reaches the app and the plain tools alike. Reads are not limited. The app is not changed.
// The work folder (fixtures, copies, card files) is deleted at the end. Progress goes to stderr; the last stdout line is JSON.
//
// Caveats, also written in docs/maintainers/work-log/365-speed.md:
//   - It is a file on this computer's disk, not a card. Real cards are slower and differ between makers.
//   - The page cache is dropped (sync; drop_caches) before each timed step where the system allows it.
//   - The games part of the old card is an exFAT volume the app reads, but this computer cannot mount exFAT, so the
//     plain tools copy an equal folder of files. The app's timing includes reading that exFAT partition; the plain one does not.
//   - Setup (making the fixtures) is not timed. Eject, macOS permission prompts and Spotlight are not measured here.
//
// Needs Node 22.7 or newer (the measurement runs with --experimental-transform-types), mkfs.vfat, mkfs.ext4, sha256sum, dd,
// cp, cmp, find, sort, and for --slow also gcc on Linux. The exFAT volume builder is imported from test/exfat-image.ts.
import { spawnSync, execFileSync } from 'node:child_process'
import { chownSync, closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, truncateSync, writeFileSync, writeSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { randomFillSync } from 'node:crypto'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const SELF = fileURLToPath(import.meta.url)
const MB = 1024 * 1024
const CLUSTER = 4096
const SMALL_COUNT = 5000
const SMALL_BYTES = 4096
const LARGE_COUNT = 20
const FILL_MARGIN = 256 * MB
const BOOT_START = 2048

// The C wrapper. It intercepts the write calls of this process and of the tools it starts, and limits the ones into the card folder.
const PRELOAD_C = `
#define _GNU_SOURCE
#include <dlfcn.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/types.h>
#include <sys/uio.h>
#include <time.h>
#include <unistd.h>
static const char *prefix; static double mbps = 20.0; static double small_ms = 3.0; static int ready;
static void setup(void) {
  if (ready) return;
  ready = 1;
  prefix = getenv("SLOW_CARD_PREFIX");
  if (getenv("SLOW_MBPS")) mbps = atof(getenv("SLOW_MBPS"));
  if (getenv("SLOW_SMALL_MS")) small_ms = atof(getenv("SLOW_SMALL_MS"));
}
static int on_card(int fd) {
  char link[64], path[4096]; ssize_t n;
  if (!prefix || !*prefix) return 0;
  snprintf(link, sizeof link, "/proc/self/fd/%d", fd);
  n = readlink(link, path, sizeof path - 1);
  if (n <= 0) return 0;
  path[n] = 0;
  return strncmp(path, prefix, strlen(prefix)) == 0;
}
static void pause_for(size_t n) {
  double s = (double)n / (mbps * 1048576.0); struct timespec ts;
  if (n < 65536) s += small_ms / 1000.0;
  ts.tv_sec = (time_t)s; ts.tv_nsec = (long)((s - (double)ts.tv_sec) * 1e9);
  nanosleep(&ts, NULL);
}
ssize_t write(int fd, const void *b, size_t n) {
  static ssize_t (*real)(int, const void *, size_t);
  ssize_t r;
  if (!real) real = (ssize_t (*)(int, const void *, size_t))dlsym(RTLD_NEXT, "write");
  setup(); r = real(fd, b, n); if (r > 0 && on_card(fd)) pause_for((size_t)r); return r;
}
ssize_t pwrite(int fd, const void *b, size_t n, off_t o) {
  static ssize_t (*real)(int, const void *, size_t, off_t);
  ssize_t r;
  if (!real) real = (ssize_t (*)(int, const void *, size_t, off_t))dlsym(RTLD_NEXT, "pwrite");
  setup(); r = real(fd, b, n, o); if (r > 0 && on_card(fd)) pause_for((size_t)r); return r;
}
ssize_t pwrite64(int fd, const void *b, size_t n, off_t o) {
  static ssize_t (*real)(int, const void *, size_t, off_t);
  ssize_t r;
  if (!real) real = (ssize_t (*)(int, const void *, size_t, off_t))dlsym(RTLD_NEXT, "pwrite64");
  setup(); r = real(fd, b, n, o); if (r > 0 && on_card(fd)) pause_for((size_t)r); return r;
}
ssize_t writev(int fd, const struct iovec *iov, int cnt) {
  static ssize_t (*real)(int, const struct iovec *, int);
  if (!real) real = (ssize_t (*)(int, const struct iovec *, int))dlsym(RTLD_NEXT, "writev");
  ssize_t r; setup(); r = real(fd, iov, cnt); if (r > 0 && on_card(fd)) pause_for((size_t)r); return r;
}
/* cp copies with copy_file_range, which the writes above do not see. */
ssize_t copy_file_range(int fd_in, off_t *off_in, int fd_out, off_t *off_out, size_t len, unsigned int flags) {
  static ssize_t (*real)(int, off_t *, int, off_t *, size_t, unsigned int);
  if (!real) real = (ssize_t (*)(int, off_t *, int, off_t *, size_t, unsigned int))dlsym(RTLD_NEXT, "copy_file_range");
  ssize_t r; setup(); r = real(fd_in, off_in, fd_out, off_out, len, flags); if (r > 0 && on_card(fd_out)) pause_for((size_t)r); return r;
}
ssize_t pwritev(int fd, const struct iovec *iov, int cnt, off_t o) {
  static ssize_t (*real)(int, const struct iovec *, int, off_t);
  if (!real) real = (ssize_t (*)(int, const struct iovec *, int, off_t))dlsym(RTLD_NEXT, "pwritev");
  ssize_t r; setup(); r = real(fd, iov, cnt, o); if (r > 0 && on_card(fd)) pause_for((size_t)r); return r;
}
`

// Lets the TypeScript sources import each other without file extensions, as the app's build does.
const RESOLVE_TS = `
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
export async function resolve(specifier, context, next) {
  if (specifier.endsWith('.json') && context.parentURL) {
    return { url: new URL(specifier, context.parentURL).href, format: 'json', shortCircuit: true, importAttributes: { type: 'json' } }
  }
  if ((specifier.startsWith('.') || specifier.startsWith('/')) && !/\\.[cm]?[jt]s$|\\.json$/.test(specifier) && context.parentURL) {
    for (const suffix of ['.ts', '/index.ts']) {
      const url = new URL(specifier + suffix, context.parentURL)
      if (url.protocol === 'file:' && existsSync(fileURLToPath(url))) return next(url.href, context)
    }
  }
  return next(specifier, context)
}
`

function parseArgs(argv) {
  const get = (name) => {
    const at = argv.indexOf(`--${name}`)
    return at >= 0 ? argv[at + 1] : undefined
  }
  const slow = argv.includes('--slow')
  const part = get('part') ?? 'all'
  if (!['copy', 'system', 'games', 'all'].includes(part)) throw new Error(`--part must be copy, system, games or all, not ${part}`)
  const cardMb = Number(get('card-mb') ?? (slow ? 1280 : 2048))
  // The app's own rule: a new card holds the system part and at least 1 GB more (system-part.ts planTarget).
  if (!Number.isInteger(cardMb) || cardMb < 1200) throw new Error('--card-mb must be a whole number of at least 1200 (the app needs the system part plus 1 GB)')
  return { part, slow, cardMb, dir: get('dir') ?? null }
}

const q = (p) => `'${String(p).replace(/'/g, "'\\''")}'`
const log = (...a) => process.stderr.write(`[set-up speed] ${a.join(' ')}\n`)
const round = (n) => Math.round(n * 100) / 100

/** Parent: makes the work folder, compiles the wrapper for --slow, runs the measurement in a child, prints the table. */
function parent() {
  const opts = parseArgs(process.argv.slice(2))
  const base = opts.dir ?? tmpdir()
  mkdirSync(base, { recursive: true })
  const work = mkdtempSync(join(base, 'rk3326-set-up-speed-'))
  try {
    const env = { ...process.env, MEASURE_SET_UP_CHILD: '1', MEASURE_SET_UP_DIR: work, MEASURE_SET_UP_OPTS: JSON.stringify(opts) }
    if (opts.slow) {
      if (process.platform !== 'linux') throw new Error('--slow needs Linux (the wrapper is an LD_PRELOAD library)')
      const src = join(work, 'slow-card.c')
      const so = join(work, 'slow-card.so')
      writeFileSync(src, PRELOAD_C)
      execFileSync('gcc', ['-shared', '-fPIC', '-O2', '-o', so, src, '-ldl'], { stdio: 'inherit' })
      env.LD_PRELOAD = so
      env.SLOW_CARD_PREFIX = join(work, 'cards') + '/'
      env.SLOW_MBPS = '20'
      env.SLOW_SMALL_MS = '3'
    }
    // Transform types, not only strip them: some app modules use TypeScript parameter properties.
    const child = spawnSync(process.execPath, ['--experimental-transform-types', SELF], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 64 * MB })
    if (child.status !== 0) throw new Error(`the measurement failed (exit ${child.status})`)
    const last = child.stdout.trim().split('\n').pop()
    const out = JSON.parse(last)
    printTable(out)
    process.stdout.write(`${last}\n`)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

function printTable(out) {
  const head = out.mode === 'slow' ? `slow card: writes limited to 20 MB/s, 3 ms per write under 64 KB (${out.cardMb} MB cards)` : `fast card file on this disk (${out.cardMb} MB cards)`
  process.stderr.write(`\n${head}\n\n| Step | App (s) | Plain (s) | App ÷ plain | App MB/s | Plain MB/s |\n| --- | ---: | ---: | ---: | ---: | ---: |\n`)
  for (const p of out.parts) {
    process.stderr.write(`| ${p.label} | ${p.app.seconds} | ${p.plain.seconds} | ${p.ratio} | ${p.app.mbps} | ${p.plain.mbps} |\n`)
  }
  process.stderr.write(`\ncache dropped before each step: ${out.cacheDropped ? 'yes' : 'no'}\n`)
}

/** The layout of an old card of this size, and the new cards of the same size. */
export function layoutFor(cardBytes) {
  const small = cardBytes < 1536 * MB
  const bootMb = small ? 16 : 32
  const rootMb = small ? 64 : 256
  const rootStart = BOOT_START + (bootMb * MB) / 512
  const gamesStart = rootStart + (rootMb * MB) / 512
  const systemBytes = gamesStart * 512
  const gamesBytes = cardBytes - systemBytes
  const budget = gamesBytes - FILL_MARGIN - 64 * MB
  const largeBytes = Math.floor((budget * 0.9) / LARGE_COUNT / CLUSTER) * CLUSTER
  return { bootMb, rootMb, bootStart: BOOT_START, rootStart, gamesStart, systemBytes, gamesBytes, cardBytes, largeBytes }
}

/** The games files: names and sizes. The same list is written to the exFAT volume and to the folder the plain tools copy. */
export function gamesFiles(L) {
  const files = []
  for (let i = 0; i < SMALL_COUNT; i++) files.push({ path: `gb/small-${String(i).padStart(4, '0')}.gb`, bytes: SMALL_BYTES })
  for (let j = 0; j < LARGE_COUNT; j++) files.push({ path: `gba/large-${String(j).padStart(2, '0')}.gba`, bytes: L.largeBytes })
  return files
}

async function child() {
  const opts = JSON.parse(process.env.MEASURE_SET_UP_OPTS)
  const work = process.env.MEASURE_SET_UP_DIR
  const { register } = await import('node:module')
  register(`data:text/javascript,${encodeURIComponent(RESOLVE_TS)}`, pathToFileURL('./'))

  const { copyCard } = await import('../src/core/flash/copy-card.ts')
  const { runCopyHelper, writeCopyJob } = await import('../src/core/flash/copy-helper.ts')
  const { prepareComposedFields, writeComposedJob } = await import('../src/core/flash/compose.ts')
  const { runComposedHelper } = await import('../src/core/flash/compose-helper.ts')
  const { createJobFolder, jobPaths } = await import('../src/core/flash/job.ts')
  const { planFillFromCopy, runFill, checkFilled } = await import('../src/core/fill-card.ts')
  const { buildVolume } = await import('../test/exfat-image.ts')

  const cards = join(work, 'cards')
  const copies = join(work, 'copies')
  const fixtures = join(work, 'fixtures')
  for (const d of [cards, copies, fixtures]) mkdirSync(d, { recursive: true })
  const cardBytes = opts.cardMb * MB
  const L = layoutFor(cardBytes)
  const files = gamesFiles(L)
  const dataBytes = files.reduce((a, f) => a + f.bytes, 0)
  const partitionsOld = [
    { filesystem: 'FAT', label: 'BOOT', mountPath: null, size: L.bootMb * MB },
    { filesystem: 'ext4', label: 'rootfs', mountPath: null, size: L.rootMb * MB },
    { filesystem: 'exFAT', label: 'OLDGAMES', mountPath: null, size: L.gamesBytes }
  ]
  const isRoot = typeof process.getuid === 'function' && process.getuid() === 0
  const forHelper = (p) => { if (isRoot) chownSync(p, 65534, 65534); return p }

  // ---- fixtures (not timed): the old card, its copy, and the folder of the same games for the plain tools ----
  log(`making the old card, ${opts.cardMb} MB (fixture, not timed)`)
  const oldCard = join(fixtures, 'old-card.img')
  buildOldCard(oldCard, L, files, { buildVolume, fixtures })
  const fixtureCopy = await copyCard({ openCard: () => openRead(oldCard), cardBytes, partitions: partitionsOld, destFolder: copies, baseName: 'fixture', block: 4 * MB })
  if (fixtureCopy.status !== 'done') throw new Error(`the fixture copy failed: ${fixtureCopy.status}`)
  const fixtureCopyPath = fixtureCopy.path
  const tree = join(fixtures, 'tree')
  makeTree(tree, files)

  const results = []
  const want = (p) => opts.part === 'all' || opts.part === p
  let dropped = true

  const dropCaches = () => {
    const r = spawnSync('sh', ['-c', 'sync; echo 3 > /proc/sys/vm/drop_caches'], { stdio: 'ignore' })
    if (r.status !== 0) dropped = false
  }
  const shell = (cmd) => {
    const r = spawnSync('sh', ['-c', cmd], { encoding: 'utf8', maxBuffer: 64 * MB })
    if (r.status !== 0) throw new Error(`${cmd.slice(0, 120)}: ${r.stderr}`)
    return r.stdout
  }
  const mkEmpty = (path, bytes) => {
    rmSync(path, { force: true })
    closeSync(openSync(path, 'w'))
    truncateSync(path, bytes)
  }
  const sec = async (fn) => {
    const t = performance.now()
    const value = await fn()
    return { value, seconds: round((performance.now() - t) / 1000) }
  }
  const mbps = (bytes, seconds) => round(bytes / MB / seconds)
  const finish = (label, bytes, app, plain, phases = null) => {
    const row = {
      label,
      bytes,
      phases,
      app: { seconds: app.seconds, mbps: mbps(bytes, app.seconds) },
      plain: { seconds: plain.seconds, mbps: mbps(bytes, plain.seconds) },
      ratio: round(app.seconds / plain.seconds)
    }
    results.push(row)
    log(`${label}: app ${row.app.seconds} s, plain ${row.plain.seconds} s, ratio ${row.ratio}`)
  }

  // ---- part 1: copy the old card into one file, read back ----
  if (want('copy')) {
    const dest = join(copies, 'app')
    mkdirSync(dest, { recursive: true })
    const plainDir = join(copies, 'plain')
    mkdirSync(plainDir, { recursive: true })
    const device = { id: '/dev/sdb', name: 'Old card', size: cardBytes, bus: 'usb', removable: true, system: false, partitions: partitionsOld }
    dropCaches()
    const job = await writeCopyJob(forHelper(await createJobFolder(work)), { targetId: device.id, targetName: device.name, expectedSize: cardBytes, partitions: partitionsOld, destFolder: dest, baseName: 'old-card', gapsAllowed: false, token: 'a'.repeat(64) }, 'linux')
    const app = await sec(async () => {
      const code = await runCopyHelper([job], {
        platform: 'linux',
        flashingEnabled: true,
        listDrives: async () => [device],
        runner: async () => ({ stdout: '', stderr: '' }),
        openDevice: async () => (await openRead(oldCard)),
        pollMs: 5
      })
      if (code !== 0) throw new Error(`the copy helper exited ${code}`)
      const r = JSON.parse(readFileSync(jobPaths(dirname(job)).result, 'utf8'))
      if (r.status !== 'done') throw new Error(`the copy helper said ${r.status}`)
      return r
    })
    // The copy the app made is removed before the plain copy starts, so the two never share the disk's room.
    rmSync(app.value.path, { force: true })
    if (app.value.recordPath) rmSync(app.value.recordPath, { force: true })
    dropCaches()
    const plain = await sec(async () => {
      const out = shell(`dd if=${q(oldCard)} of=${q(join(plainDir, 'old-card.img'))} bs=4M conv=fsync status=none && sync && sha256sum ${q(oldCard)} ${q(join(plainDir, 'old-card.img'))}`)
      const sums = out.trim().split('\n').map((l) => l.split(/\s+/)[0])
      if (sums.length !== 2 || sums[0] !== sums[1]) throw new Error('plain copy does not match the card')
      return sums
    })
    finish('Copy the old card (read back)', cardBytes, app, plain)
    rmSync(join(plainDir, 'old-card.img'), { force: true })
    rmSync(dest, { recursive: true, force: true })
    rmSync(plainDir, { recursive: true, force: true })
  }

  // ---- part 2: the system part into a new card, one composed write, read back ----
  if (want('system')) {
    // The new card is a little bigger than the old one: the app treats a card of the same size as possibly the old card.
    const newBytes = cardBytes + 16 * MB
    const newApp = join(cards, 'new-app.img')
    mkEmpty(newApp, newBytes)
    const drive = { id: '/dev/sdc', name: 'New card', size: newBytes, bus: 'usb', removable: true, system: false, partitions: [] }
    dropCaches()
    const phases = {}
    const app = await sec(async () => {
      const t0 = performance.now()
      const fields = await prepareComposedFields({ copyPath: fixtureCopyPath, copySize: cardBytes, targetId: drive.id, targetName: drive.name, expectedSize: newBytes, partitions: [], sourceCard: { id: '/dev/sdd', size: cardBytes, partitions: partitionsOld }, minCardBytes: 0, verify: true })
      phases.prepare = round((performance.now() - t0) / 1000)
      const t1 = performance.now()
      const folder = forHelper(await createJobFolder(work))
      const job = await writeComposedJob(folder, fields, 'linux')
      const code = await runComposedHelper([job], {
        platform: 'linux',
        flashingEnabled: true,
        listDrives: async () => [drive],
        runner: async () => ({ stdout: '', stderr: '' }),
        openDevice: async (_id, purpose) => openRW(newApp, purpose),
        pollMs: 5
      })
      const r = JSON.parse(readFileSync(jobPaths(folder).result, 'utf8'))
      phases.helper = round((performance.now() - t1) / 1000)
      if (code !== 0 || r.status !== 'done' || r.checked !== true) throw new Error(`the composed write said ${r.status} (exit ${code}): ${JSON.stringify(r).slice(0, 400)}`)
      return r
    })
    rmSync(newApp, { force: true })
    dropCaches()
    const newPlain = join(cards, 'new-plain.img')
    mkEmpty(newPlain, newBytes)
    const plain = await sec(async () => {
      shell(`dd if=${q(fixtureCopyPath)} of=${q(newPlain)} bs=1M count=${Math.ceil(L.systemBytes / MB)} conv=fsync,notrunc status=none && sync && cmp -n ${L.systemBytes} ${q(fixtureCopyPath)} ${q(newPlain)}`)
      return true
    })
    rmSync(newPlain, { force: true })
    finish('Write the system card (one write, read back)', L.systemBytes, app, plain, phases)
  }

  // ---- part 3: the games: 5,000 small and 20 large files onto a card folder, read back ----
  if (want('games')) {
    const gamesApp = join(cards, 'games-app')
    rmSync(gamesApp, { recursive: true, force: true })
    mkdirSync(gamesApp, { recursive: true })
    dropCaches()
    const app = await sec(() => fillFromCopy(fixtureCopyPath, gamesApp, { planFillFromCopy, runFill, checkFilled }))
    if (app.value.failed) throw new Error(`the fill did not finish: ${app.value.failed}`)
    const gamesPhases = app.value.phases
    rmSync(gamesApp, { recursive: true, force: true })
    const gamesPlain = join(cards, 'games-plain')
    rmSync(gamesPlain, { recursive: true, force: true })
    mkdirSync(gamesPlain, { recursive: true })
    dropCaches()
    const plain = await sec(async () => {
      const sums = join(work, 'sums')
      mkdirSync(sums, { recursive: true })
      shell(`cp -r ${q(tree)}/. ${q(gamesPlain)}/ && sync`)
      const list = (dir, out) => `(cd ${q(dir)} && find . -type f -exec sha256sum {} + | sort -k2) > ${q(out)}`
      shell(`${list(tree, join(sums, 'src.txt'))} && ${list(gamesPlain, join(sums, 'dst.txt'))} && cmp ${q(join(sums, 'src.txt'))} ${q(join(sums, 'dst.txt'))}`)
      return true
    })
    rmSync(gamesPlain, { recursive: true, force: true })
    finish(`Fill the games card (${SMALL_COUNT} small, ${LARGE_COUNT} large, read back)`, dataBytes, app, plain, gamesPhases)

    // The same copy with a sync of every file (sync -d, 200 files a call), then the checksum run: closer to the app's
    // per-file sync, without its temporary names and renames. Shows how much of the gap is the per-file sync.
    const gamesSynced = join(cards, 'games-synced')
    rmSync(gamesSynced, { recursive: true, force: true })
    mkdirSync(gamesSynced, { recursive: true })
    dropCaches()
    const synced = await sec(async () => {
      const sums = join(work, 'sums')
      mkdirSync(sums, { recursive: true })
      const list = (dir, out) => `(cd ${q(dir)} && find . -type f -exec sha256sum {} + | sort -k2) > ${q(out)}`
      shell(`cp -r ${q(tree)}/. ${q(gamesSynced)}/ && cd ${q(gamesSynced)} && find . -type f -print0 | xargs -0 -n 200 sync -d && cd / && ${list(gamesSynced, join(sums, 'dst2.txt'))} && ${list(tree, join(sums, 'src2.txt'))} && cmp ${q(join(sums, 'src2.txt'))} ${q(join(sums, 'dst2.txt'))}`)
      return true
    })
    rmSync(gamesSynced, { recursive: true, force: true })
    const careful = synced
    results.push({ label: 'Plain, cp then sync of each file, then checksum', bytes: dataBytes, app: { seconds: app.seconds, mbps: mbps(dataBytes, app.seconds) }, plain: { seconds: careful.seconds, mbps: mbps(dataBytes, careful.seconds) }, ratio: round(app.seconds / careful.seconds), phases: null })
    log(`games, cp with a sync of each file: app ${app.seconds} s, plain ${careful.seconds} s, ratio ${round(app.seconds / careful.seconds)}`)
  }

  rmSync(join(work, 'copies'), { recursive: true, force: true })
  process.stdout.write(`${JSON.stringify({ mode: opts.slow ? 'slow' : 'fast', cardMb: opts.cardMb, dataBytes, cacheDropped: dropped, parts: results.map((r) => ({ ...r, label: r.label })), node: process.version, date: new Date().toISOString() })}\n`)
}

/** The app's fill from a copy file (the same calls as copyGamesTo in src/main/new-cards.ts), then the read-back. */
async function fillFromCopy(copyFile, mount, api) {
  const phases = {}
  const clock = async (name, fn) => {
    const t = performance.now()
    try {
      return await fn()
    } finally {
      phases[name] = round((performance.now() - t) / 1000)
    }
  }
  const plan = await clock('plan', () => api.planFillFromCopy(copyFile, mount))
  try {
    if (plan.refusal) return { failed: plan.refusal }
    const selected = plan.sections.map((s) => s.key)
    const ac = new AbortController()
    let copied = 0
    for (const part of ['saves', 'rest']) {
      const run = await clock(part, () => api.runFill(plan, { selected, part, signal: ac.signal }))
      if (run.outcome.status !== 'done') return { failed: run.outcome.reason ?? run.outcome.status }
      copied += run.outcome.copied
    }
    const check = await clock('check', () => api.checkFilled(mount, { expected: plan.jobs.map((j) => j.rel), signal: ac.signal }))
    const bad = check.rows.filter((r) => r.status !== 'fine')
    if (bad.length > 0) return { failed: `${bad.length} files did not read back` }
    return { copied, rows: check.rows.length, phases }
  } finally {
    await plan.closeSource?.()
  }
}

async function openRead(path) {
  const h = await open(path, 'r')
  return { read: (b, o, l, p) => h.read(b, o, l, p), close: () => h.close() }
}

function openRW(path, purpose) {
  return open(path, purpose === 'write' ? 'r+' : 'r')
}

/** An old card: a FAT boot, an ext4 root, and an exFAT games volume, in an MBR. Written into one sparse file. */
function buildOldCard(path, L, files, { buildVolume, fixtures }) {
  const boot = join(fixtures, 'boot.img')
  execFileSync('mkfs.vfat', ['-C', '-n', 'BOOT', boot, String(L.bootMb * 1024)], { stdio: 'ignore' })
  const rootDir = join(fixtures, 'rootfs')
  mkdirSync(join(rootDir, 'etc'), { recursive: true })
  writeFileSync(join(rootDir, 'etc', 'hostname'), 'rk3326\n')
  const root = join(fixtures, 'root.img')
  execFileSync('mkfs.ext4', ['-q', '-F', '-d', rootDir, root, `${L.rootMb}M`], { stdio: 'ignore' })
  // Each cluster costs its 4 KB and 4 bytes of FAT, so the count leaves room for both, and the volume fits its partition.
  const built = buildVolume({ files: files.map((f) => ({ path: f.path, bytes: f.bytes })), clusterCount: Math.floor(L.gamesBytes / (CLUSTER + 4)) - 64 })
  if (built.bytes.length > L.gamesBytes) throw new Error('the games volume does not fit its partition')
  closeSync(openSync(path, 'w'))
  truncateSync(path, L.cardBytes)
  const table = Buffer.alloc(512)
  for (let i = 0; i < 440; i++) table[i] = (i * 29 + 5) & 0xff
  table.writeUInt32LE(0x5a3c9e21, 440)
  const gamesSectors = built.bytes.length / 512
  const slots = [
    [0x80, 0x0c, L.bootStart, (L.bootMb * MB) / 512],
    [0x00, 0x83, L.rootStart, (L.rootMb * MB) / 512],
    [0x00, 0x07, L.gamesStart, gamesSectors]
  ]
  slots.forEach(([flag, type, start, count], i) => {
    const at = 446 + i * 16
    table[at] = flag
    table[at + 4] = type
    table.writeUInt32LE(start, at + 8)
    table.writeUInt32LE(count, at + 12)
  })
  table[510] = 0x55
  table[511] = 0xaa
  const fd = openSync(path, 'r+')
  writeSync(fd, table, 0, 512, 0)
  for (const [file, start] of [[boot, L.bootStart], [root, L.rootStart]]) {
    const bytes = readFileSync(file)
    writeSync(fd, bytes, 0, bytes.length, start * 512)
  }
  writeSync(fd, built.bytes, 0, built.bytes.length, L.gamesStart * 512)
  closeSync(fd)
  rmSync(boot, { force: true })
  rmSync(root, { force: true })
  rmSync(rootDir, { recursive: true, force: true })
}

/** The games folder for the plain tools: the same names and sizes, with random bytes. */
function makeTree(dir, files) {
  const buf = Buffer.alloc(4 * MB)
  for (const f of files) {
    const full = join(dir, f.path)
    mkdirSync(dirname(full), { recursive: true })
    const fd = openSync(full, 'w')
    let left = f.bytes
    while (left > 0) {
      const n = Math.min(left, buf.length)
      randomFillSync(buf, 0, n)
      writeSync(fd, buf, 0, n)
      left -= n
    }
    closeSync(fd)
  }
}

if (process.env.MEASURE_SET_UP_CHILD === '1') {
  await child()
} else {
  parent()
}
