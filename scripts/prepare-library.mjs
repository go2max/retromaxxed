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
  { name: 'check-later', color: 'fbca04', description: 'The robot must check again later' }
]
export const TEMPLATES = [
  ['workflows/share.yml', '.github/workflows/share.yml'],
  ['issue-template/share.yml', '.github/ISSUE_TEMPLATE/share.yml'],
  ['issue-template/game.yml', '.github/ISSUE_TEMPLATE/game.yml']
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
  writeFileSync(join(out, 'OWNER-STEPS.md'),
    '# Owner steps\n\n1. Create the public repository retromaxxed-library (no README).\n' +
    '2. Upload everything in this folder to its top level (drag the files in on github.com).\n' +
    '3. Create the labels in labels.json (Issues, Labels, New label).\n' +
    '4. Create the private repository retromaxxed-library-records (no README).\n' +
    '5. Settings, Rules, Rulesets: follow ruleset.json; bypass only GitHub Actions.\n' +
    '6. Settings, Secrets and variables, Actions: New repository secret VIRUSTOTAL_API_KEY, paste the key once.\n')
  return out
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  if (!process.argv[2]) { console.error('Usage: node scripts/prepare-library.mjs <new-folder>'); process.exit(2) }
  console.log(`Made ${prepareLibrary(process.argv[2])}`)
}
