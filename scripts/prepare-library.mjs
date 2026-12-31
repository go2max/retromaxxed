#!/usr/bin/env node
/*
 * Makes the ready folder for the owner's public library repository (#302). It copies library/ and the templates into
 * their places, and writes labels.json and a short README for the owner. It never creates a repository, never
 * contacts GitHub or VirusTotal, and never writes a key. The folder must be new or empty.
 *
 * Usage:  node scripts/prepare-library.mjs <new-folder>
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const LIB = join(HERE, '..', 'library')
export const LABELS = [
  { name: 'library-share', color: '0e8a16', description: 'A save shared with the library' },
  { name: 'library-game', color: '1d76db', description: "A developer's open-source game" },
  { name: 'library-mark', color: 'c5def5', description: "A tester's mark on a game" },
  { name: 'library-takedown', color: 'd93f0b', description: "A maker's take-down of a game" },
  { name: 'check-later', color: 'fbca04', description: 'The robot must check again later' }
]
export const TEMPLATES = [
  ['workflows/share.yml', '.github/workflows/share.yml'],
  ['issue-template/share.yml', '.github/ISSUE_TEMPLATE/share.yml'],
  ['issue-template/game.yml', '.github/ISSUE_TEMPLATE/game.yml'],
  ['issue-template/mark.yml', '.github/ISSUE_TEMPLATE/mark.yml'],
  ['issue-template/takedown.yml', '.github/ISSUE_TEMPLATE/takedown.yml'],
  ['workflows/marks.yml', '.github/workflows/marks.yml'],
  ['workflows/weekly.yml', '.github/workflows/weekly.yml']
]
/** The owner's six steps. docs/maintainers/open-the-library.md repeats them; a test checks that both say the same. */
export const OWNER_STEPS = [
  'Create the public repository `retromaxxed-library` (no README). Upload everything in the ready folder to its top level; the workflows and forms are already in their folders.',
  'Create the private repository `retromaxxed-library-records` (no README). Make a token that can write only to it, and save it as the repository secret `RECORDS_TOKEN`.',
  'Create the labels in `labels.json` (Issues, Labels, New label): `library-share`, `library-game`, `library-mark`, `library-takedown` and `check-later`.',
  'Settings, Rules, Rulesets: follow `ruleset.json`, and add only the GitHub Actions app to the bypass list.',
  'Get a free VirusTotal key and save it as the repository secret `VIRUSTOTAL_API_KEY`. Never paste it into an issue, a file, a commit or a chat.',
  'Keep `"publishing": false` in `config.json` until one real save and one real game have gone through the robot; then set it to `true`. To stop everything, set it back to `false`.'
]

export function prepareLibrary(target) {
  const out = resolve(target)
  if (existsSync(out) && readdirSync(out).length > 0) throw new Error(`The folder is not empty: ${out}`)
  mkdirSync(out, { recursive: true })
  // Everything in library/ except the templates' own folders, which are copied to their places below.
  const copy = (from, to) => { mkdirSync(dirname(to), { recursive: true }); copyFileSync(from, to) }
  const walk = (dir, rel = '') => {
    for (const e of readdirSync(join(LIB, dir), { withFileTypes: true })) {
      const r = join(rel, e.name)
      if (e.isDirectory()) walk(join(dir, e.name), r)
      else if (!r.startsWith('workflows') && !r.startsWith('issue-template')) copy(join(LIB, dir, e.name), join(out, r))
    }
  }
  walk('.')
  for (const [from, to] of TEMPLATES) copy(join(LIB, from), join(out, to))
  mkdirSync(join(out, 'files'), { recursive: true })
  writeFileSync(join(out, 'labels.json'), JSON.stringify(LABELS, null, 2) + '\n')
  writeFileSync(join(out, 'OWNER-STEPS.md'), '# Owner steps\n\n' + OWNER_STEPS.map((t, i) => `${i + 1}. ${t}\n`).join(''))
  return out
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  if (!process.argv[2]) { console.error('Usage: node scripts/prepare-library.mjs <new-folder>'); process.exit(2) }
  console.log(`Made ${prepareLibrary(process.argv[2])}`)
}
