// Checks the in-place update files in a release folder before the draft is made.
// Usage: node scripts/check-update-files.mjs <folder>
// Every latest*.yml must be there; each file it names must exist with the same SHA-512 and size; each installer and
// AppImage needs its .blockmap; app-update.yml must be there. Prints each problem and exits 1 when there is any.
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs'
import { join } from 'node:path'

const REQUIRED_MANIFESTS = ['latest.yml', 'latest-linux.yml', 'latest-mac.yml']

/** Reads the file names, SHA-512 and sizes from one latest*.yml. Only the fields the check needs. */
export function readManifest(text) {
  const entries = []
  let current = null
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\s+$/, '')
    let match = /^\s*-?\s*url:\s*(.+)$/.exec(line)
    if (match) {
      current = { name: unquote(match[1]), sha512: null, size: null, blockMapSize: null }
      entries.push(current)
      continue
    }
    match = /^path:\s*(.+)$/.exec(line)
    if (match) {
      // The top-level path names the same file as the first url. It adds no entry of its own.
      const name = unquote(match[1])
      current = entries.find((e) => e.name === name) ?? null
      if (!current) {
        current = { name, sha512: null, size: null, blockMapSize: null }
        entries.push(current)
      }
      continue
    }
    if (!current) continue
    match = /^\s*sha512:\s*(.+)$/.exec(line)
    if (match) {
      current.sha512 ??= unquote(match[1])
      continue
    }
    match = /^\s*size:\s*(\d+)\s*$/.exec(line)
    if (match) current.size ??= Number(match[1])
    match = /^\s*blockMapSize:\s*(\d+)\s*$/.exec(line)
    if (match) current.blockMapSize = Number(match[1])
  }
  return entries
}

function unquote(text) {
  return text.trim().replace(/^['"]|['"]$/g, '')
}

/** Returns a list of problems. An empty list means the folder is complete and matches. */
export function checkUpdateFiles(folder) {
  const problems = []
  const names = new Set(readdirSync(folder))
  for (const manifest of REQUIRED_MANIFESTS) {
    if (!names.has(manifest)) problems.push(`missing ${manifest}`)
  }
  if (!names.has('app-update.yml')) problems.push('missing app-update.yml')
  for (const manifest of readdirSync(folder).filter((n) => /^latest.*\.yml$/.test(n))) {
    for (const entry of readManifest(readFileSync(join(folder, manifest), 'utf8'))) {
      if (!names.has(entry.name)) {
        problems.push(`${manifest} names ${entry.name}, which is not in the folder`)
        continue
      }
      const bytes = readFileSync(join(folder, entry.name))
      if (entry.sha512 === null) problems.push(`${manifest} has no sha512 for ${entry.name}`)
      else if (createHash('sha512').update(bytes).digest('base64') !== entry.sha512) problems.push(`sha512 of ${entry.name} does not match ${manifest}`)
      if (entry.size !== null && bytes.length !== entry.size) problems.push(`size of ${entry.name} does not match ${manifest}`)
      // The Windows installer gets its own .blockmap file. The AppImage has its block map inside the file, which the
      // manifest says with blockMapSize.
      if (/\.exe$/.test(entry.name) && !names.has(`${entry.name}.blockmap`)) problems.push(`missing ${entry.name}.blockmap`)
      if (/\.AppImage$/.test(entry.name) && !(entry.blockMapSize > 0)) problems.push(`${manifest} has no blockMapSize for ${entry.name}`)
    }
  }
  return problems
}

// Only when run as a script (not when the tests import the functions).
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const folder = process.argv[2]
  if (!folder || !existsSync(folder) || !statSync(folder).isDirectory()) {
    console.error('Give the release folder.')
    process.exit(1)
  }
  const problems = checkUpdateFiles(folder)
  for (const p of problems) console.error(`problem: ${p}`)
  if (problems.length > 0) process.exit(1)
  console.log('update files: complete and matching')
}
