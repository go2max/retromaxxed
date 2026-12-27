// Builds data/art/*.json: the names of the in-game pictures in each libretro-thumbnails repository.
// Run by hand by maintainers (needs git and internet). No pictures are stored, only names.
//
//   node scripts/build-art-index.mjs                 clone each repository into a temporary folder
//   node scripts/build-art-index.mjs --local <dir>   use clones already in <dir>/<Repository>, clone the rest
//
// Uses execFile only, never a shell.

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const OUT = join(ROOT, 'data', 'art')
const SNAPS = 'Named_Snaps'
/** Symlinks may chain, but no further than this. */
const MAX_HOPS = 5
const MAX_BUFFER = 1024 * 1024 * 1024

/** Folder on the card -> repository. Several folders may share one repository. */
const FOLDER_REPO = {
  nes: 'Nintendo_-_Nintendo_Entertainment_System',
  famicom: 'Nintendo_-_Nintendo_Entertainment_System',
  fds: 'Nintendo_-_Family_Computer_Disk_System',
  snes: 'Nintendo_-_Super_Nintendo_Entertainment_System',
  sfc: 'Nintendo_-_Super_Nintendo_Entertainment_System',
  'snes-hacks': 'Nintendo_-_Super_Nintendo_Entertainment_System',
  n64: 'Nintendo_-_Nintendo_64',
  gb: 'Nintendo_-_Game_Boy',
  sgb: 'Nintendo_-_Game_Boy',
  gbc: 'Nintendo_-_Game_Boy_Color',
  gba: 'Nintendo_-_Game_Boy_Advance',
  nds: 'Nintendo_-_Nintendo_DS',
  virtualboy: 'Nintendo_-_Virtual_Boy',
  pokemonmini: 'Nintendo_-_Pokemon_Mini',
  genesis: 'Sega_-_Mega_Drive_-_Genesis',
  megadrive: 'Sega_-_Mega_Drive_-_Genesis',
  mastersystem: 'Sega_-_Master_System_-_Mark_III',
  gamegear: 'Sega_-_Game_Gear',
  'sg-1000': 'Sega_-_SG-1000',
  segacd: 'Sega_-_Mega-CD_-_Sega_CD',
  sega32x: 'Sega_-_32X',
  saturn: 'Sega_-_Saturn',
  dreamcast: 'Sega_-_Dreamcast',
  psx: 'Sony_-_PlayStation',
  psp: 'Sony_-_PlayStation_Portable',
  pspminis: 'Sony_-_PlayStation_Portable',
  pcengine: 'NEC_-_PC_Engine_-_TurboGrafx_16',
  turbografx: 'NEC_-_PC_Engine_-_TurboGrafx_16',
  pcenginecd: 'NEC_-_PC_Engine_CD_-_TurboGrafx-CD',
  turbografxcd: 'NEC_-_PC_Engine_CD_-_TurboGrafx-CD',
  supergrafx: 'NEC_-_PC_Engine_SuperGrafx',
  ngp: 'SNK_-_Neo_Geo_Pocket',
  ngpc: 'SNK_-_Neo_Geo_Pocket_Color',
  wonderswan: 'Bandai_-_WonderSwan',
  wonderswancolor: 'Bandai_-_WonderSwan_Color',
  atari2600: 'Atari_-_2600',
  atari5200: 'Atari_-_5200',
  atari7800: 'Atari_-_7800',
  atarilynx: 'Atari_-_Lynx',
  intellivision: 'Mattel_-_Intellivision',
  coleco: 'Coleco_-_ColecoVision',
  vectrex: 'GCE_-_Vectrex',
  msx: 'Microsoft_-_MSX',
  msx2: 'Microsoft_-_MSX2'
}

function run(file, args, options = {}, input = null) {
  return new Promise((resolve, reject) => {
    const child = execFile(file, args, { maxBuffer: MAX_BUFFER, encoding: 'buffer', ...options }, (error, stdout, stderr) => {
      if (error) {
        const why = String(stderr ?? '').trim() || error.message
        reject(new Error(`${file} ${args[0]} failed: ${why.slice(0, 300)}`))
      }
      else resolve(stdout)
    })
    if (input !== null) child.stdin.end(input)
    else child.stdin.end()
  })
}

/** Clones without file contents; symlink targets are fetched one by one when read. */
async function clone(url, dir) {
  await run('git', ['clone', '--depth', '1', '--filter=blob:none', '--no-checkout', url, dir])
}

/** Lists Named_Snaps as name -> { link, sha }, one entry per picture file directly in the folder. */
async function listSnaps(dir) {
  const out = await run('git', ['ls-tree', '-r', '-z', 'HEAD', `${SNAPS}/`], { cwd: dir })
  const entries = new Map()
  let nested = 0
  for (const record of out.toString('utf8').split('\0')) {
    const m = /^(\d+) (\w+) ([0-9a-f]+)\t(.*)$/s.exec(record)
    if (!m || m[2] !== 'blob') continue
    const [, mode, , sha, path] = m
    if (!path.startsWith(`${SNAPS}/`)) continue
    const rel = path.slice(SNAPS.length + 1)
    if (rel.includes('/')) {
      nested++
      continue
    }
    if (!rel.endsWith('.png')) continue
    if (mode !== '100644' && mode !== '100755' && mode !== '120000') continue
    entries.set(rel.slice(0, -4), { link: mode === '120000', sha })
  }
  return { entries, nested }
}

/** Reads blob contents by object name. Missing objects are left out of the result. */
async function readBlobs(dir, shas) {
  const blobs = new Map()
  if (shas.length === 0) return blobs
  const out = await run('git', ['cat-file', '--batch'], { cwd: dir }, shas.join('\n') + '\n')
  let pos = 0
  while (pos < out.length) {
    const nl = out.indexOf(0x0a, pos)
    if (nl < 0) break
    const parts = out.toString('utf8', pos, nl).split(' ')
    pos = nl + 1
    if (parts.length !== 3 || parts[1] !== 'blob') continue
    const size = Number(parts[2])
    blobs.set(parts[0], out.subarray(pos, pos + size))
    pos += size + 1
  }
  return blobs
}

/** A symlink's content is the file name it points to, in the same folder. Returns that name without .png, or null. */
function targetName(content) {
  const target = content.toString('utf8')
  if (!target.endsWith('.png')) return null
  const name = target.slice(0, -4)
  if (!name || name === '.' || name === '..' || /[\\/\0]/.test(name)) return null
  return name
}

/** Follows symlinks through the listing. Returns alias -> real name for every link that ends at a real picture. */
async function resolveLinks(dir, entries) {
  const resolved = new Map()
  let open = [...entries].filter(([, e]) => e.link).map(([alias]) => ({ alias, current: alias }))
  for (let hop = 1; hop <= MAX_HOPS && open.length > 0; hop++) {
    const blobs = await readBlobs(dir, [...new Set(open.map((o) => entries.get(o.current).sha))])
    const next = []
    for (const item of open) {
      const content = blobs.get(entries.get(item.current).sha)
      const name = content ? targetName(content) : null
      const target = name === null ? undefined : entries.get(name)
      if (!target) continue // broken, or it leaves the folder
      if (!target.link) resolved.set(item.alias, name)
      else next.push({ alias: item.alias, current: name })
    }
    open = next
  }
  return resolved
}

async function buildRepo(repo, dir) {
  const { entries, nested } = await listSnaps(dir)
  const commit = (await run('git', ['rev-parse', 'HEAD'], { cwd: dir })).toString('utf8').trim()
  const resolved = await resolveLinks(dir, entries)
  const names = []
  const links = {}
  for (const [name, entry] of entries) {
    if (entry.link) {
      const real = resolved.get(name)
      if (real === undefined) continue // broken
      names.push(name)
      if (real !== name) links[name] = real
    } else {
      names.push(name)
    }
  }
  names.sort()
  const sortedLinks = Object.fromEntries(Object.entries(links).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
  const brokenLinks = [...entries].filter(([n, e]) => e.link && !resolved.has(n)).length
  return {
    data: { repo, commit, names, links: sortedLinks },
    notes: [
      nested ? `${nested} picture(s) in sub-folders were skipped` : null,
      brokenLinks ? `${brokenLinks} broken or outside-folder link(s) were dropped` : null
    ].filter(Boolean)
  }
}

async function main() {
  const localIndex = process.argv.indexOf('--local')
  const localDir = localIndex >= 0 ? process.argv[localIndex + 1] : null
  const work = await mkdtemp(join(tmpdir(), 'art-index-'))
  await mkdir(OUT, { recursive: true })

  const repos = [...new Set(Object.values(FOLDER_REPO))].sort()
  const built = new Map()
  const skipped = []
  let bytes = 0
  let names = 0
  try {
    for (const repo of repos) {
      const local = localDir ? join(localDir, repo) : null
      const dir = local && existsSync(local) ? local : join(work, repo)
      try {
        if (dir !== local) await clone(`https://github.com/libretro-thumbnails/${repo}.git`, dir)
        const result = await buildRepo(repo, dir)
        const text = JSON.stringify(result.data)
        await writeFile(join(OUT, `${repo}.json`), text + '\n')
        built.set(repo, true)
        bytes += Buffer.byteLength(text)
        names += result.data.names.length
        console.log(`${repo}: ${result.data.names.length} names, ${Object.keys(result.data.links).length} links, commit ${result.data.commit.slice(0, 10)}`)
        for (const note of result.notes) console.log(`  note: ${note}`)
      } catch (error) {
        skipped.push(repo)
        console.log(`${repo}: skipped (${error.message})`)
      }
    }
  } finally {
    await rm(work, { recursive: true, force: true })
  }

  const index = {}
  for (const folder of Object.keys(FOLDER_REPO).sort()) {
    const repo = FOLDER_REPO[folder]
    if (built.has(repo)) index[folder] = `${repo}.json`
  }
  await writeFile(join(OUT, 'index.json'), JSON.stringify(index, null, 1) + '\n')
  console.log(`\n${built.size} repositories written, ${names} names, ${(bytes / 1024 / 1024).toFixed(2)} MB of JSON.`)
  if (skipped.length) console.log(`Skipped: ${skipped.join(', ')}`)
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
