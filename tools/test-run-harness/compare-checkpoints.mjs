#!/usr/bin/env node
// Usage: node compare-checkpoints.mjs <file> <file> ...   (the checkpoints.json of each platform)
// Exits 1 unless every file names the same game and has the same checkpoints, in the same order.
import { readFile } from 'node:fs/promises'

const files = process.argv.slice(2)
if (files.length < 2) {
  console.error('usage: compare-checkpoints.mjs <file> <file> [...]')
  process.exit(2)
}
const runs = []
for (const f of files) {
  try {
    runs.push({ f, data: JSON.parse(await readFile(f, 'utf8')) })
  } catch (e) {
    console.error(`${f}: could not be read (${e.message})`)
    process.exit(1)
  }
}
const ref = runs[0]
const key = (d) => JSON.stringify({ game: d.game, frames: d.frames, checkpoints: d.checkpoints })
let bad = false
for (const r of runs.slice(1)) {
  if (!Array.isArray(r.data.checkpoints) || r.data.checkpoints.length === 0) {
    console.error(`${r.f}: no checkpoints`)
    bad = true
  } else if (key(r.data) !== key(ref.data)) {
    console.error(`${r.f} differs from ${ref.f}`)
    bad = true
  }
}
if (bad) process.exit(1)
console.log(`${files.length} platforms agree: ${ref.data.checkpoints.length} checkpoints for ${ref.data.game}`)
