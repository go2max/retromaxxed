#!/usr/bin/env node
// Makes a card with many small files in a temporary folder, then measures the app's reads on it:
// the quick first look (the card's name shows at once), the full overview, and the games list.
// For each one it also records how long the main process was blocked (event-loop delay), and peak memory.
// Nothing here touches a real card. The temporary folder is deleted at the end.
//
//   node scripts/measure-big-card.mjs [--games 40000] [--slow]
//
// --slow waits 3 ms before every file call (the same slow-disk stand-in the app's tests use), to imitate a slow card reader.
// RK3326_TEST_SLOW_MS sets another delay.
// Needs Node 22.18 or newer (TypeScript is read directly). Prints one JSON line with every figure.
import { mkdtemp, rm } from 'node:fs/promises'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { existsSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { register } from 'node:module'
import { spawnSync } from 'node:child_process'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')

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
register(`data:text/javascript,${encodeURIComponent(RESOLVE_TS)}`, pathToFileURL('./'))

export function argValue(name, fallback, argv = process.argv.slice(2)) {
  const at = argv.indexOf(`--${name}`)
  return at >= 0 && argv[at + 1] !== undefined ? Number(argv[at + 1]) : fallback
}

/**
 * Runs `work` and records the longest time the event loop was blocked while it ran, in milliseconds.
 * A sync loop in the work shows up here; waiting on the disk does not.
 */
export async function blockingDuring(work) {
  const delay = monitorEventLoopDelay({ resolution: 5 })
  delay.enable()
  // The first sample only sets the clock, so wait for one before the work, and one after it, so a block at either end is seen.
  await new Promise((resolve) => setTimeout(resolve, 20))
  const started = performance.now()
  let value
  let error = null
  try {
    value = await work()
  } catch (caught) {
    error = caught
  }
  const seconds = (performance.now() - started) / 1000
  await new Promise((resolve) => setTimeout(resolve, 30))
  delay.disable()
  const maxBlockMs = delay.max / 1e6
  if (error) throw error
  return { value, seconds, maxBlockMs }
}

/** A drive shaped like the app's, with one games partition mounted at `folder`. */
export function driveFor(folder) {
  return {
    id: '/measure/big-card',
    name: 'Measured card',
    size: 512_000_000_000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [
      { label: 'BOOT', filesystem: 'vfat', size: 1, mountPath: `${folder}/BOOT` },
      { label: 'EASYROMS', filesystem: 'vfat', size: 1, mountPath: `${folder}/EASYROMS` }
    ]
  }
}

/** Measures the app's reads on the card at `card`. Loads the app's modules, so the slow-disk stand-in applies when loaded first. */
export async function measure({ card, slow = false }) {
  const { scanCard } = await import('../src/core/scan.ts')
  const { readLibrary } = await import('../src/core/library.ts')
  const drive = driveFor(card)
  const rss = { peakMb: 0 }
  const sampler = setInterval(() => {
    rss.peakMb = Math.max(rss.peakMb, process.memoryUsage().rss / 1048576)
  }, 50)
  try {
    const quick = await blockingDuring(() => scanCard(drive, false, { quick: true }))
    const overview = await blockingDuring(() => scanCard(drive))
    const list = await blockingDuring(() => readLibrary(drive))
    return {
      slow,
      // The overview the window shows first: names and layout, no sizes yet.
      overview: { seconds: round(quick.seconds), maxBlockMs: round(quick.maxBlockMs), consoles: quick.value.consoles.length },
      // The full listing with sizes, which the app fills in behind the overview.
      overviewWithSizes: { seconds: round(overview.seconds), maxBlockMs: round(overview.maxBlockMs), consoles: overview.value.consoles.length },
      gamesList: { seconds: round(list.seconds), maxBlockMs: round(list.maxBlockMs), games: list.value.games.length },
      peakRssMb: Math.round(rss.peakMb),
      node: process.version
    }
  } finally {
    clearInterval(sampler)
  }
}

function round(n) {
  return Math.round(n * 100) / 100
}

/** Makes the card, measures it, and deletes it. The slow run happens in a child process, loaded with the stand-in. */
export async function runMeasure({ games = 40000, slow = false } = {}) {
  const { makeTestCard } = await import('./make-test-card.mjs')
  const base = await mkdtemp(join(tmpdir(), 'rk3326-measure-'))
  try {
    const card = join(base, 'card')
    const made = await blockingDuring(() => makeTestCard(card, { games, consoles: 60, pictures: 0, saves: 0 }))
    const figures = slow ? runSlowChild(card) : await measure({ card, slow: false })
    return { games, filesOnCard: made.value.games, make: { seconds: round(made.seconds) }, ...figures }
  } finally {
    await rm(base, { recursive: true, force: true })
  }
}

/** Runs the measurement again in a child process that has the slow-disk stand-in loaded before any app module. */
function runSlowChild(card) {
  const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--child'], {
    encoding: 'utf8',
    env: {
      ...process.env,
      RK3326_MEASURE_CARD: card,
      RK3326_TEST_SLOW_DISK: '1',
      RK3326_TEST_SLOW_MS: process.env.RK3326_TEST_SLOW_MS ?? '3',
      NODE_OPTIONS: `--import ${join(root, 'test/helpers/slow-disk/register.mjs')}`
    }
  })
  if (child.status !== 0) throw new Error(`slow run failed: ${child.stderr}`)
  return JSON.parse(child.stdout.trim().split('\n').pop())
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (!existsSync(join(root, 'src/core/scan.ts'))) throw new Error('run this from the app folder')
  if (process.argv.includes('--child')) {
    console.log(JSON.stringify(await measure({ card: process.env.RK3326_MEASURE_CARD, slow: true })))
  } else {
    const result = await runMeasure({ games: argValue('games', 40000), slow: process.argv.includes('--slow') })
    console.log(JSON.stringify(result))
  }
}
