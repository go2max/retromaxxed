// Presses "Add games" through the window, as a person does, on the sample card: a drop on the Games page, "Choose files", Undo.
// Prints one line per case: "pass" or what is wrong. Exits 1 on any fault.
// Run from the repo root after `npx electron-vite build`, one fresh app and sample card per case:
//   for c in a b c d e f g; do ONLY=$c xvfb-run -a node scripts/walk/add-games.mjs <fixtures dir>; done
// (A case leaves what it copies on the card, so the cases do not share one sample card.)
// Fixtures are made-up files, made by scripts/walk/make-add-fixtures.sh. Only the file dialog is faked (in the main
// process). A folder drop hands the drop handler the folder's path. Each run gets its own settings folder.
import { _electron as electron } from 'playwright-core'
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, writeFileSync, statSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const ROOT = resolve(process.cwd())
const WORK = mkdtempSync(join(tmpdir(), 'walk-games-'))
if (!process.argv[2]) { console.log('Usage: node scripts/walk/add-games.mjs <fixtures folder made by scripts/walk/make-add-fixtures.sh>'); process.exit(2) }
const FIX = resolve(process.argv[2])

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


// Setup: the drop handler gets the folder's path when a folder is dropped (a web drop only has its files).
await app.evaluate(({ ipcMain }) => {
  const orig = ipcMain._invokeHandlers.get('games:drop')
  if (!orig) throw new Error('games:drop handler not found')
  ipcMain.removeHandler('games:drop')
  globalThis.__dropPaths = null
  ipcMain.handle('games:drop', (e, id, dropped) => orig(e, id, globalThis.__dropPaths ?? dropped))
})
// Drops files (or, with folder, a folder: `files` must hold one file inside it) on the Games page.
const dropOn = async (files, folder = null) => {
  await app.evaluate((_, f) => { globalThis.__dropPaths = f }, folder ? [folder] : null)
  await page.evaluate(() => { document.querySelectorAll('#ds').forEach((n) => n.remove()); const i = document.createElement('input'); i.type = 'file'; i.id = 'ds'; i.multiple = true; i.style.display = 'none'; document.body.appendChild(i) })
  await page.locator('#ds').setInputFiles(files)
  await page.evaluate(() => { const d = new DataTransfer(); for (const f of document.getElementById('ds').files) d.items.add(f); (document.querySelector('.drop-games') ?? document.querySelector('.importer')).dispatchEvent(new DragEvent('drop', { dataTransfer: d, bubbles: true, cancelable: true })) })
  await app.evaluate(() => { globalThis.__dropPaths = null })
  await page.waitForTimeout(800)
}

await page.getByRole('tab', { name: 'Games', exact: true }).click(); await page.waitForTimeout(700)
const step = (name, why) => (why ? fault(name, why) : pass(name))
// The games folder of the sample card is its EASYROMS partition: paths below are relative to it.
const gamesDir = () => join(sampleDir(), 'EASYROMS')
// The app's own notes on the card (history, repairs) are not games: left out of every list.
const onCard = () => listTree(gamesDir()).filter((x) => !x.startsWith('.rk3326-studio/') && !x.startsWith('rk3326-studio/'))
// Waits (up to ms) until every card path in list is there. Copies take time on a busy machine.
const waitCard = async (list, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { const c = onCard(); if (list.every((w) => c.includes(w))) return true; await page.waitForTimeout(300) } return false }
const cardHas = (rel) => onCard().includes(rel)
const cardNot = (rel) => !cardHas(rel)

// Case (a): a folder with subfolders "gba" and "Super Nintendo", a nested folder, a hidden file and a text file.
if (process.env.ONLY === undefined || process.env.ONLY.includes('a')) {
  const before = onCard()
  await dropOn([join(FIX, 'folder/gba/Mario.gba')], join(FIX, 'folder'))
  let t = await body()
  const bad = []
  if (!t.includes('Game Boy Advance: 3 games')) bad.push('GBA total is not 3 (Mario, Metroid, nested Pokemon)')
  if (!t.includes('Super Nintendo: 1 game')) bad.push('SNES total is not 1')
  if (!/1 other file is left alone/.test(t)) bad.push('left-out line is not "1 other file is left alone."')
  if (!t.includes('Add 4 games')) bad.push('button is not "Add 4 games"')
  step('a: folder plan totals and left-out line', bad.join('; ') || null)
  const add = page.getByRole('button', { name: /^Add \d+ games?$/ })
  await add.click()
  const want = ['gba/Mario.gba', 'gba/Metroid.gba', 'gba/Pokemon.gba', 'snes/Zelda.sfc']
  await waitCard(want)
  await waitText('added', 8000)
  t = await body()
  const card = onCard().filter((x) => !before.includes(x))
  const miss = want.filter((w) => !card.includes(w))
  const extra = card.filter((c) => !want.includes(c))
  step('a: files on the card', [...miss.map((m) => 'missing ' + m), ...extra.map((e) => 'unexpected ' + e)].join('; ') || null)
  step('a: hidden and text files not on the card', [cardHas('gba/.hidden.gba') ? 'hidden copied' : '', card.some((c) => c.endsWith('notes.txt')) ? 'txt copied' : ''].filter(Boolean).join('; ') || null)
  await page.getByRole('tab', { name: 'Tools', exact: true }).click(); await page.waitForTimeout(400)
  await page.getByRole('button', { name: 'Undo' }).first().click().catch(() => {})
  await waitText('Taken back', 8000)
  const afterUndo = onCard().filter((x) => !before.includes(x))
  step('a: Undo takes the games back', afterUndo.length ? 'still on the card: ' + afterUndo.join(', ') : null)
  await page.screenshot({ path: join(WORK, 'a-after.png') })
}
// Adds what is in the plan, checks the card has want (card paths), then takes it back with Undo and checks it is gone.
const addAndUndo = async (name, want) => {
  const before = onCard()
  await page.getByRole('button', { name: /^Add \d+ games?$/ }).click()
  const got = await waitCard(want)
  step(name + ': on the card', got ? null : 'not on the card: ' + want.filter((w) => !onCard().includes(w)).join(', '))
  await page.getByRole('tab', { name: 'Tools', exact: true }).click(); await page.waitForTimeout(400)
  await page.getByRole('button', { name: 'Undo' }).first().click().catch(() => {})
  await waitText('Taken back', 8000)
  const left = onCard().filter((x) => !before.includes(x))
  step(name + ': Undo takes it back', left.length ? 'still on the card: ' + left.join(', ') : null)
  await page.getByRole('tab', { name: 'Games', exact: true }).click(); await page.waitForTimeout(600)
}
const gamesTab = async () => { await page.getByRole('tab', { name: 'Games', exact: true }).click(); await page.waitForTimeout(600) }
// Answers the open question about a file type ("One .zip file: which console is this?") with a console name.
const answer = async (ext, option) => {
  const idx = await page.evaluate((ext) => [...document.querySelectorAll('select')].findIndex((s) => (s.parentElement?.innerText ?? '').includes('One ' + ext + ' file')), ext)
  if (idx < 0) throw new Error('no question for ' + ext)
  await page.locator('select').nth(idx).selectOption({ label: option })
}

// Case (b): zips. One kind of game in a zip; two kinds (asked, then answered); a 7z (asked, then answered).
if (process.env.ONLY === undefined || process.env.ONLY.includes('b')) {
  await gamesTab()
  await dropOn([join(FIX, 'zips/one-kind.zip')])
  console.log('--- b1 ---\n' + (await body()).split('Add these games')[1]?.slice(0, 300))
  await addAndUndo('b1 one kind of game in a zip', ['gba/one-kind.zip'])
  await gamesTab()
  await dropOn([join(FIX, 'zips/two-kinds.zip')])
  await page.waitForTimeout(1500)
  console.log('--- b2 ---\n' + (await body()).slice(-700))
  await answer('.zip', 'Super Nintendo').catch((e) => console.log('b2 answer failed: ' + e.message.split('\n')[0]))
  await page.waitForTimeout(800)
  console.log('--- b2 after answer ---\n' + (await body()).split('Add these games')[1]?.slice(0, 400))
  await addAndUndo('b2 two kinds in a zip, answered', ['snes/two-kinds.zip'])
  await dropOn([join(FIX, 'zips/game.7z')])
  console.log('--- b3 ---\n' + (await body()).split('Open questions')[1]?.slice(0, 300))
  await answer('.7z', 'Game Boy Advance').catch((e) => console.log('b3 answer failed: ' + e.message.split('\n')[0]))
  await page.waitForTimeout(800)
  await addAndUndo('b3 7z, answered', ['gba/game.7z'])
}

// Case (c): a file already on the card, same name, other content. Nothing is overwritten, and it is said plainly.
if (process.env.ONLY === undefined || process.env.ONLY.includes('c')) {
  await gamesTab()
  const original = 'GAMEDATA folder/gba/Mario.gba\n'
  await dropOn([join(FIX, 'folder/gba/Mario.gba')], join(FIX, 'folder'))
  await page.getByRole('button', { name: /^Add \d+ games?$/ }).click()
  await waitCard(['gba/Mario.gba'])
  step('c: first copy is on the card', readFileSync(join(gamesDir(), 'gba/Mario.gba'), 'utf8') === original ? null : 'first copy is not there')
  await gamesTab()
  await dropOn([join(FIX, 'same/Mario.gba')])
  await page.waitForTimeout(800)
  console.log('--- c second drop ---\n' + (await body()).split('Add these games')[1]?.slice(0, 500))
  await page.screenshot({ path: join(WORK, 'c-plan.png') })
  const addBtn = page.getByRole('button', { name: /^Add \d+ games?$/ })
  if (await addBtn.count()) { await addBtn.click(); await page.waitForTimeout(2500) }
  const now = readFileSync(join(gamesDir(), 'gba/Mario.gba'), 'utf8')
  step('c: the card file is not overwritten', now === original ? null : 'card file was changed')
  const tc = await body()
  step('c: said plainly', tc.includes('already on the card, not added') ? null : 'no line saying the file is already on the card')
  await page.getByRole('tab', { name: 'Tools', exact: true }).click(); await page.waitForTimeout(400)
  await page.getByRole('button', { name: 'Undo' }).first().click().catch(() => {})
  await waitText('Taken back', 8000)
  await gamesTab()
}

// Case (d): a .cue with its .bin; a .cue whose .bin is missing.
if (process.env.ONLY === undefined || process.env.ONLY.includes('d')) {
  await gamesTab()
  await dropOn([join(FIX, 'cue/Disc.cue'), join(FIX, 'cue/Disc.bin')])
  await page.waitForTimeout(800)
  await answer('.cue', 'PlayStation').catch((e) => step('d1: answer the .cue question', e.message.split('\n')[0]))
  await page.waitForTimeout(800)
  console.log('--- d1 after answer ---\n' + (await body()).split('Add these games')[1]?.slice(0, 300))
  await addAndUndo('d1 cue with its bin', ['psx/Disc.cue', 'psx/Disc.bin'])
  await gamesTab()
  await dropOn([join(FIX, 'cuenobin/Lonely.cue')])
  await page.waitForTimeout(800)
  await page.locator('summary, button').filter({ hasText: 'Show each file' }).first().click().catch((e) => console.log('show-each-file: ' + e.message.split('\n')[0]))
  await page.waitForTimeout(500)
  const t = await body()
  console.log('--- d2 ---\n' + t.slice(t.indexOf('Add these games'), t.indexOf('Add these games') + 500))
  step('d2: cue without its bin is said plainly', /bin/i.test(t.slice(t.indexOf('Lonely') - 300, t.indexOf('Lonely') + 300)) ? null : 'no reason about the missing .bin shown')
  await page.screenshot({ path: join(WORK, 'd2-plan.png') })
  await gamesTab()
}

// Case (e): Stop in the middle of a large copy (a 1.5 GB made-up file). No half file on the card, the right words, and Add again works.
if (process.env.ONLY === undefined || process.env.ONLY.includes('e')) {
  const BIG = 'Big-Stop-Test.gba'
  const bigOnCard = () => onCard().filter((x) => x.includes('Big-Stop'))
  await gamesTab()
  await dropOn([join(FIX, 'big', BIG)])
  await page.getByRole('button', { name: /^Add \d+ games?$/ }).click()
  const stop = page.getByRole('button', { name: /^Stop/ })
  const sawCopying = await waitText('Copying', 20000)
  step('e: the progress says Copying during the copy', sawCopying ? null : 'the progress line does not say Copying')
  const sawStop = await stop.waitFor({ timeout: 5000 }).then(() => true).catch(() => false)
  step('e: a Stop button shows during the copy', sawStop ? null : 'no Stop button while copying')
  if (sawStop) await stop.click().catch((e) => console.log('stop click: ' + e.message.split('\n')[0]))
  await page.waitForTimeout(3000)
  const t = await body()
  const wordsOk = /stopp|stopped|Stopped|did not finish|not finished|Nothing|nothing/i.test(t)
  step('e: the words say the copy stopped', wordsOk ? null : 'no plain words that the copy stopped')
  const partial = bigOnCard().filter((x) => { const full = join(gamesDir(), x); try { return statSync(full).size !== 1536 * 1024 * 1024 } catch { return false } })
  step('e: no half file on the card', bigOnCard().length && partial.length ? 'half file: ' + partial.join(', ') : null)
  console.log('--- e after stop: card has ' + JSON.stringify(bigOnCard()) + ' ---')
  await page.screenshot({ path: join(WORK, 'e-stopped.png') })
  // Add again: the same file, now to the end.
  // A stopped copy leaves its plan behind: the files are dropped again, as a person would.
  await gamesTab()
  await dropOn([join(FIX, 'big', BIG)])
  await page.getByRole('button', { name: /^Add \d+ games?$/ }).click()
  const done = await waitCard(['gba/' + BIG], 240000)
  step('e: Add again copies the file', done ? null : 'the file is not on the card after Add again')
  const size = done ? statSync(join(gamesDir(), 'gba', BIG)).size : 0
  step('e: the copy is the whole file', size === 1536 * 1024 * 1024 ? null : 'size ' + size)
  await page.getByRole('tab', { name: 'Tools', exact: true }).click(); await page.waitForTimeout(400)
  await page.getByRole('button', { name: 'Undo' }).first().click().catch(() => {})
  await waitText('Taken back', 20000)
  step('e: Undo takes the big file back', bigOnCard().length ? 'still there' : null)
  await gamesTab()
}

// Case (f): a second drop while the first plan is open is planned with it; a drop during a copy waits for it.
if (process.env.ONLY === undefined || process.env.ONLY.includes('f')) {
  await gamesTab()
  await dropOn([join(FIX, 'folder/gba/Mario.gba')])
  await page.waitForTimeout(500)
  await dropOn([join(FIX, 'folder/gba/Metroid.gba')])
  await waitText('Add 2 games', 8000)
  const tf1 = await body()
  console.log('--- f1 plan ---\n' + tf1.split('Add these games')[1]?.slice(0, 260))
  step('f1: second drop joins the open plan', tf1.includes('Add 2 games') ? null : 'the plan does not say Add 2 games after the second drop')
  await page.getByRole('button', { name: /^Add \d+ games?$/ }).click()
  await waitCard(['gba/Mario.gba', 'gba/Metroid.gba'])
  step('f1: both are on the card', ['gba/Mario.gba', 'gba/Metroid.gba'].every((w) => onCard().includes(w)) ? null : 'one of the two is missing')
  await page.getByRole('tab', { name: 'Tools', exact: true }).click(); await page.waitForTimeout(400)
  await page.getByRole('button', { name: 'Undo' }).first().click().catch(() => {})
  await waitText('Taken back', 8000)
  await gamesTab()
  // A drop during a copy: the big file copies; a file dropped meanwhile waits and is planned when the copy ends.
  await dropOn([join(FIX, 'big', 'Big-Stop-Test.gba')])
  await page.getByRole('button', { name: /^Add \d+ games?$/ }).click()
  await waitText('Copying', 20000)
  await dropOn([join(FIX, 'folder/Super Nintendo/Zelda.sfc')], join(FIX, 'folder/Super Nintendo'))
  await page.waitForTimeout(500)
  const tf2 = await body()
  step('f2: a drop during a copy says it waits', tf2.includes('A copy is running') ? null : 'no line saying the drop waits for the copy')
  await waitCard(['gba/Big-Stop-Test.gba'], 240000)
  await page.waitForTimeout(1500)
  const tf3 = await body()
  step('f2: the file dropped during the copy is planned after it', tf3.includes('Super Nintendo: 1 game') || tf3.includes('Add 1 game') ? null : 'the file dropped during the copy is not in a plan afterwards')
  if (await page.getByRole('button', { name: /^Add \d+ games?$/ }).count()) await page.getByRole('button', { name: /^Add \d+ games?$/ }).click()
  await waitCard(['snes/Zelda.sfc'])
  step('f2: it is on the card after the copy', onCard().includes('snes/Zelda.sfc') ? null : 'Zelda.sfc is not on the card')
  await gamesTab()
}

// Case (g): add, Undo, add the same again.
if (process.env.ONLY === undefined || process.env.ONLY.includes('g')) {
  await gamesTab()
  const zelda = join(FIX, 'folder/Super Nintendo/Zelda.sfc')
  await dropOn([zelda])
  await answer('.sfc', 'Super Nintendo')
  await addAndUndo('g1 add then Undo', ['snes/Zelda.sfc'])
  await gamesTab()
  await dropOn([zelda])
  await answer('.sfc', 'Super Nintendo')
  await page.waitForTimeout(600)
  const tg = await body()
  step('g2: the same file is offered again after Undo', tg.includes('Add 1 game') ? null : 'after Undo the file is not offered again')
  await addAndUndo('g2 add the same again', ['snes/Zelda.sfc'])
  await gamesTab()
  await dropOn([zelda])
  await answer('.sfc', 'Super Nintendo')
  await page.getByRole('button', { name: /^Add \d+ games?$/ }).click()
  const back = await waitCard(['snes/Zelda.sfc'])
  step('g3: the last add keeps the file on the card', back ? null : 'not on the card at the end')
  step('g3: the card copy is the same bytes', back && readFileSync(join(gamesDir(), 'snes/Zelda.sfc'), 'utf8') === readFileSync(zelda, 'utf8') ? null : 'card copy differs or is missing')
  await gamesTab()
}

// Closing can hang on this machine: give it 15 seconds, then stop the app's process.
await Promise.race([app.close(), new Promise((r) => setTimeout(r, 15000))])
try { app.process().kill('SIGKILL') } catch {}
for (const [n, r] of results) console.log(n.padEnd(48), r)
console.log('WORK', WORK)
process.exit(results.some(([, r]) => r !== 'pass') ? 1 : 0)
