// Builds data/emulators.json from an es_systems.cfg file (EmulationStation's list of consoles).
// Run by hand by maintainers when the source changes. Stores names only: no commands, no paths.
//
//   node scripts/build-emulators.mjs <path to es_systems.cfg> [--source <label>] [--commit <sha>]
//
// Each console gets its game file extensions and its emulator and core choices, in the order the file
// lists them. The first choice is the default, as EmulationStation uses it.
// Reads with fast-xml-parser, which the app already uses. Never runs a shell.

import { readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { XMLParser } from 'fast-xml-parser'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const OUT = join(ROOT, 'data', 'emulators.json')

const args = process.argv.slice(2)
const input = args[0] && !args[0].startsWith('--') ? args[0] : null
const sourceLabel = valueOf('--source') ?? 'christianhaitian/dArkOS, Emulationstation/es_systems.cfg.rk3326'
const commit = valueOf('--commit') ?? 'e15a55d21c179338f93b5bb81a0ed5b4e3f868e4'

if (!input) {
  console.error('Usage: node scripts/build-emulators.mjs <es_systems.cfg> [--source <label>] [--commit <sha>]')
  process.exit(1)
}

function valueOf(flag) {
  const i = args.indexOf(flag)
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : null
}

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@',
  parseTagValue: false,
  trimValues: true,
  processEntities: false
})

const asArray = (v) => (v === undefined ? [] : Array.isArray(v) ? v : [v])
const text = (v) => (typeof v === 'string' ? v : typeof v === 'object' && v !== null && typeof v['#text'] === 'string' ? v['#text'] : '')

const xml = await readFile(input, 'utf8')
const doc = parser.parse(xml)
const systems = asArray(doc?.systemList?.system)

const consoles = {}
for (const system of systems) {
  const name = text(system.name).trim().toLowerCase()
  if (!name) continue
  const extensions = [...new Set(text(system.extension).split(/\s+/).map((e) => e.trim().toLowerCase()).filter(Boolean))].sort()
  const choices = []
  const emulators = asArray(system.emulators?.emulator)
  for (const emulator of emulators) {
    const emulatorName = (emulator['@name'] ?? '').trim()
    if (!emulatorName) continue
    const cores = asArray(emulator.cores?.core).map((c) => text(c).trim()).filter(Boolean)
    if (cores.length === 0) choices.push({ emulator: emulatorName, core: null })
    for (const core of cores) choices.push({ emulator: emulatorName, core })
  }
  consoles[name] = { extensions, choices }
}

const out = {
  $comment:
    'Built by scripts/build-emulators.mjs from EmulationStation es_systems.cfg. Names only. The first choice of each console is the default. A game can name one choice in gamelist.xml with <emulator> and <core>.',
  source: sourceLabel,
  commit,
  consoles
}

await writeFile(OUT, JSON.stringify(out, null, 2) + '\n', 'utf8')
console.log(`Wrote ${Object.keys(consoles).length} consoles to ${OUT}`)
