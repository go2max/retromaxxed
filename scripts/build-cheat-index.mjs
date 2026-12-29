// Builds data/cheats/*.json: the names of the cheat lists in the Libretro cheat database, one file per system.
// Run by hand by maintainers (needs git and internet). Only names are stored, never codes.
//
//   node scripts/build-cheat-index.mjs                 clone the database into a temporary folder
//   node scripts/build-cheat-index.mjs --local <dir>   use a clone that already exists in <dir>
//
// Credit: the Libretro database, https://github.com/libretro/libretro-database, CC BY-SA 4.0.
// Uses execFile only, never a shell.

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const OUT = join(ROOT, 'data', 'cheats')
const ART_INDEX = join(ROOT, 'data', 'art', 'index.json')
const REPO_URL = 'https://github.com/libretro/libretro-database.git'
const REPO_WEB = 'https://github.com/libretro/libretro-database'
const MAX_BUFFER = 256 * 1024 * 1024

/**
 * Folder on the card -> folder in the cheat database (cht/<name>). Consoles that share a system share a folder.
 * Only consoles that data/art/index.json covers are listed. Not listed, on purpose:
 * nds and psp (their emulators here don't use .cht files), pspminis (PSP), arcade consoles,
 * and consoles with no cht folder (vectrex, pokemonmini, sgb).
 */
const CHT_FOR = {
  atari2600: 'Atari - 2600',
  atari5200: 'Atari - 5200',
  atari7800: 'Atari - 7800',
  atarilynx: 'Atari - Lynx',
  wonderswan: 'Bandai - WonderSwan',
  wonderswancolor: 'Bandai - WonderSwan Color',
  coleco: 'Coleco - ColecoVision',
  intellivision: 'Mattel - Intellivision',
  msx: 'Microsoft - MSX',
  msx2: 'Microsoft - MSX2',
  pcengine: 'NEC - PC Engine - TurboGrafx 16',
  turbografx: 'NEC - PC Engine - TurboGrafx 16',
  pcenginecd: 'NEC - PC Engine CD - TurboGrafx-CD',
  turbografxcd: 'NEC - PC Engine CD - TurboGrafx-CD',
  supergrafx: 'NEC - PC Engine SuperGrafx',
  famicom: 'Nintendo - Nintendo Entertainment System',
  nes: 'Nintendo - Nintendo Entertainment System',
  fds: 'Nintendo - Family Computer Disk System',
  gb: 'Nintendo - Game Boy',
  gbc: 'Nintendo - Game Boy Color',
  gba: 'Nintendo - Game Boy Advance',
  n64: 'Nintendo - Nintendo 64',
  sfc: 'Nintendo - Super Nintendo Entertainment System',
  snes: 'Nintendo - Super Nintendo Entertainment System',
  'snes-hacks': 'Nintendo - Super Nintendo Entertainment System',
  virtualboy: 'Nintendo - Virtual Boy',
  ngp: 'SNK - Neo Geo Pocket',
  ngpc: 'SNK - Neo Geo Pocket Color',
  dreamcast: 'Sega - Dreamcast',
  gamegear: 'Sega - Game Gear',
  mastersystem: 'Sega - Master System - Mark III',
  genesis: 'Sega - Mega Drive - Genesis',
  megadrive: 'Sega - Mega Drive - Genesis',
  segacd: 'Sega - Mega-CD - Sega CD',
  sega32x: 'Sega - 32X',
  'sg-1000': 'Sega - SG-1000',
  saturn: 'Sega - Saturn',
  psx: 'Sony - PlayStation'
}

function run(file, args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { maxBuffer: MAX_BUFFER, encoding: 'utf8', ...options }, (error, stdout, stderr) => {
      if (error) reject(new Error(`${file} ${args[0]} failed: ${String(stderr).trim() || error.message}`.slice(0, 400)))
      else resolve(stdout)
    })
  })
}

/** Clones without file contents: only the names of the files are needed. */
async function clone(dir) {
  await run('git', ['clone', '--depth', '1', '--filter=blob:none', '--no-checkout', REPO_URL, dir])
}

/** The file names in one cht folder at HEAD, without the .cht ending, sorted. */
async function namesIn(dir, folder) {
  const out = await run('git', ['ls-tree', '-r', '-z', '--name-only', 'HEAD', '--', `cht/${folder}/`], { cwd: dir })
  const names = []
  for (const path of out.split('\0')) {
    if (!path.startsWith(`cht/${folder}/`)) continue
    const rest = path.slice(`cht/${folder}/`.length)
    if (rest.includes('/') || !rest.endsWith('.cht')) continue
    names.push(rest.slice(0, -'.cht'.length))
  }
  return names.sort()
}

/** Folder name -> file name in data/cheats, e.g. "Nintendo_-_Game_Boy.json". */
function fileFor(folder) {
  return `${folder.replace(/ /g, '_')}.json`
}

async function main() {
  const localIndex = process.argv.indexOf('--local')
  const localDir = localIndex >= 0 ? process.argv[localIndex + 1] : null
  if (localIndex >= 0 && !localDir) throw new Error('--local needs a folder')

  const artConsoles = Object.keys(JSON.parse(await readFile(ART_INDEX, 'utf8')))
  const consoles = artConsoles.filter((c) => CHT_FOR[c]).sort()
  const folders = [...new Set(consoles.map((c) => CHT_FOR[c]))].sort()

  const work = localDir ? null : await mkdtemp(join(tmpdir(), 'cheat-index-'))
  const dir = localDir ?? join(work, 'libretro-database')
  try {
    if (!localDir) await clone(dir)
    else if (!existsSync(join(dir, '.git'))) throw new Error(`${dir} is not a git clone`)
    const commit = (await run('git', ['rev-parse', 'HEAD'], { cwd: dir })).trim()

    await mkdir(OUT, { recursive: true })
    const countByFolder = new Map()
    let total = 0
    let bytes = 0
    for (const folder of folders) {
      const names = await namesIn(dir, folder)
      if (names.length === 0) throw new Error(`No cheat lists found in cht/${folder}`)
      countByFolder.set(folder, names.length)
      total += names.length
      const text = JSON.stringify({ folder, commit, names }) + '\n'
      bytes += Buffer.byteLength(text)
      await writeFile(join(OUT, fileFor(folder)), text)
      console.log(`${folder}: ${names.length} lists`)
    }

    const index = {}
    for (const name of consoles) index[name] = fileFor(CHT_FOR[name])
    await writeFile(join(OUT, 'index.json'), JSON.stringify(index, null, 1) + '\n')

    const readme = [
      '# Cheat list index',
      '',
      'Names of the cheat lists in the Libretro cheat database, used to find cheats for each game.',
      'Only the names are stored here. No codes are stored in this app.',
      '',
      `- Source: ${REPO_WEB} (folder \`cht/\`)`,
      `- Commit: \`${commit}\``,
      '- Licence: CC BY-SA 4.0. Credit: the Libretro database contributors.',
      `- Lists: ${total} names in ${folders.length} systems. Generated by \`scripts/build-cheat-index.mjs\`.`,
      '',
      'The files are `<system>.json` with the folder, commit and sorted names. `index.json` maps each console folder on the card to its file.',
      ''
    ].join('\n')
    await writeFile(join(OUT, 'README.md'), readme)
    console.log(`\n${folders.length} systems, ${total} names, ${(bytes / 1024).toFixed(1)} KB of JSON, commit ${commit.slice(0, 10)}.`)
  } finally {
    if (work) await rm(work, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
