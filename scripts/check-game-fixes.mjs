/**
 * Checks the shared list of known fixes (#301) against its strict rules: the format, every field, the public link
 * host, the real date, and that each emulator and core is one the app lists for that console.
 * Run it before adding entries: node scripts/check-game-fixes.mjs [path-to-list]
 * With no path it checks data/game-fixes.json. Exits with 1 and prints every problem it finds.
 * The rules live in src/core/game-fixes.ts, which the app and the tests use too.
 */
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const { checkGameFixes } = await import(pathToFileURL(join(root, 'src/core/game-fixes.ts')).href)

const emulators = JSON.parse(readFileSync(join(root, 'data/emulators.json'), 'utf8')).consoles
const listPath = resolve(process.argv[2] ?? join(root, 'data/game-fixes.json'))

let raw
try {
  raw = JSON.parse(readFileSync(listPath, 'utf8'))
} catch {
  console.error(`The list could not be read as JSON: ${listPath}`)
  process.exit(1)
}

const result = checkGameFixes(raw, (folder, emulator, core) => (emulators[folder]?.choices ?? []).some((c) => c.emulator === emulator && c.core === core))
if (!result.ok) {
  console.error(`The list has ${result.errors.length} problem(s):`)
  for (const line of result.errors) console.error(`  ${line}`)
  process.exit(1)
}
console.log(`The list is valid: ${result.entries.length} entr${result.entries.length === 1 ? 'y' : 'ies'}.`)
