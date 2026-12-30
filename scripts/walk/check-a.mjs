// Presses the "check and repair" tools through the window, as a person does (Playwright + Electron).
// Usage: xvfb-run -a node scripts/walk/check.mjs <outDir>   (outDir: your own work folder, e.g. .../work/walk-check/out)
// Prints one line per tool: "pressed: ..." for a tool pressed through its main action, "opens (not pressed yet)" for one only opened, or "fault: ...". Exits 1 on any fault.
import { _electron as electron } from 'playwright-core'
import { readFileSync, readdirSync, mkdirSync, writeFileSync, rmSync, existsSync, renameSync } from 'node:fs'
import { join, resolve } from 'node:path'

const root = resolve(new URL('../..', import.meta.url).pathname)
const base = resolve(process.argv[2] ?? join(root, '..', 'walk-out'))
// A new folder for each run: the sample card and the app's settings are made fresh here.
// Short name on purpose: the app's lock socket lives under the settings folder, and Unix paths stop at 108 characters.
const outDir = join(base, 'r' + (Date.now() % 1000000))
for (const d of ['', 'tmp', 'home', 'c']) mkdirSync(join(outDir, d), { recursive: true })
const { createHash } = await import('node:crypto')
const { readFileSync: rf, statSync, readdirSync: rd } = await import('node:fs')
/** Every file under a folder, as "relative/path sha1 size", sorted. Used to compare the card before and after. */
function tree(dir, rel = '', out = []) {
  for (const e of rd(join(dir, rel), { withFileTypes: true })) {
    const r = rel ? rel + '/' + e.name : e.name
    if (e.isDirectory()) tree(dir, r, out)
    else if (e.isFile()) out.push(r + ' ' + createHash('sha1').update(rf(join(dir, r))).digest('hex') + ' ' + statSync(join(dir, r)).size)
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
const TOOLS = ['deleted-recovery', 'portmaster-install', 'ports', 'ps1-cards', 'card-capacity', 'check-up',
  'arcade-sets', 'bios-check', 'black-screen', 'card-errors', 'card-health', 'card-speed', 'check-again',
  'game-test-run', 'hardware-compare', 'help-bundle', 'known-problems', 'partition-map', 'portmaster-check',
  'start-up-check', 'verify-games', 'why-no-save']
// ONLY=ports,ps1-cards runs just those (for a quick look while fixing).
const ONLY = process.env.ONLY ? process.env.ONLY.split(',') : null
const titleOf = (id) => {
  const src = readFileSync(join(root, 'src/renderer/src/tools', id, 'tool.tsx'), 'utf8')
  // The tool's own title is the last "title: '...'" or "title: \"...\"" in its file (the export is at the bottom).
  const all = [...src.matchAll(/^\s*title:\s*(['"])(.+?)\1,?\s*$/gm)]
  if (!all.length) throw new Error('no title for ' + id)
  return all[all.length - 1][2]
}

// Electron sometimes dies at start on this shared machine (SIGTRAP): try again, up to eight times.
let app
for (let attempt = 1; !app; attempt++) {
  try {
    app = await electron.launch({
      args: ['--no-sandbox', `--user-data-dir=${join(outDir, 'ud' + Date.now())}`, '.'],
      cwd: root,
      // The app keeps its settings under the config folder and takes one lock there: give this run its own, so it
      // never shares settings or a lock with another run on this machine.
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

/** Shared: the tool's own screen, as one line of text. */
const screenText = async (page) => (await page.locator('section:has(> .tool-head)').first().innerText()).replace(/\s+/g, ' ')
/** Picks a game in a list box by part of its name. */
async function pickOption(page, selector, text) {
  const value = await page.locator(`${selector} option`, { hasText: text }).first().getAttribute('value')
  if (value === null) throw new Error(`no option with "${text}"`)
  await page.locator(selector).selectOption(value)
}

/** Presses "Why won't it save?": check one game with a made-up empty save on the card, then once healthy. */
async function pressWhyNoSave(page) {
  const card = sampleCard()
  const gba = join(card, 'EASYROMS', 'gba')
  const game = 'Copper Lagoon'
  const gameFile = rd(gba).find((n) => n.startsWith(game))
  if (!gameFile) throw new Error('the sample card has no ' + game)
  const save = join(gba, gameFile.replace(/\.[^.]+$/, '') + '.srm')
  // Waits for a NEW verdict: the old one stays on the screen until the check ends.
  const clickCheck = async () => {
    const before = await page.locator('.result-verdict').innerText().catch(() => '')
    await page.getByRole('button', { name: 'Check the card' }).click()
    await page.waitForFunction((old) => { const v = document.querySelector('.result-verdict'); return !!v && v.textContent !== old }, before, { timeout: 15000 })
  }
  const fill = async () => {
    await page.getByRole('radio', { name: "The game's own save" }).check()
    await page.getByRole('radio', { name: 'One game', exact: true }).check()
    await pickOption(page, 'select', game)
    await page.getByRole('radio', { name: 'From the menu (Quit, then Shutdown)' }).check()
  }
  // The wrong way first: no game picked.
  await page.getByRole('radio', { name: 'One game', exact: true }).check()
  await page.getByRole('button', { name: 'Check the card' }).click()
  const nothing = await screenText(page)
  if (!/Choose a game first/.test(nothing)) throw new Error('no game picked: the check gave no plain reason; screen: ' + nothing.slice(0, 200))
  // Healthy card: no save fault for this game.
  await fill()
  await clickCheck()
  const healthy = (await page.locator('.result-verdict').innerText()).trim()
  const healthyText = await screenText(page)
  if (/couldn.t read|could not be read/i.test(healthyText.split('What the check looked at')[0] ?? '')) throw new Error('healthy card: the check says it could not read something: ' + healthy)
  if (/is empty/.test(healthyText)) throw new Error('healthy card: the check says a save is empty: ' + healthy)
  await page.getByRole('button', { name: 'Check again' }).click()
  // One fault: an empty save for that game, made up on the sample card.
  writeFileSync(save, '')
  await fill()
  await clickCheck()
  const faulty = await screenText(page)
  rmSync(save)
  if (!new RegExp(`The save for ${game}.* is empty`).test(faulty)) throw new Error('with an empty save the check did not name it; screen: ' + faulty.slice(faulty.indexOf('Likely') , faulty.indexOf('Likely') + 200))
  return `pressed: no game picked says "Choose a game first"; healthy ${game} says "${healthy}", no couldn't-read; an empty save made up for ${game} is named ("${(await page.locator('.result-verdict').innerText()).trim()}")`
}

/** Presses "BIOS files": check the card as it is, then with a file in the wrong place, then remove it. */
async function pressBios(page) {
  const card = sampleCard()
  const games = join(card, 'EASYROMS')
  const stray = join(games, 'tos.img')
  // Waits for a NEW answer: the previous one stays on the screen until the check ends.
  const check = async () => {
    const before = await screenText(page)
    await page.getByRole('button', { name: /^(Check the BIOS files|Check again)$/ }).click()
    await page.waitForFunction((old) => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent === 'Check again'); return !!b && !b.disabled && document.querySelector('section')?.innerText.replace(/\s+/g, ' ') !== old }, before, { timeout: 15000 }).catch(() => {})
    await page.waitForTimeout(300)
    return screenText(page)
  }
  const healthy = await check()
  if (/couldn.t read|could not be read/i.test(healthy)) throw new Error('healthy card: the check says it could not read something: ' + healthy.slice(0, 300))
  writeFileSync(stray, 'made-up bytes, not a real file\n')
  const faulty = await check()
  rmSync(stray)
  const shownAfter = await check()
  if (rd(games).includes('tos.img')) throw new Error('the made-up file is still on the card')
  return `pressed: healthy card says "${healthy.slice(healthy.indexOf('No problems'), healthy.indexOf('No problems') + 60) || healthy.slice(0, 160)}"; a made-up tos.img on the top of the games folder: ${faulty.slice(faulty.indexOf('tos.img') - 80, faulty.indexOf('tos.img') + 160)}; after removal it says: ${shownAfter.slice(0, 120)}`
}

/** Presses "Check arcade games": pick a made-up list, check a made-up set, then break it, and check again. */
async function pressArcade(page, app) {
  const card = sampleCard()
  const dir = join(card, 'EASYROMS', 'Arcade')
  mkdirSync(dir, { recursive: true })
  const { execFileSync } = await import('node:child_process')
  const { crc32 } = await import('node:zlib')
  const work = join(outDir, 'arcade')
  mkdirSync(work, { recursive: true })
  const roms = { 't1.bin': 'walk-one\n', 't2.bin': 'walk-two\n' }
  const crc = (t) => (crc32(Buffer.from(t)) >>> 0).toString(16).padStart(8, '0')
  const list = join(work, 'walk-list.xml')
  writeFileSync(list, `<?xml version="1.0"?>\n<datafile>\n<header><name>Walk list</name><version>1</version></header>\n<game name="walkset"><description>Walk set</description>\n<rom name="t1.bin" size="${roms['t1.bin'].length}" crc="${crc(roms['t1.bin'])}"/>\n<rom name="t2.bin" size="${roms['t2.bin'].length}" crc="${crc(roms['t2.bin'])}"/>\n</game>\n</datafile>\n`)
  const zipPath = join(dir, 'walkset.zip')
  const makeZip = (names) => {
    rmSync(zipPath, { force: true })
    const src = join(work, 'src')
    rmSync(src, { recursive: true, force: true })
    mkdirSync(src)
    for (const n of names) writeFileSync(join(src, n), roms[n])
    execFileSync('zip', ['-q', '-j', zipPath, ...names.map((n) => join(src, n))])
  }
  makeZip(['t1.bin', 't2.bin'])
  const cardBefore = tree(card).join('\n')
  // The wrong way: a file that is not a game list is refused, with a plain reason.
  const notList = join(work, 'not-a-list.txt')
  writeFileSync(notList, 'hello, this is a note\n')
  await app.evaluate(({ dialog }, p) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] }) }, notList)
  await page.getByRole('button', { name: 'Choose a list' }).click()
  await page.getByText(/doesn.t look like a game list|couldn.t be read|isn.t a file/).first().waitFor({ timeout: 8000 })
  const refused = (await screenText(page)).match(/doesn.t look like a game list|couldn.t be read|isn.t a file/)?.[0]
  await app.evaluate(({ dialog }, p) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] }) }, list)
  await page.getByRole('button', { name: 'Choose a list' }).click()
  await page.getByRole('button', { name: 'Choose another list' }).waitFor({ timeout: 8000 })
  await page.getByRole('button', { name: 'Check the sets' }).click()
  await page.getByText('walkset', { exact: false }).first().waitFor({ timeout: 20000 })
  const healthy = (await screenText(page)).replace(/^.*?Checked against/, 'Checked against')
  const healthySection = healthy.includes('Complete for this list') && !healthy.includes('Needs another file')
  if (!healthySection) throw new Error('a complete set is not shown as complete: ' + healthy.slice(0, 260))
  if (tree(card).join('\n') !== cardBefore) throw new Error('checking the sets changed the card')
  // Break it: the second file is gone from the zip.
  makeZip(['t1.bin'])
  await page.getByRole('button', { name: 'Check the sets' }).click()
  await page.waitForTimeout(800)
  await page.getByText('Needs another file').first().waitFor({ timeout: 20000 })
  const faulty = await screenText(page)
  rmSync(join(work, 'src'), { recursive: true, force: true })
  rmSync(zipPath, { force: true })
  rmSync(dir, { recursive: true, force: true })
  return `pressed: a note picked as a list says "${refused}"; a complete set is shown as "Complete for this list"; with t2.bin gone the set is under "Needs another file"; the card was unchanged by checking; screen: ${faulty.slice(faulty.indexOf('Needs another file'), faulty.indexOf('Needs another file') + 140)}`
}

/** Presses "Check game files": a made-up checksum list for one made-up file, then the file changed, then the list. */
async function pressVerify(page, app) {
  const card = sampleCard()
  const dir = join(card, 'EASYROMS', 'mastersystem')
  const game = join(dir, 'Walk Game (USA).sms')
  mkdirSync(dir, { recursive: true })
  const { crc32 } = await import('node:zlib')
  const work = join(outDir, 'verify')
  mkdirSync(work, { recursive: true })
  const good = 'walk game bytes\n'
  const crc = (t) => (crc32(Buffer.from(t)) >>> 0).toString(16).padStart(8, '0')
  const list = join(work, 'walk-checksums.dat')
  writeFileSync(list, `<?xml version="1.0"?>\n<datafile>\n<header><name>Walk checksums</name><version>1</version></header>\n<game name="Walk Game (USA)"><description>Walk Game</description>\n<rom name="Walk Game (USA).sms" size="${good.length}" crc="${crc(good)}"/>\n</game>\n</datafile>\n`)
  writeFileSync(game, good)
  // The tool looks for consoles when it opens, so the made-up folder is made before it is opened again.
  await page.getByRole('button', { name: 'Back to tools' }).click()
  await page.getByRole('button', { name: 'Open Check game files' }).click()
  await page.getByRole('heading', { level: 2, name: 'Check game files' }).waitFor()
  await app.evaluate(({ dialog }, p) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] }) }, list)
  await page.getByRole('combobox').first().selectOption({ label: 'Sega Master System' })
  // The wrong way: no list yet, so Check games is off.
  if (await page.getByRole('button', { name: 'Check games' }).isEnabled()) throw new Error('Check games is on with no list chosen')
  await page.getByRole('button', { name: 'Choose list file…' }).click()
  await page.getByRole('button', { name: 'Check games' }).waitFor({ timeout: 8000 })
  await page.getByRole('button', { name: 'Check games' }).click()
  await page.getByText('Matches the list').first().waitFor({ timeout: 20000 })
  const healthy = await screenText(page)
  if (!/Matches the list 1 .*Could not be read 0/.test(healthy)) throw new Error('healthy file is not shown as matching, with 0 unreadable: ' + healthy.slice(healthy.indexOf('Results'), healthy.indexOf('Results') + 200))
  // The repair it offers: the same copy under another name. Rename to the list's name, then Undo in History.
  const renamed = join(dir, 'walk game renamed.sms')
  renameSync(game, renamed)
  await page.getByRole('button', { name: 'Check games' }).click()
  await page.getByRole('button', { name: 'Rename to "Walk Game (USA).sms"…' }).waitFor({ timeout: 20000 })
  await page.getByRole('button', { name: 'Rename to "Walk Game (USA).sms"…' }).click()
  await page.getByRole('button', { name: 'Rename', exact: true }).click()
  await page.getByText(/renamed|Renamed|Changed|changed/).first().waitFor({ timeout: 15000 }).catch(() => {})
  await page.waitForTimeout(800)
  const afterRename = rd(dir).join(', ')
  if (!existsSync(game) || existsSync(renamed)) throw new Error('Rename did not put the name back: the folder now has ' + afterRename)
  if (readFileSync(game, 'utf8') !== good) throw new Error('the renamed file is not byte for byte the same')
  await page.getByRole('tab', { name: 'History' }).click()
  await page.getByRole('button', { name: 'Undo' }).first().click()
  await page.getByRole('button', { name: 'Put back', exact: true }).click().catch(() => {})
  await page.waitForTimeout(1500)
  await page.getByRole('tab', { name: 'Tools', exact: true }).click()
  if (!existsSync(renamed) || existsSync(game)) throw new Error('Undo did not bring the name back: the folder now has ' + rd(dir).join(', '))
  if (readFileSync(renamed, 'utf8') !== good) throw new Error('after Undo the file is not byte for byte the same')
  renameSync(renamed, game)
  // The fault: the file's content changes, so it is no longer the copy on the list.
  writeFileSync(game, 'changed bytes, not the same copy\n')
  await page.getByRole('button', { name: 'Check games' }).click()
  await page.getByText('Not on this list').first().waitFor({ timeout: 20000 })
  const faulty = await screenText(page)
  rmSync(dir, { recursive: true, force: true })
  rmSync(work, { recursive: true, force: true })
  return `pressed: with no list Check games is off; a copy renamed by hand is offered \"Rename to ...\", Rename puts the name back, Undo in History puts the renamed file back byte for byte; with the made-up file matching its list it says "Matches the list"; with the file changed it is listed under "Not on this list" (screen: ${faulty.slice(faulty.indexOf('Not on this list'), faulty.indexOf('Not on this list') + 120)})`
}

/** Presses "Check the card for errors" on the sample card's partition. The sample has no real device, so the check must refuse, plainly. */
async function pressCardErrors(page) {
  await page.getByRole('button', { name: 'Check for errors' }).click()
  await page.waitForTimeout(2500)
  const text = await screenText(page)
  const after = text.slice(text.indexOf('Check for errors') + 'Check for errors'.length).trim().slice(0, 260)
  if (!after || /Checking\. This only reads/.test(after)) throw new Error('no answer after a press: ' + after)
  if (/errors found|no errors|Checked and/i.test(after) && !/couldn.t|could not|can.t|isn.t/i.test(after)) throw new Error('the sample has no device, yet the screen claims a result: ' + after)
  return `pressed on the sample partition (no real device, so no check runs): the screen says "${after}"; the error-found path is not pressed (it needs a real FAT or exFAT partition)`
}

/** Presses "Start-up check": the card, a made-up extlinux.conf with a label and no kernel, then a good one, then cancel. */
async function pressStartUp(page, app) {
  const card = sampleCard()
  const work = join(outDir, 'startup')
  mkdirSync(work, { recursive: true })
  const conf = join(work, 'extlinux.conf')
  const bad = 'DEFAULT l0\nLABEL l0\n  APPEND root=/dev/mmcblk0p2\n'
  const good = 'DEFAULT l0\nLABEL l0\n  KERNEL /boot/zImage\n  APPEND root=/dev/mmcblk0p2\n'
  const pick = async (file) => app.evaluate(({ dialog }, p) => { dialog.showOpenDialog = async () => (p ? { canceled: false, filePaths: [p] } : { canceled: true, filePaths: [] }) }, file)
  const screen = async () => (await page.locator('.start-up-check').first().innerText().catch(() => '')).replace(/\s+/g, ' ').trim()
  // The card as it is: it has no start-up partition (only the games partition is on the sample card).
  await page.getByRole('button', { name: 'Check the card' }).click()
  await page.waitForTimeout(1200)
  const cardSays = await screen()
  // Cancel in the file dialog: nothing is shown and nothing breaks.
  await pick(null)
  await page.getByRole('button', { name: 'Check a file…' }).click()
  await page.waitForTimeout(800)
  if (/errors? found|No errors/.test(await screen())) throw new Error('cancelling the file dialog still showed a result')
  // A good file: no error.
  writeFileSync(conf, good)
  await pick(conf)
  await page.getByRole('button', { name: 'Check a file…' }).click()
  await page.getByText(/No errors|errors? found/).first().waitFor({ timeout: 10000 })
  const goodSays = await screen()
  if (!/No errors or warnings|No errors\./.test(goodSays)) throw new Error('a good file is not shown as clean: ' + goodSays.slice(0, 160))
  // The fault: a label with no kernel line.
  writeFileSync(conf, bad)
  await pick(conf)
  await page.getByRole('button', { name: 'Check a file…' }).click()
  await page.getByText(/errors? found/).first().waitFor({ timeout: 10000 })
  const badSays = await screen()
  rmSync(work, { recursive: true, force: true })
  if (!/LABEL l0 has no KERNEL line/.test(badSays)) throw new Error('the label with no kernel is not named: ' + badSays.slice(0, 200))
  return `pressed: card says "${cardSays.slice(0, 140)}"; cancel shows nothing; a good file says "${goodSays.slice(0, 60)}"; a label with no kernel line says "${badSays.slice(badSays.indexOf('error'), badSays.indexOf('error') + 90)}"`
}

/** Presses "Black screen helper": the wrong way (nothing chosen), the healthy sample, then a start-up list that asks for a missing file. */
async function pressBlackScreen(page) {
  const card = sampleCard()
  const ini = join(card, 'BOOT', 'boot.ini')
  const original = readFileSync(ini, 'utf8')
  // Waits for a NEW answer: the old one stays on the screen until the check ends, so wait for the button to be busy and free again.
  const check = async () => {
    const before = await page.locator('.bs-result, .bs-note').first().innerText().catch(() => '')
    await page.getByRole('button', { name: 'Check the card' }).click()
    await page.waitForFunction((old) => { const r = document.querySelector('.bs-result, .bs-note'); return !!r && r.innerText !== old && !document.querySelector('button[type=submit]')?.disabled }, before, { timeout: 15000 })
    return (await page.locator('.bs-result, .bs-note').first().innerText()).replace(/\s+/g, ' ').trim()
  }
  const refused = await check()
  if (!/Choose what you see and what changed/.test(refused)) throw new Error('nothing chosen: no plain reason; screen: ' + refused.slice(0, 160))
  await page.getByRole('radio', { name: 'Nothing at all' }).check()
  await page.getByRole('radio', { name: 'Nothing that I know of' }).check()
  const healthy = await check()
  if (/asks for files that are not on the card|cannot be read|no start-up list/.test(healthy)) throw new Error('the sample card is said to have a fault: ' + healthy.slice(0, 200))
  // The fault: the start-up list asks for a hardware file that is not on the card.
  writeFileSync(ini, original.replace('rk3326-r35s-linux.dtb', 'rk3326-r35s-wrong.dtb'))
  const faulty = await check()
  writeFileSync(ini, original)
  const back = await check()
  if (!/asks for files that are not on the card/.test(faulty) || !/rk3326-r35s-wrong\.dtb/.test(faulty)) throw new Error('the missing file is not named: ' + faulty.slice(0, 260))
  if (readFileSync(ini, 'utf8') !== original) throw new Error('boot.ini was not put back')
  return `pressed: nothing chosen says "${refused.slice(0, 80)}"; the sample is said to be complete (not a fault); a start-up list asking for rk3326-r35s-wrong.dtb says "${faulty.slice(0, 150)}"; after putting the file back it says "${back.slice(0, 60)}"`
}

/** Presses "Card check-up": Start the check, read the screen, then Save the report (the file dialog is replaced). */
async function pressCheckUp(page, app) {
  const work = join(outDir, 'checkup')
  mkdirSync(work, { recursive: true })
  const target = join(work, 'card-check-up.txt')
  const pickSave = async (file) => app.evaluate(({ dialog }, p) => { dialog.showSaveDialog = async () => (p ? { canceled: false, filePath: p } : { canceled: true }) }, file)
  // The fault first: the start-up list asks for a hardware file that is not on the card. The check must say so.
  const card = sampleCard()
  const ini = join(card, 'BOOT', 'boot.ini')
  const original = readFileSync(ini, 'utf8')
  writeFileSync(ini, original.replace('rk3326-r35s-linux.dtb', 'rk3326-r35s-wrong.dtb'))
  await page.getByRole('button', { name: 'Start the check' }).click()
  await page.getByRole('button', { name: 'Save the report' }).waitFor({ timeout: 240000 })
  const faultyScreen = await screenText(page)
  writeFileSync(ini, original)
  // The check has no start-up step, but its Screen files step should not say Fine when the start-up file in use is missing.
  const missedStartUp = !/rk3326-r35s-wrong\.dtb|not on the card|missing/i.test(faultyScreen)
  const screenFine = (faultyScreen.match(/Screen files (\S+)/) ?? [])[1] ?? '?'
  await page.getByRole('button', { name: 'Check again' }).click()
  await page.getByRole('button', { name: 'Save the report' }).waitFor({ timeout: 240000 })
  const screen = await screenText(page)
  if (readFileSync(ini, 'utf8') !== original) throw new Error('boot.ini was not put back')
  // Cancel first: nothing is written.
  await pickSave(null)
  await page.getByRole('button', { name: 'Save the report' }).click()
  await page.waitForTimeout(800)
  if (existsSync(target)) throw new Error('cancel in the save dialog still wrote a file')
  await pickSave(target)
  await page.getByRole('button', { name: 'Save the report' }).click()
  await page.getByText(/saved|Saved|report was saved|Report saved/).first().waitFor({ timeout: 15000 }).catch(() => {})
  if (!existsSync(target)) throw new Error('Save the report wrote no file')
  const file = readFileSync(target, 'utf8')
  const lines = file.split('\n')
  // What the screen promised: each step's title and its verdict word appear in the file, and the file names the ticks.
  const steps = lines.filter((l) => /^\d+\. .+: /.test(l))
  if (steps.length === 0) throw new Error('the report has no steps: ' + file.slice(0, 200))
  const missing = steps.filter((l) => !screen.includes(l.replace(/^\d+\. /, '').split(': ')[0]))
  if (missing.length) throw new Error('report step not on the screen: ' + missing[0])
  if (!/Your own answers \(\d+ of \d+ ticked\)/.test(file)) throw new Error('the report does not say how many own checks were ticked')
  // No folder name of this computer: no absolute path, no home folder, no temp folder.
  const leaks = [outDir, '/tmp/', '/home/', '/root/', 'rk3326-studio-sample-', 'RetroMaxxed/', 'C:\\'].filter((x) => file.includes(x))
  if (leaks.length) throw new Error('the report names a folder of this computer: ' + leaks.join(', '))
  rmSync(work, { recursive: true, force: true })
  const missed = missedStartUp ? `fault: with the start-up file missing (boot.ini loads rk3326-r35s-wrong.dtb, which is not on the card), the check's Screen files step says "${screenFine}" and names nothing (not fixed in this run: the check reads the hardware files on the card, not the file boot.ini loads). ` : ''
  return `${missed}pressed: with a start-up file missing the check ${missedStartUp ? 'does not name it' : 'names it'}; Start the check gave ${steps.length} steps; Cancel writes nothing; Save the report wrote a file whose ${steps.length} step lines are on the screen, with the own-checks count and no computer folder name`
}

const PRESS = { 'why-no-save': pressWhyNoSave, 'bios-check': pressBios, 'arcade-sets': pressArcade, 'verify-games': pressVerify, 'card-errors': pressCardErrors, 'start-up-check': pressStartUp, 'black-screen': pressBlackScreen, 'check-up': pressCheckUp }
const THESE = ['why-no-save', 'bios-check', 'arcade-sets', 'verify-games', 'card-errors', 'start-up-check', 'black-screen', 'check-up']

const results = []
let faults = 0
for (const id of ONLY ?? THESE) {
  const title = titleOf(id)
  const before = errors.length
  let line
  try {
    await page.getByRole('button', { name: `Open ${title}` }).click()
    const heading = page.getByRole('heading', { level: 2, name: title })
    await heading.waitFor({ timeout: 6000 })
    await page.waitForTimeout(400)
    if (PRESS[id]) {
      try {
        line = await PRESS[id](page, app)
      } catch (e) {
        line = 'fault: ' + String(e.message).split('\n')[0]
        await page.screenshot({ path: join(outDir, `${id}-fault.png`) })
      }
    }
    const body = (await page.locator('section:has(> .tool-head)').first().innerText()).trim()
    await page.screenshot({ path: join(outDir, `${id}.png`) })
    const newErrors = errors.slice(before)
    if (line === undefined) {
      if (body.length < title.length + 10) line = 'fault: the tool opened with almost no text'
      else if (newErrors.length) line = 'fault: page error: ' + newErrors[0]
      else line = 'opens (not pressed yet)'
    } else if (newErrors.length && !line.startsWith('fault')) line = 'fault: page error: ' + newErrors[0]
    await page.getByRole('button', { name: 'Back to tools' }).click()
  } catch (e) {
    line = 'fault: ' + String(e.message).split('\n')[0]
    await page.keyboard.press('Escape').catch(() => {})
  }
  if (line.startsWith('fault')) faults++
  results.push(line)
  console.log(`${id}: ${line}`)
}
await app.close()
console.log(`${results.filter((r) => r.startsWith('pressed')).length} pressed, ${faults} fault(s)`)
process.exit(faults ? 1 : 0)
