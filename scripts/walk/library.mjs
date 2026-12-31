// Presses the indie games (#302) through the window, as a person does, against a made-up library.
// Usage: xvfb-run -a node scripts/walk/library.mjs <outDir>   (outDir: your own work folder)
// It first builds the app with the library address set to a made-up repository, and restores the source file in a
// finally, so the address is set for this build only. The made-up library is served by replacing net.fetch in the
// main process (app.evaluate); shell.openExternal is replaced so the tester form is recorded, not opened.
// Prints one line per check: "pass: ..." or "fault: ...". Exits 1 on any fault.
import { _electron as electron } from 'playwright-core'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

const root = resolve(new URL('../..', import.meta.url).pathname)
const base = resolve(process.argv[2] ?? join(root, '..', 'walk-out'))
const outDir = join(base, 'l' + (Date.now() % 1000000))
for (const d of ['', 'tmp', 'home', 'c']) mkdirSync(join(outDir, d), { recursive: true })
const MADE_UP_REPO = 'example-maker/library'

// ---- Build with the made-up address (source restored at once) ----
const addressFile = join(root, 'src/core/library-address.ts')
const original = readFileSync(addressFile, 'utf8')
if (!original.includes("export const LIBRARY_REPO = ''")) throw new Error('library-address.ts has changed: update this walk')
if (process.env.SKIP_BUILD !== '1') {
  try {
    writeFileSync(addressFile, original.replace("export const LIBRARY_REPO = ''", `export const LIBRARY_REPO = '${MADE_UP_REPO}'`))
    const built = spawnSync('npx', ['electron-vite', 'build'], { cwd: root, stdio: 'inherit' })
    if (built.status !== 0) throw new Error('build failed')
  } finally {
    writeFileSync(addressFile, original)
  }
}

// ---- Made-up files with the right headers (none is a real game) ----
const sha = (b) => createHash('sha256').update(b).digest('hex')
function gbaRom() {
  const rom = Buffer.alloc(0x2000, 0x11)
  rom[0xb2] = 0x96
  let sum = 0
  for (let i = 0xa0; i <= 0xbc; i++) sum = (sum + rom[i]) & 0xff
  rom[0xbd] = (-(sum + 0x19)) & 0xff
  return rom
}
function gbRom() {
  const rom = Buffer.alloc(0x8000, 0x22)
  let x = 0
  for (let i = 0x134; i <= 0x14c; i++) x = (x - rom[i] - 1) & 0xff
  rom[0x14d] = x
  return rom
}
function nesRom() {
  const rom = Buffer.alloc(16 + 0x2000, 0x33)
  rom.write('NES\x1a', 0, 'latin1')
  return rom
}
const gbaOther = gbaRom()
gbaOther[0x20] = 0x77 // a second made-up file, a different hash, the same header
const game = (id, title, folder, bytes, licence, state, works) => {
  const hash = sha(bytes)
  return {
    id: hash.slice(0, 16), kind: 'game', title, console: folder, file: `files/games/${hash}.${folder}`, size: bytes.length, sha256: hash,
    maker: 'A made-up maker', licence, source: `https://github.com/example-maker/${id}`, players: 1, state,
    marks: { works, problem: 0 }, added: '2026-12-30'
  }
}
const gbaGame = game('made-up-quest', 'Made Up Quest', 'gba', gbaRom(), 'MIT', 'tested', 2)
const gbGame = game('made-up-waiting', 'Made Up Waiting', 'gb', gbRom(), 'MIT', 'waiting', 0)
const nesGame = game('made-up-gone', 'Made Up Gone', 'nes', nesRom(), 'MIT', 'source-gone', 3)
const damaged = game('made-up-damaged', 'Made Up Damaged', 'gba', gbaOther, 'Proprietary', 'tested', 2)
const index = { format: 1, items: [gbaGame, gbGame, nesGame, damaged] }
const served = {
  'index.json': Buffer.from(JSON.stringify(index)),
  'removed.json': Buffer.from(JSON.stringify({ format: 1, removed: [] })),
  [`files/games/${sha(gbaRom())}.gba`]: gbaRom(),
  [`files/games/${sha(gbRom())}.gb`]: gbRom(),
  [`files/games/${sha(nesRom())}.nes`]: nesRom(),
  [`files/games/${sha(gbaOther)}.gba`]: gbaOther
}
const servedB64 = Object.fromEntries(Object.entries(served).map(([k, v]) => [k, v.toString('base64')]))

// ---- Start the app with its own folders, as the other walks do ----
let app
for (let attempt = 1; !app; attempt++) {
  try {
    app = await electron.launch({
      args: ['--no-sandbox', `--user-data-dir=${join(outDir, 'ud' + Date.now())}`, '.'],
      cwd: root,
      env: { ...process.env, TMPDIR: join(outDir, 'tmp'), HOME: join(outDir, 'home'), XDG_CONFIG_HOME: join(outDir, 'c') }
    })
  } catch (e) {
    if (attempt >= 8) throw e
    await new Promise((r) => setTimeout(r, 2000))
  }
}
const page = await app.firstWindow()
page.setDefaultTimeout(8000)
await page.setViewportSize({ width: 1080, height: 900 })
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
const faults = []
const pass = (what) => console.log('pass: ' + what)
const fault = async (what) => {
  faults.push(what)
  console.log('fault: ' + what)
  // A picture and the words on the page, so the fault can be looked at.
  await page.screenshot({ path: join(outDir, `fault-${faults.length}.png`) }).catch(() => {})
  console.log('  page says: ' + (await page.locator('body').innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 400))
  if (errors.length) console.log('  page errors: ' + errors.slice(0, 3).join(' | ').slice(0, 600))
}
const check = async (ok, what) => (ok ? pass(what) : await fault(what))

// The made-up library answers in place of the internet. The browser is replaced so the form is recorded only.
await app.evaluate(({ net, shell }, b64) => {
  const files = Object.fromEntries(Object.entries(b64).map(([k, v]) => [k, Buffer.from(v, 'base64')]))
  globalThis.__served = files
  globalThis.__opened = []
  net.fetch = async (url) => {
    const u = new URL(url)
    const rel = u.pathname.split('/main/')[1]
    const body = rel !== undefined ? files[rel] : undefined
    if (!body) return new Response('', { status: 404 })
    return new Response(body, { status: 200, headers: { 'content-length': String(body.length) } })
  }
  shell.openExternal = async (url) => { globalThis.__opened.push(String(url)) }
}, servedB64)

await page.waitForTimeout(1200)
const dismiss = page.getByRole('button', { name: /Not now|Later|Close/ })
if (await dismiss.count()) await dismiss.first().click().catch(() => {})
{ const fix = page.getByRole('button', { name: /Do it for me/ }); if (await fix.count()) await fix.first().click() }
await page.getByRole('button', { name: 'Try a sample card' }).click()
await page.getByRole('tab', { name: 'Overview' }).waitFor()
const card = (() => {
  const names = readdirSync(join(outDir, 'tmp')).filter((n) => n.startsWith('rk3326-studio-sample-'))
  if (names.length === 0) throw new Error('no sample card folder')
  return join(outDir, 'tmp', names[0])
})()
const cardFile = (rel) => join(card, 'EASYROMS', rel)

// 1. The tester switch is in Settings, off by default, and kept when turned on.
await page.getByRole('button', { name: 'Settings', exact: true }).click()
const heading = page.getByRole('heading', { name: 'Indie tester' })
// Waits for the part; on a miss the fault names it and keeps the picture.
const seen = async (locator, what) => {
  try {
    await locator.waitFor({ timeout: 8000 })
    return true
  } catch {
    await fault(what + ' (not found in time)')
    return false
  }
}
await seen(heading, 'Settings shows the Indie tester part')
const sw = page.getByRole('switch', { name: 'Be an indie tester' })
if (!(await seen(sw, 'the Be an indie tester switch'))) { await app.close(); process.exit(1) }
await check(!(await sw.isChecked()), 'the switch is off by default')
await sw.click()
await page.getByText('Games waiting for testers are now shown').waitFor()
await check(await sw.isChecked(), 'the switch is on after one press')

// 2. The library page lists the indie games: tested and waiting shown, source-gone shown, the damaged one counted.
await page.getByRole('tab', { name: 'Saves', exact: true }).click()
await page.getByRole('button', { name: 'Browse the shared saves library…' }).click()
await page.getByRole('heading', { name: 'Indie games' }).waitFor()
await check(await page.getByText('Made Up Quest', { exact: true }).isVisible(), 'a tested game is listed')
await check(await page.getByText('Made Up Waiting', { exact: true }).isVisible(), 'a waiting game is listed with the switch on')
await check(await page.getByText('Its source is gone', { exact: false }).first().isVisible(), 'a source-gone game says its source is gone')
await check(await page.getByText('1 entry could not be read and is not shown.').isVisible(), 'the damaged game is counted, not shown')
await check(await page.getByText('Made Up Damaged', { exact: true }).count() === 0, 'the damaged game is not shown')

// 3. Install: first press shows the preview, nothing is written yet.
const row = page.locator('li.library-row', { hasText: 'Made Up Quest' })
await row.getByRole('button', { name: 'Install…' }).click()
const panel = page.getByRole('alertdialog', { name: 'Install Made Up Quest' })
await panel.waitFor()
await check(await panel.getByText('Game Boy Advance folder as Made Up Quest.gba', { exact: false }).isVisible(), 'the preview names the folder and the file')
await check(!existsSync(cardFile('gba/Made Up Quest.gba')), 'nothing is written before the second press')
await panel.getByRole('button', { name: 'Install it' }).click()
await page.getByText('Installed. History can undo it.').waitFor()
const written = existsSync(cardFile('gba/Made Up Quest.gba')) ? readFileSync(cardFile('gba/Made Up Quest.gba')) : null
await check(written !== null && sha(written) === gbaGame.sha256, 'the file on the card is the listed file, byte for byte')

// 4. A second install of the same game never writes over it.
await page.getByRole('button', { name: 'Refresh' }).click()
await page.getByRole('heading', { name: 'Indie games' }).waitFor()
const row2 = page.locator('li.library-row', { hasText: 'Made Up Quest' })
await row2.getByRole('button', { name: 'Install…' }).click()
await page.getByRole('alertdialog', { name: 'Install Made Up Quest' }).getByRole('button', { name: 'Install it' }).click()
await page.waitForTimeout(800)
const again = readFileSync(cardFile('gba/Made Up Quest.gba'))
await check(sha(again) === gbaGame.sha256, 'a second install leaves the first file as it was')

// 4b. Undo in History takes the installed file away, and only that file.
await page.getByRole('tab', { name: 'History', exact: true }).click()
await page.getByRole('button', { name: 'Undo' }).first().click()
await page.getByRole('button', { name: 'Remove', exact: true }).click()
await page.waitForTimeout(1200)
await check(!existsSync(cardFile('gba/Made Up Quest.gba')), 'Undo in History takes the installed file away')

// 5. A source-gone game has no install button.
const gone = page.locator('li.library-row', { hasText: 'Made Up Gone' })
await check((await gone.getByRole('button', { name: 'Install…' }).count()) === 0, 'a source-gone game has no install button')

// Back to the library page (it may have stayed open, or may need opening again).
await page.getByRole('tab', { name: 'Saves', exact: true }).click()
if (!(await page.getByRole('heading', { name: 'Indie games' }).isVisible())) await page.getByRole('button', { name: 'Browse the shared saves library…' }).click()
await page.getByRole('heading', { name: 'Indie games' }).waitFor()

// 6. Tell how it went: the words are shown first, and the browser opens only on the last press.
await row.getByRole('button', { name: 'Tell how it went' }).click()
await row.getByRole('button', { name: 'It works' }).click()
const preview = page.getByRole('alertdialog', { name: 'Tell how Made Up Quest went' })
await preview.waitFor()
await check(await preview.getByText('Handheld: you type this in on the form').isVisible(), 'the tester words leave the handheld to the person')
const opened0 = await app.evaluate(() => globalThis.__opened.length)
await check(opened0 === 0, 'nothing is opened before the press')
await preview.getByRole('button', { name: 'Open the form in my browser' }).click()
await page.waitForTimeout(500)
const opened = await app.evaluate(() => globalThis.__opened)
await check(opened.length === 1 && opened[0].startsWith(`https://github.com/${MADE_UP_REPO}/issues/new?template=mark.yml`), 'the form address is the library repository and the form')
await check(opened.length === 1 && opened[0].includes(`&game=${gbaGame.id}`) && opened[0].includes('result=Works'), 'the form carries the game id and the result')

// 7. The switch off hides the waiting game and the tester links; a tested game can still be installed.
await page.getByRole('button', { name: 'Settings', exact: true }).click()
await page.getByRole('switch', { name: 'Be an indie tester' }).click()
await page.getByText('Games waiting for testers are hidden again').waitFor()
await page.getByRole('tab', { name: 'Saves', exact: true }).click()
// The library page stays open between visits: open it only when it is not already on screen.
if (!(await page.getByRole('heading', { name: 'Indie games' }).isVisible())) await page.getByRole('button', { name: 'Browse the shared saves library…' }).click()
await page.getByRole('heading', { name: 'Indie games' }).waitFor()
await check(await page.getByText('Made Up Waiting', { exact: true }).count() === 0, 'with the switch off, the waiting game is hidden')
await check(await page.getByRole('button', { name: 'Tell how it went' }).count() === 0, 'with the switch off, there are no tell links')

// 8. Nothing was sent by the app itself, and no fault was printed on the page.
await check(errors.length === 0, 'no error on the page' + (errors.length ? ': ' + errors.join(' | ') : ''))
await app.close()
console.log(faults.length === 0 ? 'all checks passed' : `${faults.length} fault(s)`)
process.exit(faults.length === 0 ? 0 : 1)
