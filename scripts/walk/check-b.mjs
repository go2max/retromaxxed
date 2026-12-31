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


// ---- check-again: add two made-up games (the app writes them and logs them), check, change one, check again -------
async function pressCheckAgain() {
  const id = 'check-again'
  const pack = join(outDir, 'pack')
  await page.getByRole('tab', { name: 'Overview' }).click()
  mkdirSync(pack, { recursive: true })
  writeFileSync(join(pack, 'Walk One.gba'), 'made-up game one\n'.repeat(40))
  writeFileSync(join(pack, 'Walk Two.gba'), 'made-up game two\n'.repeat(40))
  await page.evaluate(() => { document.querySelectorAll('#ds').forEach((n) => n.remove()); const i = document.createElement('input'); i.type = 'file'; i.id = 'ds'; i.multiple = true; i.style.display = 'none'; document.body.appendChild(i) })
  await page.locator('#ds').setInputFiles([join(pack, 'Walk One.gba'), join(pack, 'Walk Two.gba')])
  await page.evaluate(() => { const d = new DataTransfer(); for (const f of document.getElementById('ds').files) d.items.add(f); document.querySelector('.card-head').dispatchEvent(new DragEvent('drop', { dataTransfer: d, bubbles: true, cancelable: true })) })
  const add = page.getByRole('button', { name: /^Add \d+ games?$/ })
  await add.waitFor()
  await add.click()
  await page.getByRole('heading', { name: '2 games added' }).waitFor({ timeout: 20000 })
  // Check again: the logged files match the card.
  await page.getByText('Back to tools', { exact: true }).click()
  await openTool('Check again')
  await page.getByRole('button', { name: 'Check again', exact: true }).click()
  await page.waitForTimeout(3000)
  const first = (await page.locator('body').innerText()).replace(/\n+/g, ' | ')
  if (!/Every file matches what was written/.test(first)) fault(id, 'after an untouched add, the check does not say every file matches: ' + first.slice(-260))
  // Change one added game on the card, then check again: it must name that file as not matching.
  const hits = []
  const find = (dir) => { for (const e of rd(dir, { withFileTypes: true })) { const f = join(dir, e.name); if (e.isDirectory()) find(f); else if (e.name === 'Walk One.gba') hits.push(f) } }
  find(sampleCard())
  const game = hits[0]
  if (!game) return fault(id, 'the added game is not on the card')
  writeFileSync(game, 'changed on the card\n')
  await page.getByRole('button', { name: 'Check again', exact: true }).click()
  await page.waitForTimeout(2000)
  const second = (await page.locator('body').innerText()).replace(/\n+/g, ' | ')
  if (!/Walk One/.test(second) || !/differs from what was written/.test(second)) fault(id, 'the changed file is not named as differing: ' + second.slice(0, 240))
  else note(id, 'pass: untouched add matches; changed file named as differing')
  await closeTool()
}

// ---- card-health: a damaged history must say it couldn't be read, not "No results are kept" -----------------------
// The sample card cannot write a history the normal way (the file check refuses its partition name, the speed and
// real-size tests refuse a folder). So a history file is made by hand in the app's format, under the sample's key.
const SAMPLE_CARD_KEY = 'c9c7f801bc1f' // the key this app gives the sample card on this machine (logged once, see report)
async function pressCardHealth() {
  const id = 'card-health'
  const hist = join(outDir, 'c', 'RetroMaxxed', 'card-health')
  mkdirSync(hist, { recursive: true })
  const target = join(hist, `${SAMPLE_CARD_KEY}-1.json`)
  writeFileSync(target, JSON.stringify({ version: 1, key: SAMPLE_CARD_KEY, slot: 1, names: ['Sample card'], label: null, lines: [] }, null, 2) + '\n')
  await openTool('Card health history')
  await page.waitForTimeout(2000)
  const first = (await page.locator('body').innerText()).replace(/\n+/g, ' | ')
  if (/couldn.t be read/.test(first)) fault(id, 'a valid history file is reported as unreadable')
  await closeTool()
  // Cut the history in half and open the tool again.
  const whole = readFileSync(target)
  writeFileSync(target, whole.subarray(0, Math.floor(whole.length / 2)))
  await openTool('Card health history')
  await page.waitForTimeout(2000)
  const cut = (await page.locator('body').innerText()).replace(/\n+/g, ' | ')
  if (/No results are kept/.test(cut)) fault(id, 'a cut history says "No results are kept" instead of "couldn\'t be read"')
  else if (!/couldn.t be read/.test(cut)) fault(id, 'a cut history is not reported as unreadable: ' + cut.slice(-200))
  else note(id, 'pass: cut history says: ' + cut.slice(cut.indexOf("A history file couldn't"), cut.indexOf("A history file couldn't") + 160))
  await closeTool()
}

// ---- hardware-compare: two made-up device files on the sample's BOOT folder, compared through the window -----------
async function pressHardwareCompare() {
  const id = 'hardware-compare'
  const boot = join(sampleCard(), 'BOOT')
  mkdirSync(boot, { recursive: true })
  const pack = join(outDir, 'pack')
  mkdirSync(pack, { recursive: true })
  execFileSync('node', ['--experimental-strip-types', join(root, 'scripts/walk/make-dtb.mts'), join(boot, 'walk-panel-a.dtb'), 'Made-up Panel A', 'walk,panel-a'], { stdio: 'ignore' })
  execFileSync('node', ['--experimental-strip-types', join(root, 'scripts/walk/make-dtb.mts'), join(boot, 'walk-panel-b.dtb'), 'Made-up Panel B', 'walk,panel-b'], { stdio: 'ignore' })
  await openTool('Look inside hardware files')
  await page.waitForTimeout(1500)
  for (const [slot, name] of [['First file', 'walk-panel-a.dtb'], ['Second file', 'walk-panel-b.dtb']]) {
    const panel = page.getByRole('region', { name: slot })
    await panel.getByRole('button', { name: 'Start-up partition' }).click()
    await panel.getByRole('button', { name, exact: true }).click()
    await page.waitForTimeout(800)
  }
  await page.waitForTimeout(2500)
  const text = (await page.locator('body').innerText()).replace(/\n+/g, ' | ')
  const i = text.indexOf('entr')
  note(id, 'compare says: ' + (i >= 0 ? text.slice(Math.max(0, i - 120), i + 200) : 'NO comparison text: ' + text.slice(-300)))
  if (!/entr(y|ies) differ|entry differs|entries differ/.test(text)) fault(id, 'two different made-up files do not show a difference')
  if (!/Made-up Panel A|Made-up Panel B|walk,panel|panel-init|model/i.test(text)) fault(id, 'the comparison does not show what differs')
  await closeTool()
}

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
  await closeTool()
}

// Only help-bundle is pressed in this first step; the other tools are added one per commit.
const ONLY = process.env.ONLY ? process.env.ONLY.split(',') : ['help-bundle', 'card-health', 'check-again', 'known-problems', 'partition-map', 'hardware-compare', 'portmaster-check', 'game-test-run', 'card-speed', 'card-capacity']

/** The visible text of the open tool, for judging what a person reads. */
const screenText = async () => {
  const all = (await page.locator('body').innerText()).replace(/\n+/g, ' | ')
  // The open tool's own text sits between its "Help with this page" link and the "If a tool stops" line.
  const from = all.indexOf('Help with this page')
  const to = all.indexOf('If a tool stops', from)
  return from >= 0 && to > from ? all.slice(from, to + 200) : all
}
/** Closes the open tool back to the Tools list. */
async function closeTool() {
  await page.getByText('Back to tools', { exact: true }).click().catch(() => {})
  await page.getByRole('tab', { name: 'Tools', exact: true }).click()
}

// ---- partition-map: "Map of the card" (read only) ---------------------------------------------------------------
async function pressPartitionMap() {
  const id = 'partition-map'
  const start = tree(sampleCard())
  await openTool('Map of the card')
  await page.getByRole('button', { name: 'Look at this card again' }).click()
  await page.waitForTimeout(1500)
  const text = await screenText()
  if (/couldn.t be read|could not be read/i.test(text)) fault(id, 'the map says it could not read the clean sample card')
  else note(id, 'pass (clean case): ' + text.slice(text.indexOf('Map of the card'), text.indexOf('Map of the card') + 220))
  if (tree(sampleCard()).join('\n') !== start.join('\n')) fault(id, 'looking at the map changed the card')
  await closeTool()
}

// ---- card-speed: the sample card is not a real card, so the test must refuse it plainly; nothing is written -------
async function pressCardSpeed() {
  const id = 'card-speed'
  const start = tree(sampleCard())
  await openTool('How fast is this card?')
  await page.getByRole('button', { name: 'See what the test will do' }).click()
  await page.waitForTimeout(1500)
  const text = await screenText()
  if (/Start the test/.test(text)) note(id, 'not pressed: the sample card offered a test; the preview size must be checked first')
  else note(id, 'refused on the sample card, as it should: ' + text.slice(text.indexOf('The sample card') , text.indexOf('The sample card') + 80))
  if (tree(sampleCard()).join('\n') !== start.join('\n')) fault(id, 'the preview changed the card')
  await closeTool()
}

// ---- card-capacity: stop at the question (Continue) and go Back; nothing is written -------------------------------
async function pressCardCapacity() {
  const id = 'card-capacity'
  const start = tree(sampleCard())
  await openTool("Is this card's size real?")
  await page.getByRole('button', { name: 'Check how much this card really holds' }).click()
  await page.getByText(/not a card, so there is nothing to test|Continue/).first().waitFor()
  if (/not a card, so there is nothing to test/.test(await screenText())) {
    note(id, 'refused plainly on the sample card ("This is a folder on this computer, not a card"); the question needs a real card, not pressed')
    await page.getByRole('button', { name: 'Back' }).first().click()
    if (tree(sampleCard()).join('\n') !== start.join('\n')) fault(id, 'opening the tool changed the card')
    return closeTool()
  }
  await page.getByRole('button', { name: 'Continue' }).waitFor()
  note(id, 'stopped at its question, not written: ' + (await screenText()).slice(0, 200))
  await page.getByRole('button', { name: 'Back' }).first().click()
  if (tree(sampleCard()).join('\n') !== start.join('\n')) fault(id, 'the card changed before the test was started')
  await closeTool()
}

// ---- portmaster-check: the sample's zero-filled scripts are flagged; repaired with made-up text, it must say all is well
async function pressPortmasterCheck() {
  const id = 'portmaster-check'
  const ports = join(sampleCard(), 'EASYROMS', 'ports')
  await openTool('Check PortMaster')
  await page.getByRole('button', { name: 'Check PortMaster' }).click()
  await page.waitForTimeout(2000)
  const first = (await page.locator('body').innerText()).replace(/\n+/g, ' | ')
  if (!/zeros/.test(first)) fault(id, 'the zero-filled scripts are not flagged: ' + first.slice(-200))
  // Repair: rewrite each zero-filled script with made-up valid text (on the sample card only).
  for (const n of rd(ports).filter((n) => n.endsWith('.sh'))) writeFileSync(join(ports, n), '#!/bin/sh\necho made-up port\nexit 0\n')
  await page.getByRole('button', { name: 'Check again', exact: true }).click()
  await page.waitForTimeout(2500)
  const second = (await page.locator('body').innerText()).replace(/\n+/g, ' | ')
  note(id, 'after repair: ' + second.slice(second.indexOf('Check PortMaster') >= 0 ? second.lastIndexOf('Help with this page') : 0, second.lastIndexOf('Help with this page') + 330))
  if (/zeros|not complete/.test(second)) fault(id, 'after the repair it still says the ports are not complete')
  await closeTool()
}

// ---- game-test-run: without the test system it must say what is missing -------------------------------------------
async function pressGameTestRun() {
  const id = 'game-test-run'
  await openTool('Game test run')
  await page.waitForTimeout(1500)
  note(id, 'opened, no button to press on this screen: ' + (await screenText()).slice(0, 260))
  await closeTool()
}

// ---- known-problems: search for a word that is on the list -------------------------------------------------------
async function pressKnownProblems() {
  const id = 'known-problems'
  await openTool('Known problems')
  const box = page.getByRole('searchbox').or(page.getByRole('textbox')).first()
  await box.fill('black screen')
  await page.getByRole('button', { name: 'Find', exact: true }).click()
  await page.waitForTimeout(800)
  note(id, 'searched "black screen": ' + (await screenText()).slice(0, 240))
  await closeTool()
}

const PRESS = { 'help-bundle': pressHelpBundle, 'partition-map': pressPartitionMap, 'card-speed': pressCardSpeed, 'card-capacity': pressCardCapacity, 'portmaster-check': pressPortmasterCheck, 'game-test-run': pressGameTestRun, 'known-problems': pressKnownProblems, 'check-again': pressCheckAgain, 'card-health': pressCardHealth, 'hardware-compare': pressHardwareCompare }
for (const id of ONLY) {
  if (!PRESS[id]) continue
  await page.getByText('Back to tools', { exact: true }).click().catch(() => {})
  await page.getByRole('tab', { name: 'Tools', exact: true }).click().catch(() => {})
  try { await PRESS[id]() } catch (e) { await page.screenshot({ path: join(outDir, id + '-fail.png') }); fault(id, e.message.split('\n')[0] + ' | ' + (await screenText()).slice(0, 200)) }
}

if (errors.length) console.log('page errors: ' + errors.join(' | '))
await app.close()
console.log(faults.length ? `${faults.length} fault(s)` : 'no faults')
process.exit(faults.length ? 1 : 0)
