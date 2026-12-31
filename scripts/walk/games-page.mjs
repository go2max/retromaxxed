// Presses the Games tools through the window, as a person does, on the sample card.
// Prints one line per tool: "pass" or what is wrong. Exits 1 on any fault.
// Run from the repo root after `npx electron-vite build`:  xvfb-run -a node scripts/walk/games.mjs
// Only the open and save dialogs are faked (in the main process). Each run gets its own settings folder.
import { _electron as electron } from 'playwright-core'
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, writeFileSync, statSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const ROOT = resolve(process.cwd())
const WORK = mkdtempSync(join(tmpdir(), 'walk-games-'))
const PACK = join(WORK, 'pack')
mkdirSync(PACK, { recursive: true })
writeFileSync(join(PACK, 'Alpha.gb'), 'GBTEST-ALPHA-0001')
writeFileSync(join(PACK, 'Bravo.gb'), 'GBTEST-BRAVO-0002')
writeFileSync(join(PACK, 'walk.ips'), Buffer.concat([Buffer.from('PATCH'), Buffer.from([0, 0, 0, 0, 1]), Buffer.from('X'), Buffer.from('EOF')]))
writeFileSync(join(PACK, 'fix.ips'), 'PATCHDATA')

const results = []
const pass = (name) => results.push([name, 'pass'])
const fault = (name, why) => results.push([name, 'FAULT: ' + why])

function listTree(root, rel = '') {
  const out = []
  for (const n of readdirSync(join(root, rel), { withFileTypes: true })) {
    const r = rel ? rel + '/' + n.name : n.name
    if (n.isDirectory()) out.push(...listTree(root, r)); else out.push(r)
  }
  return out
}
function sampleDir() {
  const dirs = readdirSync(join(WORK, 'tmp')).filter((n) => n.startsWith('rk3326-studio-sample-'))
  dirs.sort((a, b) => statSync(join(WORK, 'tmp', a)).mtimeMs - statSync(join(WORK, 'tmp', b)).mtimeMs)
  return join(WORK, 'tmp', dirs[dirs.length - 1])
}

const cfg = join(WORK, 'cfg')
mkdirSync(join(WORK, 'tmp'), { recursive: true })
mkdirSync(cfg, { recursive: true })
const app = await electron.launch({
  args: ['--no-sandbox', '--user-data-dir=' + join(WORK, 'ud'), '.'],
  cwd: ROOT,
  env: { ...process.env, TMPDIR: join(WORK, 'tmp'), XDG_CONFIG_HOME: cfg, HOME: cfg }
})
const page = await app.firstWindow()
page.setDefaultTimeout(6000)
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
await page.setViewportSize({ width: 1080, height: 900 })
await page.waitForTimeout(1200)
const setup = page.getByRole('button', { name: /Do it for me/ })
if (await setup.count()) { await setup.first().click(); await page.waitForTimeout(500) }
await page.getByRole('button', { name: 'Try a sample card' }).click()
await page.waitForTimeout(1500)

const body = () => page.evaluate(() => document.body.innerText.replace(/\n+/g, '\n'))
// Waits up to a few seconds for a text to show (a busy machine can take longer than a fixed wait).
const waitText = async (t, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { if ((await body()).includes(t)) return true; await page.waitForTimeout(250) } return false }
const fakeOpen = (paths) => app.evaluate(({ dialog }, fp) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: fp }) }, paths)
const fakeCancel = () => app.evaluate(({ dialog }) => { dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] }) })
const fakeSave = (p) => app.evaluate(({ dialog }, fp) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: fp }) }, p)
const openTool = async (title) => {
  await page.getByRole('tab', { name: 'Tools', exact: true }).click(); await page.waitForTimeout(400)
  await page.locator('li', { has: page.getByText(title, { exact: true }) }).first().locator('button').first().click()
  await page.waitForTimeout(700)
}
const backToTools = async () => { await page.getByRole('button', { name: 'Back to tools' }).click().catch(() => {}); await page.waitForTimeout(400) }
const check = async (name, fn) => {
  try { const why = await fn(); if (why) fault(name, why); else pass(name) } catch (e) { fault(name, String(e.message).split('\n')[0]) }
  await backToTools()
}
const undoFromHistory = async () => {
  await page.getByRole('tab', { name: 'History', exact: true }).click(); await page.waitForTimeout(800)
  await page.locator('button').filter({ hasText: /^Undo$/ }).first().click()
  await page.waitForTimeout(400)
  await page.getByRole('button', { name: /^Put back$|^Remove$|^Undo$/ }).last().click()
  await page.waitForTimeout(2000)
}

