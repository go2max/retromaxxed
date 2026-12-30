// Presses the app's pages through the window, as a person does (Playwright + Electron).
// Usage: xvfb-run -a node scripts/walk/pages.mjs <workDir> [group ...]   (workDir: your own work folder)
// Groups: saves backup history settings start overview (default: all). Prints one line per step:
// "pass <step>" or "FAIL <step>: what was seen". Exits 1 on any fault.
import { _electron as electron } from 'playwright-core'
import { readFileSync, readdirSync, mkdirSync, statSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'

const root = resolve(new URL('../..', import.meta.url).pathname)
const base = resolve(process.argv[2] ?? join(root, '..', 'walk-pages-out'))
const GROUPS = process.argv.slice(3).length ? process.argv.slice(3) : ['saves', 'backup', 'history']
const faults = []

/** One line per step: "pass" or "FAIL" with what was seen. */
function step(name, ok, seen = '') {
  if (ok) console.log(`pass ${name}`)
  else { faults.push(name); console.log(`FAIL ${name}${seen ? ': ' + seen : ''}`) }
  return ok
}

/** A fresh app with its own settings, temp folder and sample card. Retries the launch, as check.mjs does. */
async function openApp(label) {
  const outDir = join(base, label + Date.now() % 100000)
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
  await page.getByRole('button', { name: 'Try a sample card' }).click()
  await page.getByRole('tab', { name: 'Overview' }).waitFor()
  await page.waitForTimeout(600)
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

/** Expands the first "Sample game 1" row, whether or not it is already open. */
async function openRow(page) {
  const row = page.locator('.row-button', { hasText: 'Sample game 1' }).first()
  if ((await row.getAttribute('aria-expanded')) !== 'true') await row.click()
  await page.waitForTimeout(700)
}

async function saves() {
  const { app, page, errors, outDir } = await openApp('saves')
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

const GROUP_RUNNERS = { saves }
for (const g of GROUPS) {
  if (!GROUP_RUNNERS[g]) { console.log(`unknown group ${g}`); faults.push(g); continue }
  console.log(`== ${g}`)
  await GROUP_RUNNERS[g]()
}
console.log(faults.length ? `${faults.length} fault(s)` : 'all pass')
process.exit(faults.length ? 1 : 0)
