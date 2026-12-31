#!/usr/bin/env node
// Makes a sample card with 2,000 made-up games in a temporary folder, then times the app's games-list read twice:
// the first read and the second. Each read is split into walking folders, opening files (game lists and playlists),
// and the rest. Prints one JSON line. Nothing here touches a real card; the temporary folder is deleted at the end.
//
//   node scripts/measure-open.mjs [--games 2000]
//
// Needs Node 22.18 or newer (TypeScript is read directly). For a run in GitHub's Mac check, see .github/workflows/mac-disk.yml.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir, cpus, arch, platform, release } from 'node:os'
import { join } from 'node:path'
import { argValue, driveFor } from './measure-big-card.mjs'
import { makeTestCard } from './make-test-card.mjs'

const round = (n) => Math.round(n * 100) / 100

/** One games-list read, timed. The split adds up to the total, with "rest" as what walking and opening don't cover. */
async function timedRead(readLibrary, drive) {
  const timings = { walkMs: 0, openMs: 0 }
  const started = performance.now()
  const library = await readLibrary(drive, timings)
  const totalMs = performance.now() - started
  return {
    seconds: round(totalMs / 1000),
    walkSeconds: round(timings.walkMs / 1000),
    openSeconds: round(timings.openMs / 1000),
    restSeconds: round(Math.max(0, totalMs - timings.walkMs - timings.openMs) / 1000),
    games: library.games.length
  }
}

const base = await mkdtemp(join(tmpdir(), 'rk3326-measure-open-'))
try {
  const card = join(base, 'card')
  const made = await makeTestCard(card, { games: argValue('games', 2000), consoles: 60, pictures: 0, saves: 0 })
  // The app's own code, loaded the same way the app's build reads it.
  const { readLibrary } = await import('../src/core/library.ts')
  const drive = driveFor(card)
  const first = await timedRead(readLibrary, drive)
  const second = await timedRead(readLibrary, drive)
  console.log(
    JSON.stringify({
      games: made.games,
      firstRead: first,
      secondRead: second,
      computer: { platform: platform(), release: release(), arch: arch(), cpus: cpus().length, node: process.version }
    })
  )
} finally {
  await rm(base, { recursive: true, force: true })
}
