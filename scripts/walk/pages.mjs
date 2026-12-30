// Presses the app's pages through the window, as a person does (Playwright + Electron).
// Usage: xvfb-run -a node scripts/walk/pages.mjs <workDir> [group ...]   (workDir: a SHORT folder of your own, e.g. <scratchpad>/work/wp)
// Groups: saves backup history settings start overview (default: all). Prints one line per step:
// "pass <step>" or "FAIL <step>: what was seen". Exits 1 on any fault.
import { _electron as electron } from 'playwright-core'
import { readFileSync, readdirSync, mkdirSync, statSync, writeFileSync, existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'

const root = resolve(new URL('../..', import.meta.url).pathname)
const base = resolve(process.argv[2] ?? join(root, '..', 'walk-pages-out'))
const GROUPS = process.argv.slice(3).length ? process.argv.slice(3) : ['saves', 'backup', 'history', 'handheld', 'start', 'startWrong', 'pages6']
const faults = []

/** One line per step: "pass" or "FAIL" with what was seen. */
function step(name, ok, seen = '') {
  if (ok) console.log(`pass ${name}`)
  else { faults.push(name); console.log(`FAIL ${name}${seen ? ': ' + seen : ''}`) }
  return ok
}

/** A fresh app with its own settings, temp folder and sample card. Retries the launch, as check.mjs does. */
async function openApp({ dir = null, sample = true } = {}) {
  // Short name on purpose: Chrome's lock socket lives in the temp folder and Unix paths stop at 108 characters.
  const outDir = dir ?? join(base, 'r' + (Date.now() % 1000000))
  for (const d of ['', 'tmp', 'home', 'c']) mkdirSync(join(outDir, d), { recursive: true })
  let app
  for (let attempt = 1; !app; attempt++) {
    try {
      app = await electron.launch({
        args: ['--no-sandbox', `--user-data-dir=${join(outDir, 'ud')}`, '.'],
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
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('update:get')
    ipcMain.handle('update:get', () => ({ kind: 'none' }))
  })
  await page.waitForTimeout(1200)
  const dismiss = page.getByRole('button', { name: /Not now|Later|Close/ })
  if (await dismiss.count()) await dismiss.first().click().catch(() => {})
  const fix = page.getByRole('button', { name: /Do it for me/ })
  if (await fix.count()) await fix.first().click()
  if (sample) {
    await page.getByRole('button', { name: 'Try a sample card' }).click()
    await page.getByRole('tab', { name: 'Overview' }).waitFor()
    await page.waitForTimeout(600)
  }
  return { app, page, errors, outDir }
}

/** The sample card: the folder the app made in this run's temp folder. */
function sampleCard(outDir) {
  const names = readdirSync(join(outDir, 'tmp')).filter((n) => n.startsWith('rk3326-studio-sample-'))
  if (!names.length) throw new Error('no sample card folder')
  names.sort((a, b) => statSync(join(outDir, 'tmp', b)).mtimeMs - statSync(join(outDir, 'tmp', a)).mtimeMs)
  return join(outDir, 'tmp', names[0])
}
/** Every file under a folder, relative, with "/" separators. */
function files(dir, rel = '', out = []) {
  for (const e of readdirSync(join(dir, rel), { withFileTypes: true })) {
    const r = rel ? rel + '/' + e.name : e.name
    if (e.isDirectory()) files(dir, r, out)
    else if (e.isFile()) out.push(r)
  }
  return out.sort()
}
const sha1 = (file) => createHash('sha1').update(readFileSync(file)).digest('hex')
const text = (page) => page.locator('body').innerText()
/** The part of the Backup page that lists the earlier backups and their checks. */
async function backupList(page) {
  const all = await text(page)
  const from = all.indexOf('Earlier backups')
  const to = all.indexOf('Open backup folder', from)
  return from < 0 ? '' : all.slice(from, to > from ? to : undefined)
}

/** Expands the first "Sample game 1" row, whether or not it is already open. */
async function openRow(page) {
  const row = page.locator('.row-button', { hasText: 'Sample game 1' }).first()
  if ((await row.getAttribute('aria-expanded')) !== 'true') await row.click()
  await page.waitForTimeout(700)
}

async function saves() {
  const { app, page, errors, outDir } = await openApp()
  try {
    const card = sampleCard(outDir)
    const target = join(card, 'EASYROMS/gba/Sample game 1.srm')
    const before = sha1(target)
    await page.getByRole('tab', { name: 'Saves', exact: true }).click()
    await page.waitForTimeout(900)
    // Copy: the sample card is not plugged in, so its saves are copied by hand: switch the copies off, then keep now.
    const copies = page.getByRole('checkbox', { name: /Keep a copy of saves/ })
    await copies.uncheck(); await page.waitForTimeout(400)
    await page.getByRole('button', { name: 'Keep copies now' }).click()
    await page.waitForTimeout(2500)
    await copies.check(); await page.waitForTimeout(400)
    const kept = await text(page)
    step('saves: copies of the saves are kept on this computer', /\d+ saves? (are|is) copied here/.test(kept), kept.match(/No saves are copied here yet|\d+ saves? (are|is) copied here/)?.[0] ?? 'no copy line')
    await openRow(page)
    step('saves: the open save shows its copy', (await text(page)).includes('Put this one back'), 'no "Put this one back" under the save')
    // Change the save on the card, as the handheld would, then reopen the page and look again.
    writeFileSync(target, 'changed save 2\n')
    await page.getByRole('tab', { name: 'Overview' }).click(); await page.waitForTimeout(500)
    await page.getByRole('tab', { name: 'Saves', exact: true }).click(); await page.waitForTimeout(1500)
    await openRow(page)
    const versions = await page.getByRole('button', { name: 'Put this one back' }).count()
    step('saves: the older version is listed to put back', versions >= 1, `buttons found: ${versions}`)
    // Compare and put the old one back: the preview must say what changes, then apply.
    await page.getByRole('button', { name: 'Put this one back' }).first().click()
    await page.waitForTimeout(1200)
    const preview = await text(page)
    step('saves: preview says what would change', /Replaced|Put back/.test(preview), preview.slice(0, 200).replace(/\n+/g, ' | '))
    await page.getByRole('button', { name: /^Put back \d+ saves?$/ }).click()
    await page.waitForTimeout(2000)
    step('saves: old save is on the card again', sha1(target) === before, 'card bytes differ from the first copy')
    // Undo in History.
    await page.getByRole('tab', { name: 'History', exact: true }).click(); await page.waitForTimeout(900)
    await page.getByRole('button', { name: 'Undo' }).first().click(); await page.waitForTimeout(600)
    await page.getByRole('button', { name: 'Put back', exact: true }).click(); await page.waitForTimeout(1500)
    step('saves: Undo brings the changed save back', readFileSync(target, 'utf8') === 'changed save 2\n', 'card does not hold the changed save')
    step('saves: no error in the window', errors.length === 0, errors.join('; '))
  } catch (e) {
    step('saves: the steps ran to the end', false, String(e.message).replace(/\s+/g, ' ').slice(0, 400))
    await page.screenshot({ path: join(outDir, 'saves-fail.png') }).catch(() => {})
  } finally {
    await app.close()
  }
}

/** The sample card's backup zip: the sample keeps its backups in a temp folder, so it is found there while the app runs. */
function sampleBackupZip(outDir) {
  const dir = readdirSync(join(outDir, 'tmp')).find((n) => n.startsWith('rk3326-studio-backups-'))
  const zip = dir && readdirSync(join(outDir, 'tmp', dir)).find((n) => n.endsWith('.zip'))
  return zip ? join(outDir, 'tmp', dir, zip) : null
}

async function backup() {
  const { app, page, errors, outDir } = await openApp()
  try {
    await page.getByRole('tab', { name: 'Backup', exact: true }).click()
    await page.waitForTimeout(900)
    // Make one, and check it.
    await page.getByRole('button', { name: 'Back up now' }).click()
    await page.waitForSelector('text=Backup finished and checked', { timeout: 20000 })
    step('backup: back up now says finished and checked', true)
    const zip = sampleBackupZip(outDir)
    step('backup: the copy is a zip file in the backup folder', zip !== null, 'no zip found')
    const good = readFileSync(zip)
    await page.locator('button[aria-label^="Verify backup from"]').first().click()
    await page.waitForTimeout(1500)
    const checked = await backupList(page)
    step('backup: Verify says the copy is whole', /All \d+ files are fine/.test(checked) && !/damaged|missing/i.test(checked), checked.replace(/\s+/g, ' ').slice(0, 200))
    // Damage a file in the copy (cut it short), then check again: the answer must say it is damaged.
    writeFileSync(zip, good.subarray(0, Math.floor(good.length / 2)))
    await page.locator('button[aria-label^="Verify backup from"]').first().click()
    await page.waitForTimeout(1500)
    const damaged = await backupList(page)
    step('backup: Verify finds the damaged copy', /damaged/i.test(damaged), damaged.replace(/\s+/g, ' ').slice(0, 200))
    // Put the copy back as it was, then check again.
    writeFileSync(zip, good)
    await page.locator('button[aria-label^="Verify backup from"]').first().click()
    await page.waitForTimeout(1500)
    const again = await backupList(page)
    step('backup: after the copy is put back, Verify says whole again', /All \d+ files are fine/.test(again) && !/damaged/i.test(again), again.replace(/\s+/g, ' ').slice(0, 200))
    // Stop halfway: start another backup and press Stop while it runs. The sample copy is small and may finish first.
    await page.getByRole('button', { name: 'Back up now' }).click()
    const stop = page.getByRole('button', { name: 'Stop', exact: true })
    const caught = await stop.waitFor({ timeout: 1500 }).then(() => true, () => false)
    if (caught) {
      await stop.click()
      await page.waitForTimeout(1500)
      const after = await text(page)
      step('backup: Stop halfway says it stopped and does not say finished', /[Ss]topped/.test(after) && !/Backup finished and checked/.test(after.slice(after.indexOf('Stop') - 1)), after.match(/.{0,80}[Ss]topp.{0,80}/s)?.[0]?.replace(/\s+/g, ' ') ?? 'no stop line')
    } else {
      console.log('skip backup: stop halfway - the sample copy finished before Stop could be pressed, so Stop is not tested here')
    }
    step('backup: no error in the window', errors.length === 0, errors.join('; '))
  } catch (e) {
    step('backup: the steps ran to the end', false, String(e.message).replace(/\s+/g, ' ').slice(0, 400))
    await page.screenshot({ path: join(outDir, 'backup-fail.png') }).catch(() => {})
  } finally {
    await app.close()
  }
}

/** Makes one change the History page can undo: a save copy put back over a changed save on the card. */
async function makeChange(page, target, changedText) {
  await page.getByRole('tab', { name: 'Saves', exact: true }).click(); await page.waitForTimeout(900)
  const copies = page.getByRole('checkbox', { name: /Keep a copy of saves/ })
  await copies.uncheck(); await page.waitForTimeout(400)
  await page.getByRole('button', { name: 'Keep copies now' }).click(); await page.waitForTimeout(2500)
  await copies.check(); await page.waitForTimeout(400)
  writeFileSync(target, changedText)
  await page.getByRole('tab', { name: 'Overview' }).click(); await page.waitForTimeout(500)
  await page.getByRole('tab', { name: 'Saves', exact: true }).click(); await page.waitForTimeout(1500)
  await openRow(page)
  await page.getByRole('button', { name: 'Put this one back' }).first().click(); await page.waitForTimeout(1200)
  await page.getByRole('button', { name: /^Put back \d+ saves?$/ }).click(); await page.waitForTimeout(2000)
}

/** Drops files on a page area, the way the window's drop does: the files come from our own made-up pack. */
async function dropFiles(page, sel, paths) {
  await page.evaluate(() => { document.querySelectorAll('#ds').forEach((n) => n.remove()); const i = document.createElement('input'); i.type = 'file'; i.id = 'ds'; i.multiple = true; i.style.display = 'none'; document.body.appendChild(i) })
  await page.locator('#ds').setInputFiles(paths)
  await page.evaluate((s) => { const d = new DataTransfer(); for (const f of document.getElementById('ds').files) d.items.add(f); document.querySelector(s).dispatchEvent(new DragEvent('drop', { dataTransfer: d, bubbles: true, cancelable: true })) }, sel)
}

async function history() {
  const { app, page, errors, outDir } = await openApp()
  try {
    const target = join(sampleCard(outDir), 'EASYROMS/gba/Sample game 1.srm')
    const original = readFileSync(target)
    await makeChange(page, target, 'history change 1\n')
    await page.getByRole('tab', { name: 'History', exact: true }).click(); await page.waitForTimeout(900)
    const undo = page.getByRole('button', { name: /^Undo Put back/ }).first()
    step('history: the save put back is listed with Undo', await undo.count() > 0, 'no Undo for the put back')
    // Undo once: asks first, then brings the changed save back.
    await undo.click(); await page.waitForTimeout(500)
    await page.getByRole('button', { name: 'Put back', exact: true }).click(); await page.waitForTimeout(1500)
    step('history: Undo once brings the changed save back', readFileSync(target, 'utf8') === 'history change 1\n', 'card does not hold the changed save')
    step('history: the entry now says Undone', (await text(page)).includes('Undone'))
    // Undo a second time: there is no second Undo, and the card is not changed again.
    const again = await page.getByRole('button', { name: /^Undo Put back/ }).count()
    step('history: a second Undo is not offered', again === 0, `${again} Undo buttons still there`)
    step('history: the card is unchanged by the second try', readFileSync(target, 'utf8') === 'history change 1\n')
    // Free space from a change, then see what Undo says. Put-back changes can't be freed; adding a game can.
    const pack = join(outDir, 'pack'); mkdirSync(pack, { recursive: true })
    writeFileSync(join(pack, 'Made Up Game.gba'), 'made-up game 1\n')
    await page.getByRole('tab', { name: 'Overview' }).click(); await page.waitForTimeout(600)
    await dropFiles(page, '.card-head', [join(pack, 'Made Up Game.gba')])
    await page.waitForTimeout(1800)
    await page.getByRole('button', { name: /^Add \d+ games?$/ }).click(); await page.waitForTimeout(1500)
    await page.getByRole('tab', { name: 'History', exact: true }).click(); await page.waitForTimeout(900)
    const freeable = page.getByRole('button', { name: /^Free space from / })
    if (await freeable.count() === 0) {
      console.log('skip history: free space - no change the sample offers can be freed; the Imported change has no Free space button')
    } else {
      await freeable.first().click(); await page.waitForTimeout(900)
      await page.getByRole('textbox').last().fill('DELETE'); await page.waitForTimeout(300)
      await page.getByRole('button', { name: 'Free space', exact: true }).click(); await page.waitForTimeout(1800)
      step('history: Free space says the space was freed', (await text(page)).includes('Space freed'), 'no "Space freed"')
    }
    // Undo the added game: it goes off the card again, and the list says so.
    const addUndo = page.getByRole('button', { name: /^Undo Imported/ })
    step('history: the added game can be undone', await addUndo.count() > 0, 'no Undo for Imported 1 file')
    if (await addUndo.count()) {
      await addUndo.first().click(); await page.waitForTimeout(500)
      await page.getByRole('button', { name: 'Remove', exact: true }).click()
      await page.waitForTimeout(1500)
      step('history: undo of the added game takes the file off the card', !files(sampleCard(outDir)).includes('EASYROMS/gba/Made Up Game.gba'))
    }
    step('history: no error in the window', errors.length === 0, errors.join('; '))
  } catch (e) {
    step('history: the steps ran to the end', false, String(e.message).replace(/\s+/g, ' ').slice(0, 400))
    await page.screenshot({ path: join(outDir, 'history-fail.png') }).catch(() => {})
  } finally {
    await app.close()
  }
}

async function handheld() {
  const { app, page, errors, outDir } = await openApp()
  try {
    const settingsFile = join(sampleCard(outDir), 'EASYROMS/rk3326-studio/settings.conf')
    const hadBefore = existsSync(settingsFile)
    const before = hadBefore ? readFileSync(settingsFile, 'utf8') : null
    await page.getByRole('tab', { name: 'Handheld', exact: true }).click(); await page.waitForTimeout(1200)
    // Change one: the start-up volume, set to 60.
    await page.getByRole('checkbox', { name: 'Set the volume at start-up' }).check(); await page.waitForTimeout(300)
    const slider = page.getByRole('slider').first()
    await slider.focus(); await page.keyboard.press('ArrowRight', { delay: 5 }); for (let i = 0; i < 9; i++) await page.keyboard.press('ArrowRight')
    await page.waitForTimeout(300)
    step('handheld: the volume slider shows 60', (await slider.inputValue()) === '60', `slider is ${await slider.inputValue()}`)
    step('handheld: a change says it is not saved yet', (await text(page)).includes('Not saved yet'))
    // The card is not changed until Save to card.
    step('handheld: nothing is written before Save to card', !existsSync(settingsFile) || readFileSync(settingsFile, 'utf8') === before)
    // The screen fills the clock in by itself; this walk changes only the volume, so the clock is turned off again first.
    const clockBox = page.locator('section[aria-labelledby="hh-clock"] input[type="checkbox"]').first()
    if (await clockBox.isChecked()) await clockBox.uncheck()
    await page.waitForTimeout(300)
    step('handheld: only the volume is changed (clock off)', !(await clockBox.isChecked()) && (await text(page)).includes('Not saved yet'))
    await page.getByRole('button', { name: 'Save to card' }).click(); await page.waitForTimeout(1500)
    const now = existsSync(settingsFile) ? readFileSync(settingsFile, 'utf8') : ''
    step('handheld: the card file now says volume=60', /^volume=60$/m.test(now), now.split('\n').filter((l) => /volume/.test(l)).join(' ; ') || 'no volume line')
    step('handheld: the page says it is saved', (await text(page)).includes('Saved') || !(await text(page)).includes('Not saved yet'))
    // Undo in History.
    await page.getByRole('tab', { name: 'History', exact: true }).click(); await page.waitForTimeout(900)
    // The change is listed under Repairs (the ledger), not under Changes, so History offers no Undo for it.
    const hist = await text(page)
    const undo = page.getByRole('button', { name: /^Undo / })
    step('handheld: the change can be undone in History', (await undo.count()) > 0, `no Undo; History says "${hist.includes('Changed handheld settings') ? 'Changed handheld settings' : 'nothing'}" under Repairs only`)
    step('handheld: no error in the window', errors.length === 0, errors.join('; '))
  } catch (e) {
    step('handheld: the steps ran to the end', false, String(e.message).replace(/\s+/g, ' ').slice(0, 400))
    await page.screenshot({ path: join(outDir, 'handheld-fail.png') }).catch(() => {})
  } finally {
    await app.close()
  }
}

/** Opens the set-up page on the practice cards, from the Start page. */
async function openPractice(page) {
  await page.getByRole('button', { name: 'Start', exact: true }).click(); await page.waitForTimeout(600)
  await page.getByRole('button', { name: 'Set up new cards' }).click(); await page.waitForTimeout(900)
  const practice = page.getByRole('button', { name: 'Try it with practice cards first' })
  if (await practice.count()) await practice.click()
  else await page.getByRole('button', { name: 'Set up my new cards' }).click()
  await page.waitForTimeout(1200)
}

/** One practice step: pick a practice card, type ERASE and write it (or copy the old card). */
async function practiceStep(page, pick, write) {
  await page.getByRole('button', { name: pick }).click(); await page.waitForTimeout(600)
  if (write === 'copy') await page.getByRole('button', { name: 'Copy the old card' }).click()
  else {
    await page.getByRole('textbox').last().fill('ERASE')
    await page.getByRole('button', { name: /^Write this card/ }).click()
  }
  await page.getByRole('button', { name: 'Go on' }).waitFor({ timeout: 90000 })
}

async function start() {
  const { app, page, errors, outDir } = await openApp()
  try {
    // The whole practice set-up, to the end.
    await openPractice(page)
    await practiceStep(page, 'Practice old card, 8 MB', 'copy')
    step('start: the old card copy is made and checked', (await text(page)).includes('Your copy of the old card is made and checked'))
    await page.getByRole('button', { name: 'Go on' }).click(); await page.waitForTimeout(1200)
    await practiceStep(page, 'Practice new card, 13 MB', 'write')
    await page.getByRole('button', { name: 'Go on' }).click(); await page.waitForTimeout(1200)
    step('start: step 2 says the system card is ready', (await text(page)).includes('The system card is ready'))
    await practiceStep(page, 'Practice second card, 13 MB', 'write')
    await page.getByRole('button', { name: 'Go on' }).click(); await page.waitForTimeout(1200)
    step('start: step 4 explains the handheld slots', (await text(page)).includes('Into the handheld'))
    await page.getByRole('button', { name: 'Go on' }).click(); await page.waitForTimeout(1200)
    step('start: the set-up ends with a plain last page', !(await text(page)).includes('Go on'), 'a Go on button is still there')
    step('start: no error in the window', errors.length === 0, errors.join('; '))
  } catch (e) {
    step('start: the practice set-up runs to the end', false, String(e.message).replace(/\s+/g, ' ').slice(0, 300))
    await page.screenshot({ path: join(outDir, 'start-fail.png') }).catch(() => {})
  } finally {
    await app.close()
  }
}

async function startWrong() {
  const { app, page, errors, outDir } = await openApp()
  try {
    await openPractice(page)
    await practiceStep(page, 'Practice old card, 8 MB', 'copy')
    await page.getByRole('button', { name: 'Go on' }).click(); await page.waitForTimeout(1200)
    // A wrong word instead of ERASE: Write stays off, and the page says what to type.
    await page.getByRole('button', { name: 'Practice new card, 13 MB' }).click(); await page.waitForTimeout(600)
    await page.getByRole('textbox').last().fill('erase'); await page.waitForTimeout(300)
    const write = page.getByRole('button', { name: /^Write this card/ })
    step('start: a wrong word leaves Write this card off', await write.isDisabled(), 'Write this card is on with the wrong word')
    step('start: the page still asks for ERASE', (await text(page)).includes('Type ERASE to confirm'))
    // Leave in the middle, then come back: the finished step is still done.
    await page.getByRole('button', { name: 'Leave for now' }).click(); await page.waitForTimeout(900)
    await openPractice(page)
    step('start: coming back resumes at the system card step', (await text(page)).includes('The system card'), 'the set-up did not resume at step 2')
    step('start: no error in the window', errors.length === 0, errors.join('; '))
  } catch (e) {
    step('start: the wrong-word and leave-and-return checks run to the end', false, String(e.message).replace(/\s+/g, ' ').slice(0, 300))
    await page.screenshot({ path: join(outDir, 'start-wrong-fail.png') }).catch(() => {})
  } finally {
    await app.close()
  }
}

/** Settings, Overview, Logs, Play, Hardware, Help search and the narrow window. */
async function pages6() {
  const { app, page, errors, outDir } = await openApp({ sample: false })
  try {
    // Settings: change each choice, then restart and see it is still set.
    await page.getByRole('button', { name: 'Settings', exact: true }).click(); await page.waitForTimeout(700)
    await page.getByRole('radio', { name: 'Let me decide' }).check(); await page.waitForTimeout(300)
    await page.getByRole('radio', { name: 'Dark' }).check(); await page.waitForTimeout(300)
    const updates = page.getByRole('switch', { name: 'Check for updates when the app starts' })
    const updatesWas = await updates.isChecked()
    await updates.click(); await page.waitForTimeout(400)
    step('pages: settings show the choices just made', (await page.getByRole('radio', { name: 'Let me decide' }).isChecked()) && (await page.getByRole('radio', { name: 'Dark' }).isChecked()) && (await updates.isChecked()) !== updatesWas)
    await app.close()
    const again = await openApp({ dir: outDir, sample: false })
    const p2 = again.page
    await p2.getByRole('button', { name: 'Settings', exact: true }).click(); await p2.waitForTimeout(700)
    step('pages: "Let me decide" is still set after a restart', await p2.getByRole('radio', { name: 'Let me decide' }).isChecked())
    step('pages: "Dark" is still set after a restart', await p2.getByRole('radio', { name: 'Dark' }).isChecked())
    const updatesNow = await p2.getByRole('switch', { name: 'Check for updates when the app starts' }).isChecked()
    step('pages: the update check is still switched as set after a restart', updatesNow === !updatesWas, `it is ${updatesNow ? 'on' : 'off'} after the restart`)
    await again.app.close()
    // Overview on the sample card: copy the report. Logs, Play and Hardware render.
    const run = await openApp()
    const q = run.page
    await q.getByRole('button', { name: 'Copy card report' }).click(); await q.waitForTimeout(1200)
    step('pages: Copy card report says it was copied', /[Cc]opied/.test(await text(q)), 'no copied line')
    for (const tab of ['Logs', 'Play', 'Hardware']) {
      await q.getByRole('tab', { name: tab, exact: true }).click(); await q.waitForTimeout(900)
      step(`pages: ${tab} shows its page`, (await text(q)).length > 200)
    }
    // Help search.
    await q.getByRole('button', { name: 'Help', exact: true }).click(); await q.waitForTimeout(700)
    await q.locator('input[placeholder^="For example"]').fill('copy'); await q.waitForTimeout(700)
    step('pages: Help search for copy finds a page about copying games', (await q.getByRole('button', { name: /copy/i }).count()) > 0, 'no copy result')
    await q.keyboard.press('Escape'); await q.waitForTimeout(400)
    // Narrow window: nothing runs off the side at 640 px.
    await q.setViewportSize({ width: 640, height: 800 }); await q.waitForTimeout(600)
    await q.getByRole('button', { name: 'Start', exact: true }).click(); await q.waitForTimeout(500)
    const wide = await q.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    step('pages: at 640 px nothing runs off the side', wide <= 0, `${wide}px wider than the window`)
    await q.setViewportSize({ width: 1080, height: 900 }); await q.waitForTimeout(400)
    await q.getByRole('button', { name: 'Sample card', exact: true }).click().catch(() => {}); await q.getByRole('tab', { name: 'Overview', exact: true }).click().catch(() => {})
    await q.getByRole('button', { name: 'Eject', exact: true }).click(); await q.waitForTimeout(1200)
    const ej = await text(q)
    step('pages: Eject on the sample card does not say it is safe to take a card out', !/safe to take the card out/.test(ej), 'the window says "It\'s safe to take the card out" though no card was ejected')
    step('pages: no error in the window', errors.length === 0, errors.join('; '))
    await run.app.close()
  } catch (e) {
    step('pages: the steps ran to the end', false, String(e.message).replace(/\s+/g, ' ').slice(0, 300))
    await page.screenshot({ path: join(outDir, 'pages6-fail.png') }).catch(() => {})
    await app.close().catch(() => {})
  }
}

const GROUP_RUNNERS = { saves, backup, history, handheld, start, startWrong, pages6 }
for (const g of GROUPS) {
  if (!GROUP_RUNNERS[g]) { console.log(`unknown group ${g}`); faults.push(g); continue }
  console.log(`== ${g}`)
  await GROUP_RUNNERS[g]()
}
console.log(faults.length ? `${faults.length} fault(s)` : 'all pass')
process.exit(faults.length ? 1 : 0)
