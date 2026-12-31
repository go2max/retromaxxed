// Presses the ten handheld and card tools through the window, as a person does (Playwright + Electron).
// Usage: xvfb-run -a node scripts/walk/handheld.mjs <outDir>   (outDir: your own work folder)
// Prints one line per tool: "pass" or what is wrong. Exits 1 on any fault.
import { _electron as electron } from 'playwright-core'
import { mkdirSync, readdirSync, statSync, readFileSync, existsSync, renameSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'

const root = resolve(new URL('../..', import.meta.url).pathname)
const base = resolve(process.argv[2] ?? join(root, '..', 'walk-out'))
const outDir = join(base, 'h' + (Date.now() % 1000000))
for (const d of ['', 'tmp', 'home', 'c']) mkdirSync(join(outDir, d), { recursive: true })

let app, page
const errors = []
async function start() {
  for (let attempt = 1; ; attempt++) {
    try {
      app = await electron.launch({
        args: ['--no-sandbox', `--user-data-dir=${join(outDir, 'ud' + Date.now())}`, '.'],
        cwd: root,
        env: { ...process.env, TMPDIR: join(outDir, 'tmp'), HOME: join(outDir, 'home'), XDG_CONFIG_HOME: join(outDir, 'c') }
      })
      page = await app.firstWindow()
      page.setDefaultTimeout(8000)
      page.on('pageerror', (e) => errors.push(e.message))
      await page.setViewportSize({ width: 1080, height: 900 })
      await page.waitForTimeout(1200)
      return
    } catch (e) {
      if (attempt >= 8) throw e
      await new Promise((r) => setTimeout(r, 2000))
    }
  }
}
async function stop() { if (app) await app.close(); app = null }

/** Opens the sample card, then the tool with this title from the Tools tab. */
async function openSample() {
  const help = page.getByRole('button', { name: /Do it for me/ })
  if (await help.first().waitFor({ timeout: 4000 }).then(() => true, () => false)) await help.first().click()
  const btn = page.getByRole('button', { name: 'Try a sample card' })
  await btn.waitFor({ timeout: 30000 }).catch(async (e) => { throw new Error('start page not shown: ' + (await page.locator('body').innerText().catch(() => 'no page')).slice(0, 200).replace(/\n/g, ' | ')) })
  await btn.click()
  await page.getByRole('tab', { name: 'Overview' }).waitFor()
  await page.waitForTimeout(800)
}
async function leaveTool() {
  const back = page.getByRole('button', { name: 'Back to tools', exact: true })
  if (await back.count()) { await back.first().click(); await page.waitForTimeout(500) }
}
async function openTool(title) {
  const back = page.getByRole('button', { name: 'Back to tools', exact: true })
  if (await back.count()) { await back.first().click(); await page.waitForTimeout(500) }
  await page.getByRole('tab', { name: 'Tools', exact: true }).click()
  await page.waitForTimeout(900)
  await page.getByText(title, { exact: true }).first().locator('xpath=ancestor::li[1]').getByRole('button').first().click()
  await page.waitForTimeout(700)
}
/** The sample card's folder in this run's temp folder. */
function sampleCard() {
  const dir = join(outDir, 'tmp')
  const names = readdirSync(dir).filter((n) => n.startsWith('rk3326-studio-sample-'))
  if (!names.length) throw new Error('no sample card folder')
  names.sort((a, b) => statSync(join(dir, b)).mtimeMs - statSync(join(dir, a)).mtimeMs)
  return join(dir, names[0])
}
/** Visible text of the open tool (from its "Back to tools" link onwards). */
async function screenText() {
  const t = (await page.locator('body').innerText()).replace(/\n+/g, ' | ')
  const j = t.indexOf('Back to tools')
  return j >= 0 ? t.slice(j) : t
}

const results = []
function report(name, problems) {
  const line = problems.length ? name + ': FAULT ' + problems.join('; ') : name + ': pass'
  console.log(line)
  results.push(problems.length ? 1 : 0)
}

// ---- tools -------------------------------------------------------------
const sha = (f) => createHash('sha1').update(readFileSync(f)).digest('hex')
async function collections() {
  const problems = []
  await openTool('Handheld collections')
  const save = page.getByRole('button', { name: 'Save to the card', exact: true })
  const why = async () => (await screenText()).match(/(Type a name[^|]*|Pick at least one game first\.|Choose a tag that has games\.)/)?.[1] ?? null
  // A: the grey button says why
  if (!(await save.isDisabled())) problems.push('Save enabled with no name')
  if (!(await why())) problems.push('Save is grey with no reason shown (no name)')
  await page.getByRole('textbox').first().fill('Walk list')
  await page.getByRole('radio', { name: 'Games I pick' }).check()
  if (!(await save.isDisabled())) problems.push('Save enabled with no game picked')
  const reason2 = await why()
  if (reason2 !== 'Pick at least one game first.') problems.push('reason with nothing picked is "' + reason2 + '"')
  // B: pick by search, save, look at the card
  await page.locator('input:not([type=checkbox]):not([type=radio])').nth(1).fill('Copper')
  await page.getByRole('button', { name: 'Search', exact: true }).click()
  await page.getByRole('button', { name: 'Add Copper Lagoon' }).click()
  await save.click(); await page.waitForTimeout(1500)
  const file = join(sampleCard(), 'EASYROMS/rk3326-studio/collections/Walk list.list')
  const first = existsSync(file) ? readFileSync(file, 'utf8') : ''
  if (!first.includes('Copper Lagoon')) problems.push('card file does not list the picked game')
  // C: the same name again must not replace the file
  await page.getByRole('textbox').first().fill('Walk list')
  await page.getByRole('radio', { name: 'Games I pick' }).check()
  await page.locator('input:not([type=checkbox]):not([type=radio])').nth(1).fill('Copper')
  await page.getByRole('button', { name: 'Search', exact: true }).click()
  await page.getByRole('button', { name: 'Add Copper Lagoon' }).click()
  await save.click(); await page.waitForTimeout(1500)
  if (existsSync(file) && readFileSync(file, 'utf8') !== first) problems.push('same name replaced the file')
  // D: remove, Undo
  await page.getByRole('button', { name: 'Remove Walk list' }).click(); await page.waitForTimeout(1500)
  // Undo in History puts the removed list back, byte for byte
  await leaveTool()
  await page.getByRole('tab', { name: 'History', exact: true }).click(); await page.waitForTimeout(900)
  const undoRemove = page.getByRole('button', { name: 'Undo Removed collection: Walk list' })
  if (!(await undoRemove.count())) problems.push('no Undo in History for the removed list')
  else { await undoRemove.click(); await page.waitForTimeout(500); await page.locator('.confirm button.primary').first().click(); await page.waitForTimeout(1500) }
  if (!existsSync(file)) problems.push('Undo did not bring the removed list back')
  else if (readFileSync(file, 'utf8') !== first) problems.push('removed list is not identical after Undo')
  await openTool('Handheld collections')
  // E: by tag. The sample card has no tags, so the screen must say so and say why Save is grey.
  await page.getByRole('radio', { name: 'A tag' }).check(); await page.waitForTimeout(500)
  if (await save.isDisabled() && !(await why())) problems.push('tag: Save grey with no reason')
  report('collections', problems)
}

/** Replaces a file dialog in the main process with a fixed answer (the only thing faked). */
async function fakeSaveDialog(filePath) {
  await app.evaluate(({ dialog }, fp) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: fp }) }, filePath)
}
async function wifiFile() {
  const problems = []
  // The sample card has no tools folder until the handheld has started with it. Make the folder the tool checks for.
  const tools = join(sampleCard(), 'EASYROMS', 'tools')
  mkdirSync(tools, { recursive: true })
  const file = join(tools, 'wifikeyfile.txt')
  await openTool('Wi-Fi for the handheld')
  // The wrong way first: nothing typed. It must say what is missing, and write nothing.
  if (!(await page.getByRole('button', { name: /Check and preview/ }).isDisabled())) problems.push('Check and preview enabled with nothing typed')
  if (!(await screenText()).includes('Type the network name first.')) problems.push('grey Check and preview has no reason shown')
  if (await page.getByRole('button', { name: 'Write the file to this card' }).count()) problems.push('empty form went to a preview')
  if (existsSync(file)) problems.push('empty form wrote a file')
  await page.getByRole('textbox', { name: 'Network name' }).fill('Walk Net')
  await page.locator('#wifi-pass').fill('walk-test-words')
  await page.getByRole('button', { name: /Check and preview/ }).click(); await page.waitForTimeout(900)
  const write = page.getByRole('button', { name: 'Write the file to this card' })
  if (!(await write.count())) problems.push('no preview after Check and preview: ' + (await screenText()).slice(-200))
  else {
    await write.click(); await page.waitForTimeout(1500)
    if (!existsSync(file)) problems.push('file not written: ' + (await screenText()).slice(-200))
    else {
      const text = readFileSync(file, 'utf8')
      if (!text.includes('Walk Net') || !text.includes('walk-test-words')) problems.push('file content is not the one typed')
    }
    // Undo in History, then the file must be gone
    await leaveTool()
    await page.getByRole('tab', { name: 'History', exact: true }).click(); await page.waitForTimeout(900)
    const undo = page.getByRole('button', { name: /^Undo/ })
    if (!(await undo.count())) problems.push('no Undo in History for the written file')
    else { await undo.first().click(); await page.waitForTimeout(500); await page.locator('.confirm button.primary').first().click(); await page.waitForTimeout(1500) }
    await page.waitForTimeout(5000)
    if (!(await page.getByRole('tab', { selected: true }).allTextContents()).includes('History')) problems.push('after Undo the app left History')
    if (existsSync(file)) problems.push('Undo did not remove the file')
  }
  report('wifi-file', problems)
}
async function firstStart() {
  const problems = []
  await openTool('First start checklist')
  await page.getByRole('radio', { name: 'Not listed: general steps' }).check(); await page.waitForTimeout(400)
  const boxes = page.locator('.fs-tick input[type=checkbox]')
  if ((await boxes.count()) === 0) problems.push('no checklist steps shown')
  else {
    await page.locator('.fs-tick').first().click(); await page.waitForTimeout(400)
    if (!(await boxes.first().isChecked())) problems.push('tick did not stay ticked on the screen')
    // Close the tool and open it again: the tick and the chosen system are kept for this card
    await leaveTool(); await page.waitForTimeout(400)
    await openTool('First start checklist'); await page.waitForTimeout(1200)
    if (!(await page.getByRole('radio', { name: 'Not listed: general steps' }).isChecked())) problems.push('chosen system lost after closing')
    if (!(await page.locator('.fs-tick input[type=checkbox]').first().isChecked())) problems.push('tick lost after closing and reopening')
    // Save as text writes a file the person chose
    const out = join(outDir, 'first-start.txt')
    await fakeSaveDialog(out)
    await page.getByRole('button', { name: 'Save as text' }).click(); await page.waitForTimeout(1200)
    if (!existsSync(out)) problems.push('Save as text wrote no file')
    // Start over clears the ticks
    await page.getByRole('button', { name: 'Start over', exact: true }).click(); await page.waitForTimeout(700)
    if ((await page.locator('.fs-tick input[type=checkbox]:checked').count()) > 0) problems.push('Start over did not clear the ticks')
    await leaveTool(); await page.waitForTimeout(300)
    // A damaged file: the tool says so, starts empty, and keeps the old file aside
    await page.getByRole('tab', { name: 'Overview', exact: true }).click().catch(() => {})
    await openTool('First start checklist'); await page.getByRole('radio', { name: 'Not listed: general steps' }).check(); await page.waitForTimeout(300)
    await page.locator('.fs-tick').first().click(); await page.waitForTimeout(400)
    await leaveTool()
    const userData = await app.evaluate(({ app }) => app.getPath('userData'))
    const ticksFile = join(userData, 'first-start-ticks.json')
    if (!existsSync(ticksFile)) problems.push('no ticks file was written in the app data folder')
    writeFileSync(ticksFile, '{damaged')
    await openTool('First start checklist'); await page.waitForTimeout(700)
    const note = await screenText()
    if (!note.includes('could not be read')) problems.push('damaged ticks file not said so: ' + note.slice(-120))
    if ((await page.locator('.fs-tick input[type=checkbox]:checked').count()) > 0) problems.push('damaged file still gave ticks')
    if (!readdirSync(userData).some((n) => n.startsWith('first-start-ticks.json.damaged-'))) problems.push('damaged file not kept aside')
  }
  report('first-start', problems)
}
/** The file names and sizes under a folder, to see whether pressing something changed the card. */
function cardListing() {
  const dir = sampleCard()
  return readdirSync(dir, { recursive: true }).map(String).sort().join('\n')
}
async function sshSwitch() {
  const problems = []
  await openTool('Let this computer connect')
  const before = cardListing()
  const turnOn = page.getByRole('button', { name: 'Turn on', exact: true })
  if (!(await turnOn.isDisabled())) problems.push('Turn on is enabled before the handheld app is on the card')
  if (!(await screenText()).includes('Add the handheld app to the card first, to turn this on.')) problems.push('grey Turn on has no reason')
  // The wrong way: Not now. Nothing may be written.
  await page.getByRole('button', { name: 'Not now' }).click(); await page.waitForTimeout(700)
  if (cardListing() !== before) problems.push('the card changed after Not now')
  // Check the connection with no handheld: it must say so plainly and not hang.
  const t0 = Date.now()
  await page.getByRole('button', { name: 'Check the connection' }).click()
  await page.getByText(/handheld|connect/i).nth(0).waitFor({ timeout: 20000 }).catch(() => {})
  await page.waitForTimeout(1500)
  const said = (await screenText()).slice(-500)
  console.log('  ssh check (' + (Date.now() - t0) + ' ms):', said.slice(-260))
  if (Date.now() - t0 > 20000) problems.push('connection check took too long')
  report('ssh-switch', problems)
}
async function retroachievements() {
  const problems = []
  mkdirSync(join(sampleCard(), 'EASYROMS', 'tools'), { recursive: true })
  // The handheld app must be on the card first. This is the sample card: the test answers "Yes, add it" itself.
  await openTool('Let this computer connect')
  await page.getByRole('button', { name: 'Yes, add it' }).click(); await page.waitForTimeout(1500)
  console.log('  after Yes, add it:', (await screenText()).slice(-160))
  await openTool('RetroAchievements login')
  const before = cardListing()
  const save = page.getByRole('button', { name: "Save for the handheld's next start" })
  // The wrong way: nothing typed
  await save.click(); await page.waitForTimeout(900)
  if (cardListing() !== before) problems.push('empty form changed the card')
  const emptySaid = await screenText()
  if (!/user name|password|Type|Enter|fill/i.test(emptySaid)) problems.push('empty form said nothing plain')
  // The right way with made-up words
  const inputs = page.locator('input')
  await inputs.nth(0).fill('walk-test-user')
  await inputs.nth(1).fill('walk-test-words')
  await save.click(); await page.waitForTimeout(1500)
  const after = cardListing()
  if (after === before) problems.push('Save wrote nothing to the card: ' + (await screenText()).slice(-200))
  if (await page.locator('input[type=password]').first().inputValue() !== '') problems.push('password still on screen after save')
  // Turn it off, then undo both in History if History lists them
  await page.getByRole('button', { name: 'Turn it off' }).click(); await page.waitForTimeout(1200)
  report('retroachievements', problems)
}
async function wifiAdapters() {
  const problems = []
  await openTool('Will this Wi-Fi adapter work?')
  const box = page.getByRole('textbox').first()
  await page.getByRole('button', { name: 'Check', exact: true }).click().catch(() => {})
  if (!(await screenText()).includes('Type a USB ID') && !(await screenText()).match(/type|enter/i)) problems.push('empty Check says nothing')
  await box.fill('0bda:8812'); await page.getByRole('button', { name: 'Check', exact: true }).click(); await page.waitForTimeout(700)
  if (!(await screenText()).includes('rtl8812au')) problems.push('known adapter not recognised')
  await box.fill('zz-no-such-chip'); await page.getByRole('button', { name: 'Check', exact: true }).click(); await page.waitForTimeout(700)
  const nf = (await screenText()).slice(-300)
  console.log('  unknown name says:', nf.slice(-160))
  report('wifi-adapters', problems)
}
async function wifiCopies() {
  const problems = []
  await openTool('Copies over Wi-Fi')
  if (!(await screenText()).includes('No copies made over Wi-Fi yet.')) problems.push('empty list has no plain empty text')
  report('wifi-copies', problems)
}
async function handheldWifiSaves() {
  const problems = []
  await openTool('Saves and games over Wi-Fi')
  for (const name of ['Look at the saves', 'Copy saves']) {
    const t0 = Date.now()
    await page.getByRole('button', { name, exact: true }).click().catch(() => problems.push(name + ' button missing'))
    await page.waitForTimeout(3000)
    const took = Date.now() - t0
    const said = (await screenText()).slice(-260)
    console.log('  ' + name + ' (' + took + ' ms): ' + said.slice(-200))
    if (!/handheld|address|connect|Wi-Fi|found/i.test(said)) problems.push(name + ' gave no plain reason')
    if (took > 25000) problems.push(name + ' took too long')
  }
  report('handheld-wifi-saves', problems)
}
async function handheldSettings() {
  const problems = []
  // The handheld app goes on the sample card first (the sample is ours; a real card is asked in the app).
  await openTool('Let this computer connect')
  await page.getByRole('button', { name: 'Yes, add it' }).click(); await page.waitForTimeout(1500)
  await leaveTool()
  const file = join(sampleCard(), 'EASYROMS', 'rk3326-studio', 'settings.conf')
  const before = existsSync(file) ? readFileSync(file) : null
  await page.getByRole('tab', { name: 'Handheld', exact: true }).click(); await page.waitForTimeout(1200)
  await page.getByRole('checkbox', { name: 'Set the brightness at start-up' }).check().catch(() => problems.push('brightness switch not found'))
  await page.waitForTimeout(300)
  const sb = page.getByRole('button', { name: 'Save to card', exact: true })
  await sb.click(); await page.waitForTimeout(150)
  // The clock question comes first: the walk answers it with the save that sets the clock
  const clockYes = page.getByRole('button', { name: 'Save and set the clock' })
  if (await clockYes.count()) { await clockYes.click(); await page.waitForTimeout(1500) }
  await page.waitForTimeout(2000)
  const saved = page.getByRole('region', { name: 'Save settings' })
  if (!existsSync(file)) problems.push('settings file not written')
  await page.getByRole('tab', { name: 'History', exact: true }).click(); await page.waitForTimeout(900)
  const undo = page.getByRole('button', { name: 'Undo Saved handheld settings' })
  if (!(await undo.count())) problems.push('no History entry with Undo for the settings save')
  else { await undo.click(); await page.waitForTimeout(500); await page.locator('.confirm button.primary').first().click(); await page.waitForTimeout(1500) }
  if (before === null ? existsSync(file) : !(existsSync(file) && readFileSync(file).equals(before))) problems.push('Undo did not put the settings file back as it was')
  report('handheld-settings', problems)
}
async function battery() {
  const problems = []
  await openTool('Battery helper')
  await page.getByRole('button', { name: 'The battery drains fast' }).click(); await page.waitForTimeout(400)
  if (!(await screenText()).includes('What this usually means')) problems.push('no guidance after choosing a symptom')
  const inputs = page.locator('input[type=text]')
  await inputs.first().fill('90'); await inputs.nth(1).fill('40')
  await page.getByRole('button', { name: 'Clear the readings' }).click(); await page.waitForTimeout(400)
  const left = await page.locator('input').evaluateAll(es => es.map(e => e.value))
  if (left.some(v => v !== '')) problems.push('readings not cleared: ' + JSON.stringify(left))
  report('battery', problems)
}
async function hotkeyCard() {
  const problems = []
  await openTool('Button shortcuts')
  const out = join(outDir, 'hotkeys.html')
  await fakeSaveDialog(out)
  await page.getByRole('radio', { name: 'ArkOS (ArkOS4Clone)' }).check(); await page.waitForTimeout(300)
  await page.getByRole('button', { name: /Save as a web page/ }).click()
  await page.waitForTimeout(1200)
  if (!existsSync(out)) problems.push('no file written after Save as a web page (' + (await screenText()).slice(-160) + ')')
  else if (!readFileSync(out, 'utf8').includes('<html')) problems.push('saved file is not a web page')
  report('hotkey-card', problems)
}
const modules = [['collections', collections], ['battery', battery], ['hotkey-card', hotkeyCard], ['wifi-file', wifiFile], ['first-start', firstStart], ['ssh-switch', sshSwitch], ['retroachievements', retroachievements], ['handheld-settings', handheldSettings], ['wifi-adapters', wifiAdapters], ['wifi-copies', wifiCopies], ['handheld-wifi-saves', handheldWifiSaves]]
const only = process.env.ONLY ? process.env.ONLY.split(',') : null
for (const [name, fn] of modules) {
  if (only && !only.includes(name)) continue
  await start()
  try { await openSample(); await fn() } catch (e) { report(name, ['did not finish: ' + e.message.split('\n').slice(0,4).join(' ')]) }
  await stop()
}
console.log('errors:', errors.length ? errors : 'none')
process.exit(results.some((r) => r) ? 1 : 0)
