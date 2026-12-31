// Presses the first visit of a big games card (no BOOT part, other people's tools on it): Overview, Games, Backup,
// "Add it to this card", the card check, taking the app off again. Checks after each step what changed on the card.
// Usage: xvfb-run -a node scripts/walk/games-card.mjs <your own work folder>   (after `npx electron-vite build`)
// The card is made here: 10,000 games, saves, game lists and tools. Exits 1 on any fault.
import { _electron as electron } from 'playwright-core'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { makeTestCard } from '../make-test-card.mjs'

const RUN = mkdtempSync(join(resolve(process.argv[2]), 'g'))
for (const d of ['tmp', 'home', 'cfg']) mkdirSync(join(RUN, d), { recursive: true })
const CARD = join(RUN, 'c')
await makeTestCard(CARD, { games: 10000, consoles: 60, pictures: 500, saves: 400 })
rmSync(join(CARD, 'BOOT'), { recursive: true, force: true })
const ROMS = join(CARD, 'EASYROMS')
const TOOLS = ["Add Luanti console.sh", "Undo Luanti console.sh", "Save settings report.sh", "Someone's own tool.sh"]
mkdirSync(join(ROMS, 'tools'), { recursive: true })
for (const t of TOOLS) writeFileSync(join(ROMS, 'tools', t), `#!/bin/bash\necho "made up: ${t}"\n`)

function tree(dir, rel = '', out = new Map()) {
  for (const e of readdirSync(join(dir, rel), { withFileTypes: true })) {
    const r = rel ? rel + '/' + e.name : e.name
    if (e.isDirectory()) tree(dir, r, out)
    else {
      const size = statSync(join(dir, r)).size
      out.set(r, size > 1_000_000 ? 'big ' + size : createHash('sha1').update(readFileSync(join(dir, r))).digest('hex'))
    }
  }
  return out
}
function diff(a, b) {
  const added = [...b.keys()].filter((k) => !a.has(k)), gone = [...a.keys()].filter((k) => !b.has(k))
  return { added, gone, changed: [...a.keys()].filter((k) => b.has(k) && b.get(k) !== a.get(k)) }
}
let faults = 0
const check = (ok, name, more = '') => { if (!ok) faults++; console.log(`${ok ? 'pass' : 'FAULT'}: ${name}${more ? ` (${more})` : ''}`) }

const app = await electron.launch({
  args: ['--no-sandbox', '--user-data-dir=' + join(RUN, 'ud'), '.'], cwd: process.cwd(),
  env: { ...process.env, TMPDIR: join(RUN, 'tmp'), HOME: join(RUN, 'home'), XDG_CONFIG_HOME: join(RUN, 'cfg'), RK3326_STUDIO_TEST_CARD: CARD }
})
const page = await app.firstWindow()
page.setDefaultTimeout(15000)
await page.setViewportSize({ width: 1080, height: 900 })
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
const text = () => page.locator('main').innerText()
const shot = (n) => page.screenshot({ path: join(RUN, n + '.png') })
const tab = async (n) => { await page.getByRole('tab', { name: n, exact: true }).click(); await page.waitForTimeout(1200) }
try {
  const start = tree(CARD)
  await page.waitForTimeout(1500)
  const mode = page.getByRole('button', { name: 'Do it for me' })
  if (await mode.count()) await mode.first().click()
  await page.getByRole('button', { name: /^Card, / }).first().click()
  await page.waitForTimeout(3000); await shot('1-overview'); console.log('--- Overview\n' + (await text()).slice(0, 1500))
  let t = Date.now(); await tab('Games'); await page.getByText(/10,000|10000/).first().waitFor(); check(true, 'the games are listed', `${Date.now() - t} ms`)
  await tab('Backup'); await shot('2-backup')
  t = Date.now(); await page.getByRole('button', { name: 'Back up now' }).first().click()
  await page.getByText(/Backup finished and checked/).first().waitFor({ timeout: 25000 })
  await page.waitForTimeout(500); await shot('3-backup-done'); console.log('--- Backup ' + (Date.now() - t) + ' ms\n' + (await text()).slice(0, 900))
  let d = diff(start, tree(CARD)); check(d.added.length + d.gone.length + d.changed.length === 0, 'Backup changed nothing on the card', JSON.stringify(d).slice(0, 300))
  await tab('Handheld'); await shot('4-handheld'); console.log('--- Handheld\n' + (await text()).slice(0, 1500))
  await page.getByRole('button', { name: 'Add it to this card' }).first().click()
  await page.waitForTimeout(3000); await shot('5-added'); console.log('--- Added\n' + (await text()).slice(0, 1500))
  d = diff(start, tree(CARD)); console.log('new files: ' + d.added.join(', '))
  check(d.added.includes('EASYROMS/tools/RetroMaxxed.sh'), 'the app is in the tools folder')
  check(d.gone.length === 0 && d.changed.length === 0, 'nothing else changed or went away', JSON.stringify(d.changed).slice(0, 200))
  check(d.added.every((f) => /^EASYROMS\/(tools\/RetroMaxxed\.sh|rk3326-studio\/|themes\/)/.test(f)), 'new files only where the guide says')
  await tab('History'); await shot('6-history'); console.log('--- History\n' + (await text()).slice(0, 700))
  check(errors.length === 0, 'no error in the window', errors.join(' | '))
} catch (e) { faults++; console.log('FAULT: ' + e.message.slice(0, 400)); await shot('fault').catch(() => {}) ; console.log((await text().catch(() => '')).slice(-2500)) }
await app.close()
console.log('pictures in ' + RUN)
if (!process.env.KEEP_CARD) rmSync(CARD, { recursive: true, force: true })
process.exit(faults ? 1 : 0)
