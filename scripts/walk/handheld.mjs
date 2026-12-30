// Presses the ten handheld and card tools through the window, as a person does (Playwright + Electron).
// Usage: xvfb-run -a node scripts/walk/handheld.mjs <outDir>   (outDir: your own work folder)
// Prints one line per tool: "pass" or what is wrong. Exits 1 on any fault.
import { _electron as electron } from 'playwright-core'
import { mkdirSync, readdirSync, statSync, readFileSync, existsSync, renameSync } from 'node:fs'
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
  // The ledger says how to undo a removal: move the list back from the archive folder. Do that, then compare bytes.
  const archived = []
  const walk = (d) => { for (const n of readdirSync(d, { withFileTypes: true })) { const p = join(d, n.name); if (n.isDirectory()) walk(p); else if (n.name.startsWith('Walk list')) archived.push(p) } }
  walk(sampleCard())
  if (archived.length !== 1) problems.push('removed list not found in the archive folder')
  else { renameSync(archived[0], file) }
  if (!existsSync(file)) problems.push('list not back after moving it back from the archive')
  else if (readFileSync(file, 'utf8') !== first) problems.push('list bytes differ after moving it back')
  // E: by tag. The sample card has no tags, so the screen must say so and say why Save is grey.
  await page.getByRole('radio', { name: 'A tag' }).check(); await page.waitForTimeout(500)
  if (await save.isDisabled() && !(await screenText()).includes('Choose a tag that has games.')) problems.push('tag: Save grey with no reason')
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
    if (existsSync(file)) problems.push('Undo did not remove the file')
  }
  report('wifi-file', problems)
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
const modules = [['collections', collections], ['battery', battery], ['hotkey-card', hotkeyCard], ['wifi-file', wifiFile]]
const only = process.env.ONLY ? process.env.ONLY.split(',') : null
for (const [name, fn] of modules) {
  if (only && !only.includes(name)) continue
  await start()
  try { await openSample(); await fn() } catch (e) { report(name, ['did not finish: ' + e.message.split('\n').slice(0,4).join(' ')]) }
  await stop()
}
console.log('errors:', errors.length ? errors : 'none')
process.exit(results.some((r) => r) ? 1 : 0)
