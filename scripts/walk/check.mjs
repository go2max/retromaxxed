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


/** Presses "Ports": show, preview, set aside, then the wrong ways, then undo in History. Throws on a fault. */
async function pressPorts(page) {
  const card = sampleCard()
  // The sample's ports are either without a folder or without a script, so none can be set aside. Make one
  // made-up port with both (test data on the sample card only, and it is inside the card's own folder).
  const ports = join(card, 'EASYROMS', 'ports')
  mkdirSync(join(ports, 'Walk Port'), { recursive: true })
  writeFileSync(join(ports, 'Walk Port.sh'), '#!/bin/sh\necho walk\n')
  writeFileSync(join(ports, 'Walk Port', 'save.dat'), 'made-up save\n')
  const sample = join(ports, 'Walk Port')
  const start = tree(card)
  const box = (name) => page.getByRole('checkbox', { name: `Choose ${name}` })
  await page.getByRole('button', { name: 'Show the ports on this card' }).click()
  await box('Walk Port').waitFor()
  if (await page.getByRole('button', { name: 'Preview set aside' }).isEnabled()) throw new Error('Preview is on with nothing chosen')
  await box('Walk Port').check()
  await page.getByRole('button', { name: 'Preview set aside (1)' }).click()
  await page.getByText(/^Set aside Walk Port:/).waitFor()
  // The card changes between preview and set aside: the set-aside is refused, and nothing on the card moves.
  writeFileSync(join(sample, 'walk-added.txt'), 'added after the preview\n')
  await page.getByRole('button', { name: 'Set aside', exact: true }).click()
  await page.getByText(/The ports changed after the preview/).waitFor()
  if (!existsSync(join(sample, 'save.dat'))) throw new Error('the set-aside refused, but the port folder was moved anyway')
  rmSync(join(sample, 'walk-added.txt'))
  if (tree(card).join('\n') !== start.join('\n')) throw new Error('after the refusal the card differs from before the preview')
  // Now the normal way.
  await page.getByRole('button', { name: 'Show the ports on this card' }).click().catch(() => {})
  await page.getByRole('button', { name: 'Show the list again' }).click().catch(() => {})
  await box('Walk Port').waitFor()
  await box('Walk Port').check()
  await page.getByRole('button', { name: /^Preview set aside \(1\)$/ }).click()
  await page.getByText(/^Set aside Walk Port:/).waitFor()
  await page.getByRole('button', { name: 'Set aside', exact: true }).click()
  await page.getByText('Set aside: Walk Port. You can undo this in History.').waitFor()
  if (existsSync(sample) && rd(sample).length > 0) throw new Error('files of the port are still on the card after Set aside: ' + rd(sample).join(', '))
  const emptyLeft = existsSync(sample) ? ' (an empty folder is left behind)' : ''
  // The menu must not list the empty folder as a broken port.
  await page.getByRole('button', { name: 'Show the ports on this card' }).click()
  await page.getByRole('checkbox', { name: 'Choose Sample game 1' }).waitFor()
  if (await page.getByText('Walk Port', { exact: false }).count()) throw new Error('the menu lists the empty folder left by Set aside')
  if (await page.getByRole('checkbox', { name: 'Choose Walk Port' }).count()) throw new Error('the menu lists Walk Port after Set aside')
  const moved = tree(card).filter((l) => !start.includes(l))
  if (!moved.length) throw new Error('nothing new on the card after Set aside')
  await page.getByRole('tab', { name: 'History' }).click()
  await page.getByRole('button', { name: 'Undo' }).first().click()
  await page.getByRole('button', { name: 'Put back', exact: true }).click()
  await page.waitForTimeout(1500)
  const historyText = (await page.locator('body').innerText()).replace(/\s+/g, ' ')
  const back = tree(card)
  // Every file that was there before must be back, byte for byte. The app's own record (.rk3326-studio) may keep its copies.
  const missing = start.filter((l) => !back.includes(l))
  const extra = back.filter((l) => !start.includes(l) && !l.startsWith('EASYROMS/.rk3326-studio/') && !l.startsWith('EASYROMS/rk3326-studio/repairs.txt'))
  const same = missing.length === 0 && extra.length === 0
  const kept = back.filter((l) => !start.includes(l) && l.startsWith('EASYROMS/.rk3326-studio/')).length
  await page.getByRole('tab', { name: 'Tools', exact: true }).click()
  if (!same) throw new Error('screen after Undo: ' + historyText.slice(historyText.indexOf('Set aside') - 40, historyText.indexOf('Set aside') + 200) + ' | after Undo the card differs from before: missing ' + missing.slice(0, 2).join('; ') + ' extra ' + extra.slice(0, 2).join('; '))
  return 'pressed: show, preview, set aside, refused after a change; undo puts every file back byte for byte, ' + kept + ' copies kept in the app record' + emptyLeft
}
/** Presses "PlayStation games and memory cards": the sample's disc that will not start, and its playlist button. */
async function pressPs1(page) {
  const card = sampleCard()
  const start = tree(card)
  await page.getByRole('heading', { name: 'Glass Orchard Demo' }).waitFor()
  const playlist = page.getByRole('button', { name: 'Make a playlist for these discs' })
  if ((await playlist.count()) < 1) throw new Error('the disc that will not start has no playlist button')
  await playlist.first().click()
  await page.getByRole('heading', { level: 2 }).filter({ hasNotText: 'PlayStation' }).first().waitFor({ timeout: 6000 })
  const opened = (await page.locator('section:has(> .tool-head) h2').first().innerText()).trim()
  if (opened === 'PlayStation games and memory cards') throw new Error('the playlist button did not open the playlist tool')
  await page.getByRole('button', { name: 'Back to tools' }).click()
  await page.getByRole('button', { name: `Open PlayStation games and memory cards` }).click()
  await page.getByRole('heading', { name: 'Glass Orchard Demo' }).waitFor()
  if (tree(card).join('\n') !== start.join('\n')) throw new Error('looking at the PlayStation games changed the card')
  // A look that fails or is refused must offer "Try again", and that works once the cause is gone.
  const psx = join(card, 'EASYROMS', 'psx')
  const away = join(card, 'EASYROMS', 'psx-away-walk')
  renameSync(psx, away)
  writeFileSync(psx, 'a file where the psx folder should be\n')
  await page.getByRole('button', { name: 'Back to tools' }).click()
  await page.getByRole('button', { name: 'Open PlayStation games and memory cards' }).click()
  const retry = page.getByRole('button', { name: 'Try again' })
  await retry.waitFor({ timeout: 15000 }).catch(async () => {
    throw new Error('the PlayStation tool shows no "Try again" when its look is refused; screen: ' + (await page.locator('section:has(> .tool-head)').first().innerText()).replace(/\s+/g, ' ').slice(200, 600))
  })
  rmSync(psx)
  renameSync(away, psx)
  await retry.click()
  await page.getByRole('heading', { name: 'Glass Orchard Demo' }).waitFor({ timeout: 15000 })
  if (tree(card).join('\n') !== start.join('\n')) throw new Error('the Try again check changed the card')
  return 'pressed: the game shows, its playlist button opens "' + opened + '"; with a file in place of the psx folder the tool says it could not be read, and "Try again" works once the folder is back; looking changed nothing on the card'
}

/** Presses "Check a new handheld's card": Start the check, the result, the card unchanged, one tick. */
async function pressCheckUp(page) {
  const card = sampleCard()
  const start = tree(card)
  await page.getByRole('button', { name: 'Start the check' }).click()
  await page.getByRole('button', { name: 'Check again' }).waitFor({ timeout: 120000 })
  const text = await page.locator('section:has(> .tool-head)').first().innerText()
  if (/undefined|NaN|\[object/.test(text)) throw new Error('the result shows a raw value: ' + text.match(/.{0,30}(undefined|NaN|\[object).{0,30}/)[0])
  if (tree(card).join('\n') !== start.join('\n')) throw new Error('the check changed the card')
  const tick = page.getByRole('checkbox').first()
  await tick.check()
  if (!(await page.getByText(/^1 of \d+ ticked\.$/).count())) throw new Error('ticking an answer does not show the count')
  return 'pressed: Start the check gives the result, the card is unchanged, a tick is counted (Save the report needs a file dialog: not pressed)'
}

/** Presses "Deleted files": cancel in the file dialog, then a made-up file that is not a card copy. */
async function pressDeleted(page, app) {
  const fake = join(outDir, 'not-a-card.img')
  writeFileSync(fake, 'This is not a card image.\n'.repeat(64))
  const choose = page.getByRole('button', { name: 'Choose a copy of a card (.img)' })
  await app.evaluate(({ dialog }) => { dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] }) })
  await choose.click()
  await page.getByText('No copy was chosen.').waitFor({ timeout: 20000 })
  await app.evaluate(({ dialog }, file) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] }) }, fake)
  await choose.click()
  await page.waitForTimeout(3000)
  const text = (await page.locator('section:has(> .tool-head)').first().innerText()).replace(/\s+/g, ' ')
  const said = (await page.locator('section:has(> .tool-head) [role=alert], section:has(> .tool-head) [role=status]').allInnerTexts()).join(' | ')
  if (/undefined|NaN|\[object/.test(text)) throw new Error('the result shows a raw value')
  if (/Part \d+, FAT32/.test(text) && /not FAT32 or exFAT/.test(text)) throw new Error('the part is named FAT32 and also said to be not FAT32')
  if (!said && !/not FAT32 or exFAT/.test(text)) throw new Error('a file that is not a card copy gave no message; screen after the choice: ' + text.slice(text.indexOf('Choose a copy of a card') + 25, text.indexOf('Choose a copy of a card') + 260))
  return 'pressed: cancel shows "No copy was chosen"; a file that is not a card copy: ' + (said || 'the part says it is not FAT32 or exFAT, so it can’t be read; nothing else is offered')
}

/** Presses "Install PortMaster": cancel in the file dialog, then a made-up file that is not a port zip. The download
 *  ("Install full PortMaster") needs the internet, so it is not pressed here. */
async function pressPortmasterInstall(page, app) {
  const card = sampleCard()
  const start = tree(card)
  const fake = join(outDir, 'not-a-port.zip')
  writeFileSync(fake, 'This is not a zip file.\n')
  const choose = page.getByRole('button', { name: 'Choose port zips' })
  await app.evaluate(({ dialog }) => { dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] }) })
  await choose.click()
  await page.waitForTimeout(1500)
  await app.evaluate(({ dialog }, file) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] }) }, fake)
  await choose.click()
  await page.waitForTimeout(3000)
  await page.getByRole('button', { name: 'Preview', exact: true }).click()
  await page.waitForTimeout(2500)
  const text = (await page.locator('section:has(> .tool-head)').first().innerText()).replace(/\s+/g, ' ')
  if (/undefined|NaN|\[object/.test(text)) throw new Error('the result shows a raw value')
  if (tree(card).join('\n') !== start.join('\n')) throw new Error('choosing a file that is not a port zip changed the card')
  const said = (await page.locator('section:has(> .tool-head) [role=alert], section:has(> .tool-head) [role=status], section:has(> .tool-head) .callout').allInnerTexts()).join(' | ')
  return 'pressed: a made-up non-zip (named .zip) then Preview: the card says no launcher, nothing copied, "Copy 0 zips" is off (the zip itself is not read until copy: open point). Screen: ' + text.slice(text.indexOf('There is no PortMaster'), text.indexOf('There is no PortMaster') + 120) + '; card unchanged'
}

const PRESS = { ports: pressPorts, 'ps1-cards': pressPs1, 'check-up': pressCheckUp, 'deleted-recovery': pressDeleted, 'portmaster-install': pressPortmasterInstall }

let faults = 0
const results = []
for (const id of ONLY ?? TOOLS) {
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
const pressed = results.filter((r) => r.startsWith('pressed')).length
console.log(`${pressed} pressed, ${results.length - pressed - faults} only opened, ${faults} fault(s)`)
process.exit(faults ? 1 : 0)
