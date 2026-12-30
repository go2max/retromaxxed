// Presses the nine check tools of group B through the window, as a person does (Playwright + Electron).
// Usage: xvfb-run -a node scripts/walk/check-b.mjs <outDir>   (outDir: your own work folder)
// Prints one line per tool: "pass ..." or "fault: ..." (or "not pressed: <reason>"). Exits 1 on any fault.
import { _electron as electron } from 'playwright-core'
import { mkdirSync, writeFileSync, existsSync, readdirSync as rd, statSync, readFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { userInfo, homedir } from 'node:os'

const root = resolve(new URL('../..', import.meta.url).pathname)
const base = resolve(process.argv[2] ?? join(root, '..', 'walk-out'))
// Short name on purpose: the app's lock socket lives under the settings folder, and Unix paths stop at 108 characters.
const outDir = join(base, 'b' + (Date.now() % 1000000))
for (const d of ['', 'tmp', 'home', 'c']) mkdirSync(join(outDir, d), { recursive: true })

/** Every file under a folder, as "relative/path sha1 size", sorted. Used to compare the card before and after. */
function tree(dir, rel = '', out = []) {
  for (const e of rd(join(dir, rel), { withFileTypes: true })) {
    const r = rel ? rel + '/' + e.name : e.name
    if (e.isDirectory()) tree(dir, r, out)
    else if (e.isFile()) out.push(r + ' ' + createHash('sha1').update(readFileSync(join(dir, r))).digest('hex') + ' ' + statSync(join(dir, r)).size)
  }
  return out.sort()
}
/** The sample card: the newest folder this run's temp folder got from the app. */
function sampleCard() {
  const names = rd(join(outDir, 'tmp')).filter((n) => n.startsWith('rk3326-studio-sample-'))
  if (!names.length) throw new Error('no sample card folder')
  names.sort((a, b) => statSync(join(outDir, 'tmp', b)).mtimeMs - statSync(join(outDir, 'tmp', a)).mtimeMs)
  return join(outDir, 'tmp', names[0])
}

// Electron sometimes dies at start on this shared machine (SIGTRAP): try again, up to eight times.
let app
for (let attempt = 1; !app; attempt++) {
  try {
    app = await electron.launch({
      args: ['--no-sandbox', `--user-data-dir=${join(outDir, 'ud' + Date.now())}`, '.'],
      cwd: root,
      // Own settings folder for this run, so it never shares settings or a lock with another run.
      env: { ...process.env, TMPDIR: join(outDir, 'tmp'), HOME: join(outDir, 'home'), XDG_CONFIG_HOME: join(outDir, 'c') }
    })
  } catch (e) {
    if (attempt >= 8) throw e
    await new Promise((r) => setTimeout(r, 2000))
    console.log(`launch attempt ${attempt} failed, trying again`)
  }
}
const page = await app.firstWindow()
page.setDefaultTimeout(8000)
await page.setViewportSize({ width: 1080, height: 900 })
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
await app.evaluate(({ ipcMain }) => {
  ipcMain.removeHandler('update:get')
  ipcMain.handle('update:get', () => ({ kind: 'none' }))
})
await page.waitForTimeout(1200)
const dismiss = page.getByRole('button', { name: /Not now|Later|Close/ })
if (await dismiss.count()) await dismiss.first().click().catch(() => {})
{ const fix = page.getByRole('button', { name: /Do it for me/ }); if (await fix.count()) await fix.first().click() }
await page.getByRole('button', { name: 'Try a sample card' }).click().catch(async (e) => {
  await page.screenshot({ path: join(outDir, 'start-fail.png') })
  throw e
})
await page.getByRole('tab', { name: 'Overview' }).waitFor()
await page.getByRole('tab', { name: 'Tools', exact: true }).click()

/** Opens a tool from the Tools list by its title. */
async function openTool(title) {
  await page.getByRole('tab', { name: 'Tools', exact: true }).click()
  await page.getByRole('button', { name: 'Open ' + title, exact: true }).click()
}

/** Replaces the save dialog in the main process with one that answers with this path (the only faked thing). */
async function fakeSaveTo(path) {
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath })
  }, path)
}

const results = {}
const faults = []
const note = (id, line) => { results[id] = line; console.log(`${id}: ${line}`) }
const fault = (id, msg) => { faults.push(id); note(id, 'fault: ' + msg) }

// ---- help-bundle -------------------------------------------------------------------------------------------------
/** Presses "Make a help bundle": a made-up leak on the card, the screen's text, the saved zip, and the wrong ways. */
async function pressHelpBundle() {
  const id = 'help-bundle'
  const card = sampleCard()
  // Made-up fault: a start-up file with a Wi-Fi password line. The screen must show it removed, and the zip must not hold it.
  const bootIni = join(card, 'boot.ini')
  writeFileSync(bootIni, 'wifi_password=MADEUPSECRET123\nlanguage=en\n')
  const start = tree(card)
  await openTool('Make a help bundle')
  await page.getByText(/Summary to paste/).first().waitFor()
  const shown = await page.locator('.help-bundle').innerText()
  if (shown.includes('MADEUPSECRET123')) fault(id, 'the screen shows the Wi-Fi password line')
  // Nothing chosen: the save button is disabled.
  for (const box of await page.getByRole('checkbox').all()) await box.uncheck()
  if (await page.getByRole('button', { name: 'Save the zip to this computer' }).isEnabled()) fault(id, 'save is enabled with nothing ticked')
  for (const box of await page.getByRole('checkbox').all()) await box.check()
  // Cancel in the dialog: nothing saved, no message of success.
  const target = join(outDir, 'help-bundle-test.zip')
  await app.evaluate(({ dialog }) => { dialog.showSaveDialog = async () => ({ canceled: true }) })
  await page.getByRole('button', { name: 'Save the zip to this computer' }).click()
  await page.waitForTimeout(1200)
  if (existsSync(target)) fault(id, 'a zip was written after Cancel')
  // The real save.
  await fakeSaveTo(target)
  await page.getByRole('button', { name: 'Save the zip to this computer' }).click()
  await page.getByText(/Saved \d+ files? in one zip/).waitFor()
  if (!existsSync(target)) return fault(id, 'the screen says saved, but no zip is on disk')
  const listing = execFileSync('unzip', ['-Z1', target]).toString()
  const text = execFileSync('unzip', ['-p', target]).toString()
  if (text.includes('MADEUPSECRET123')) fault(id, 'the zip holds the Wi-Fi password line')
  const who = userInfo().username
  if (who && who.length > 2 && text.includes(homedir())) fault(id, 'the zip holds this computer\'s folder path')
  if (text.includes(outDir)) fault(id, 'the zip holds a folder path of this computer')
  if (!listing.includes('summary.txt')) fault(id, 'the zip has no summary.txt: ' + listing.trim())
  if (tree(card).join('\n') !== start.join('\n')) fault(id, 'the card changed while saving the bundle')
  if (!faults.includes(id)) note(id, `pass: saved zip holds ${listing.trim().split('\n').length} entries; password line removed; no folder path; card unchanged`)
  rmSync(target)
  rmSync(bootIni)
}

// Only help-bundle is pressed in this first step; the other tools are added one per commit.
const ONLY = process.env.ONLY ? process.env.ONLY.split(',') : ['help-bundle']
if (ONLY.includes('help-bundle')) {
  try { await pressHelpBundle() } catch (e) { fault('help-bundle', e.message.split('\n')[0]) }
}

if (errors.length) console.log('page errors: ' + errors.join(' | '))
await app.close()
console.log(faults.length ? `${faults.length} fault(s)` : 'no faults')
process.exit(faults.length ? 1 : 0)
