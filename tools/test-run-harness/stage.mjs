#!/usr/bin/env node
// Puts one built harness in a folder with its checksum, the mGBA licence text and a source note.
// Usage: node stage.mjs <harness-file> <mGBA LICENSE file> <out-folder> <mGBA tag> <mGBA commit>
//        node stage.mjs --check <folder>   (exits 1 unless the folder is complete and the checksum matches)
// Used by the Test-run harness workflow and the Package workflow. Works the same on Linux, macOS and Windows (no shell).
import { copyFile, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { createHash } from 'node:crypto'

const [harness, license, outDir, tag, commit] = process.argv.slice(2)
if (harness === '--check') {
  const folder = license
  const fail = (why) => { console.error(`${folder}: ${why}`); process.exit(1) }
  let line = ''
  try { line = (await readFile(join(folder, 'harness.sha256'), 'utf8')).trim() } catch { fail('no harness.sha256') }
  const m = /^([0-9a-f]{64})  (harness(?:\.exe)?)$/.exec(line)
  if (!m) fail('harness.sha256 is not in the expected format')
  let bytes
  try { bytes = await readFile(join(folder, m[2])) } catch { fail(`no ${m[2]}`) }
  if (createHash('sha256').update(bytes).digest('hex') !== m[1]) fail('the program does not match its checksum')
  for (const f of ['LICENSE-mGBA.txt', 'SOURCE.txt']) {
    try { if ((await stat(join(folder, f))).size === 0) fail(`${f} is empty`) } catch { fail(`no ${f}`) }
  }
  console.log(`${folder}: ${m[2]} ok (${(await readdir(folder)).length} files)`)
  process.exit(0)
}
if (!harness || !license || !outDir || !tag || !commit) {
  console.error('usage: stage.mjs <harness> <LICENSE> <out-folder> <mGBA tag> <mGBA commit>')
  process.exit(2)
}
if (!/^[0-9a-f]{40}$/.test(commit)) {
  console.error('the commit must be the full 40-character id')
  process.exit(2)
}

const name = basename(harness)
await mkdir(outDir, { recursive: true })
await copyFile(harness, join(outDir, name))
const hex = createHash('sha256').update(await readFile(join(outDir, name))).digest('hex')
// The app reads this file and compares the program's hash before it runs anything. Same format as sha256sum.
await writeFile(join(outDir, 'harness.sha256'), `${hex}  ${name}\n`)
await copyFile(license, join(outDir, 'LICENSE-mGBA.txt'))
await writeFile(
  join(outDir, 'SOURCE.txt'),
  [
    'This program is built from mGBA, a Game Boy and GBA emulator, licence MPL-2.0 (see LICENSE-mGBA.txt).',
    `Source: https://github.com/mgba-emu/mgba/tree/${commit} (tag ${tag})`,
    'Built from that exact commit by tools/test-run-harness/build.sh in the RK3326 Studio repository.',
    'The source of the harness itself is tools/test-run-harness/harness.c in the same repository (GPL-3.0-only).',
    '',
  ].join('\n'),
)
console.log(`staged ${name} sha256 ${hex} in ${outDir}`)
