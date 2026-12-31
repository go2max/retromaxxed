// Presses "Play together" through the window, as a person does, on two made-up cards (issue #128).
// Prints one line per case: "pass" or what is wrong. Exits 1 on any fault.
// Run from the repo root after `npx electron-vite build`:
//   xvfb-run -a node scripts/walk/play-together.mjs <your own work folder>
// The cards are made-up folders made here: the same game on both, a game that differs, and a Wi-Fi check file.
// Nothing outside the work folder is written. The app gets its own settings folder for each run.
import { _electron as electron } from 'playwright-core'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const ROOT = resolve(process.cwd())
const BASE = resolve(process.argv[2] ?? join(ROOT, '..', 'walk-party'))
mkdirSync(BASE, { recursive: true })
const RUN = mkdtempSync(join(BASE, 'r'))
for (const d of ['tmp', 'home', 'cfg']) mkdirSync(join(RUN, d), { recursive: true })
const CARD_A = join(RUN, 'a')
const CARD_B = join(RUN, 'b')

function makeCard(root, metroid) {
  mkdirSync(join(root, 'BOOT'), { recursive: true })
  mkdirSync(join(root, 'EASYROMS', 'gba'), { recursive: true })
  mkdirSync(join(root, 'EASYROMS', 'rk3326-studio'), { recursive: true })
  writeFileSync(join(root, 'EASYROMS', 'gba', 'Mario.gba'), 'made-up game one')
  writeFileSync(join(root, 'EASYROMS', 'gba', 'Metroid.gba'), metroid)
  writeFileSync(join(root, 'EASYROMS', 'rk3326-studio', 'wifi-check.txt'), 'format=1\nstate=built-in\ntime=2026-12-30T10:00:00Z\nmodel=TestModel\n')
  // The handheld's last start, before the Wi-Fi check: without it the check is not certain (see wifi-check.ts).
  writeFileSync(join(root, 'EASYROMS', 'rk3326-studio', 'helper.json'), JSON.stringify({ time: '2026-12-29T00:00:00Z' }))
}
makeCard(CARD_A, 'made-up game two')
makeCard(CARD_B, 'made-up game two, changed')

/** Every file under a folder with its checksum and size, sorted. Used to check nothing changed on either card. */
function tree(dir, rel = '', out = []) {
  for (const e of readdirSync(join(dir, rel), { withFileTypes: true })) {
    const r = rel ? rel + '/' + e.name : e.name
    if (e.isDirectory()) tree(dir, r, out)
    else out.push(r + ' ' + createHash('sha1').update(readFileSync(join(dir, r))).digest('hex') + ' ' + statSync(join(dir, r)).size)
  }
  return out.sort().join('\n')
}
const before = [tree(CARD_A), tree(CARD_B)]

const results = []
const pass = (name) => results.push([name, 'pass'])
const fault = (name, why) => results.push([name, 'FAULT: ' + why])

const app = await electron.launch({
  args: ['--no-sandbox', '--user-data-dir=' + join(RUN, 'ud'), '.'],
  cwd: ROOT,
  env: { ...process.env, TMPDIR: join(RUN, 'tmp'), HOME: join(RUN, 'home'), XDG_CONFIG_HOME: join(RUN, 'cfg'), RK3326_STUDIO_TEST_CARD: `${CARD_A}|${CARD_B}` }
})
const page = await app.firstWindow()
page.setDefaultTimeout(8000)
await page.setViewportSize({ width: 1080, height: 900 })
const errors = []
page.on('pageerror', (e) => errors.push(e.message))

try {
  await page.waitForTimeout(1500)
  if ((await page.getByRole('button', { name: 'Do it for me' }).count()) > 0) await page.getByRole('button', { name: 'Do it for me' }).first().click()
  await page.getByRole('button', { name: /^Card, 512 GB \(1\)/ }).first().click()
  await page.getByRole('tab', { name: 'Tools', exact: true }).click()
  await page.getByRole('button', { name: /Play together/ }).first().click()
  await page.getByRole('heading', { name: 'Play together' }).first().waitFor()
  pass('the page opens from Tools')

  const looked = page.getByRole('button', { name: 'Look for the other card' })
  // Wrong way first: no second card chosen yet, so the check is off.
  await looked.click()
  const pick = page.getByLabel('Second side', { exact: true })
  await pick.waitFor()
  const check = page.getByRole('button', { name: 'Check the two cards' })
  if (await check.isEnabled()) fault('check is off until both are chosen', 'the button is on before a game and card are chosen')
  else pass('check is off until both are chosen')

  const otherValue = (await pick.locator('option').evaluateAll((opts) => opts.map((o) => [o.value, o.textContent]))).find(([, t]) => /card 2 · |\(2\)/i.test(t))
  if (!(await pick.locator('option').allTextContents()).some((t) => /over Wi-Fi/.test(t))) fault('a handheld option is offered', 'no handheld option in the second-side list')
  if (!otherValue) fault('the second card is listed', 'card 2 is not in the list')
  else {
    await pick.selectOption(otherValue[0])
    pass('the second card is listed and can be chosen')
  }

  await page.getByRole('button', { name: 'Look for games on this card' }).click()
  const gameBox = page.getByLabel('Game', { exact: true })
  await gameBox.waitFor()
  await gameBox.selectOption({ label: 'gba · Mario.gba' })
  await check.click()
  const status = page.getByRole('status').filter({ hasText: /ready|Ready|Can't tell|Not ready/ }).first()
  await status.waitFor()
  const text = await page.locator('.party-tool').innerText()
  const line = (q) => text.split('\n').find((l) => l.startsWith(q)) ?? ''
  if (!/Is the same game file on both\?\s*Yes/.test(text.replace(/\n/g, ' '))) fault('same game shows Yes', line('Is the same game file on both?') || 'line not found')
  else pass('the same game file on both shows Yes')
  if (!/Is the same emulator and version on both\?\s*Can't tell/.test(text.replace(/\n/g, ' '))) fault('emulator shows Can\'t tell', 'not shown as can\'t tell')
  else pass('the emulator and version show Can\'t tell, not yes')
  if (!/Does each one have Wi-Fi\?\s*Yes/.test(text.replace(/\n/g, ' '))) fault('Wi-Fi shows Yes', 'Wi-Fi line is not Yes with a start record')
  else pass('Wi-Fi from the check file on both shows Yes')
  if (!/Not ready/.test(text) && !/Can't tell yet/.test(text)) fault('summary is not ready', 'the summary says ready while the emulator is unknown')
  else pass("the summary does not say ready while the emulator can't be read")

  await gameBox.selectOption({ label: 'gba · Metroid.gba' })
  await check.click()
  await page.getByText('Not ready').first().waitFor()
  const t2 = (await page.locator('.party-tool').innerText()).replace(/\n/g, ' ')
  if (!/Is the same game file on both\?\s*No/.test(t2)) fault('different game shows No', 'Metroid differs but not No')
  else pass('a different game file shows No, and the summary says not ready')

  const steps = await page.locator('.party-tool').innerText()
  if (!steps.includes('"Host an adhoc Netplay Session"') || !steps.includes('Through a router')) fault('both steps show', 'a route is missing')
  else pass('both routes show, with the dArkOS menu words')
  if (!steps.includes('No games have been reported yet')) fault('empty games list says so', 'the list does not say it is empty')
  else pass('the games list says no game has been reported yet')
  // A handheld that is not paired (no SSH pairing in this fresh settings folder): one plain line, and a Try again button.
  await pick.selectOption({ label: 'A handheld, over Wi-Fi' })
  await page.getByLabel('Choose the game', { exact: true }).selectOption({ label: 'gba · Mario.gba' }).catch(() => {})
  await check.click()
  await page.getByRole('button', { name: 'Try again' }).waitFor()
  const handheldLine = (await page.getByRole("status").filter({ hasText: /handheld/ }).first().innerText()).trim()
  if (handheldLine.length > 0 && handheldLine.length < 200) pass(`a handheld that is not paired gives one plain line, with Try again: "${handheldLine.slice(0, 60)}"`)
  else fault('the handheld line is plain', 'the line is empty or too long')
  // Pictures for a person to look at: light at 1080 px, dark at 640 px. Kept in this run's folder.
  await page.screenshot({ path: join(RUN, 'party-1080-light.png') })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.setViewportSize({ width: 640, height: 900 })
  await page.waitForTimeout(400)
  await page.screenshot({ path: join(RUN, 'party-640-dark.png') })
  console.log('pictures: ' + join(RUN, 'party-1080-light.png') + ' and ' + join(RUN, 'party-640-dark.png'))
} catch (error) {
  fault('the walk finished', String(error && error.message ? error.message : error).split('\n')[0])
} finally {
  results.push(['card A unchanged', before[0] === tree(CARD_A) ? 'pass' : 'FAULT: card A changed'])
  results.push(['card B unchanged', before[1] === tree(CARD_B) ? 'pass' : 'FAULT: card B changed'])
  if (errors.length) results.push(['no errors in the window', 'FAULT: ' + errors.join('; ')])
  await app.close()
}
for (const [name, res] of results) console.log(`${res === 'pass' ? 'pass' : res}: ${name}`)
process.exit(results.some(([, r]) => r !== 'pass') ? 1 : 0)
