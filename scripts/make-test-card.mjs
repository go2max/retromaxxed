// Makes a full test card in a folder, for timing the app with many games. Nothing here touches a real card.
//
//   node scripts/make-test-card.mjs <folder> [--games 20000] [--consoles 60] [--pictures 15000] [--saves 2000]
//
// Game files are sparse (set to a size, but use almost no disk), so 20,000 games stay well under 1 GB.
// Layout: BOOT/ (boot.ini only) and EASYROMS/<console>/ with game files, gamelist.xml, downloaded_images/,
// save files and a few hidden files the app should skip.
import { mkdir, open, truncate, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const consolesFile = fileURLToPath(new URL('../data/consoles.json', import.meta.url))

/** A 67-byte transparent PNG, so each picture is a real image file. */
const PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d4e3d80000000049454e44ae426082',
  'hex'
)
const GAME_BYTES = 32 * 1024

/** Top-level console folders from data/consoles.json, in a fixed order, with their first game extension. */
export function consoleList(count) {
  const raw = JSON.parse(readFileSync(consolesFile, 'utf8'))
  const list = Object.entries(raw)
    .filter(([key, value]) => !key.startsWith('$') && !key.includes('/') && value && Array.isArray(value.extensions) && value.extensions.length)
    .map(([folder, value]) => ({ folder, name: value.name, ext: value.extensions[0] }))
    .sort((a, b) => a.folder.localeCompare(b.folder))
  if (list.length < count) throw new Error(`only ${list.length} consoles in data/consoles.json`)
  return list.slice(0, count)
}

/** Writes a sparse file of `bytes` length. Uses truncate, so the disk gets almost no data. */
async function sparse(path, bytes) {
  const handle = await open(path, 'w')
  await handle.close()
  await truncate(path, bytes)
}

/**
 * Makes the test card. Returns counts so a test can check them.
 * Options: games, consoles, pictures, saves.
 */
export async function makeTestCard(folder, options = {}) {
  const games = options.games ?? 20000
  const consoleCount = options.consoles ?? 60
  const pictures = options.pictures ?? 15000
  const saves = options.saves ?? 2000
  const consoles = consoleList(consoleCount)
  const boot = join(folder, 'BOOT')
  const roms = join(folder, 'EASYROMS')
  await mkdir(boot, { recursive: true })
  await writeFile(join(boot, 'boot.ini'), 'odroidgoa-uboot-config\nload mmc 1:1 ${dtb_loadaddr} rk3326-r35s-linux.dtb\n')
  // Games are split across the consoles, the first ones getting the remainder.
  const per = Math.floor(games / consoles.length)
  const extra = games % consoles.length
  let gameNo = 0
  let pictureNo = 0
  let saveNo = 0
  let picturesLeft = pictures
  let savesLeft = saves
  for (let c = 0; c < consoles.length; c++) {
    const { folder: name, ext } = consoles[c]
    const dir = join(roms, name)
    await mkdir(join(dir, 'downloaded_images'), { recursive: true })
    const count = per + (c < extra ? 1 : 0)
    // Decide every name first, in order, so the card is the same whatever order the writes finish in.
    const plan = []
    for (let i = 0; i < count; i++) {
      gameNo++
      const id = `Game ${String(gameNo).padStart(5, '0')}`
      const file = `${id} (Test).${ext.replace(/^\./, '')}`
      const hasPicture = picturesLeft > 0
      if (hasPicture) {
        picturesLeft--
        pictureNo++
      }
      const hasSave = savesLeft > 0 && i % 10 === 0
      if (hasSave) {
        savesLeft--
        saveNo++
      }
      plan.push({ id, file, hasPicture, hasSave })
    }
    // Writes go in groups of 200 at a time: many files at once would hit the file limit, one at a time is slow.
    for (let start = 0; start < plan.length; start += 200) {
      await Promise.all(
        plan.slice(start, start + 200).map(async ({ id, file, hasPicture, hasSave }) => {
          await sparse(join(dir, file), GAME_BYTES)
          if (hasPicture) await writeFile(join(dir, 'downloaded_images', `${id} (Test).png`), PNG)
          if (hasSave) await sparse(join(dir, `${id} (Test).srm`), 32 * 1024)
        })
      )
    }
    const entries = plan.map(({ id, file, hasPicture }) =>
      `  <game>\n    <path>./${file}</path>\n    <name>${id} (Test)</name>\n` +
      (hasPicture ? `    <image>./downloaded_images/${id} (Test).png</image>\n` : '') +
      '  </game>'
    )
    await writeFile(join(dir, 'gamelist.xml'), `<?xml version="1.0"?>\n<gameList>\n${entries.join('\n')}\n</gameList>\n`)
    await writeFile(join(dir, '.DS_Store'), 'x')
    if (count > 0) await writeFile(join(dir, `._${`Game ${String(gameNo).padStart(5, '0')}`} (Test).${ext.replace(/^\./, '')}`), 'x')
    await writeFile(join(dir, 'Thumbs.db'), 'x')
  }
  return { consoles: consoles.length, games: gameNo, pictures: pictureNo, saves: saveNo }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [folder, ...rest] = process.argv.slice(2)
  if (!folder) {
    console.error('usage: node scripts/make-test-card.mjs <folder> [--games N] [--consoles N] [--pictures N] [--saves N]')
    process.exit(2)
  }
  const opts = {}
  for (let i = 0; i < rest.length; i += 2) opts[rest[i].replace(/^--/, '')] = Number(rest[i + 1])
  console.log(JSON.stringify(await makeTestCard(folder, opts)))
}
