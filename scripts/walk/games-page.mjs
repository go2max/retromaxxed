// Presses the Games tools through the window, as a person does, on the sample card.
// Prints one line per tool: "pass" or what is wrong. Exits 1 on any fault.
// Run from the repo root after `npx electron-vite build`:  xvfb-run -a node scripts/walk/games.mjs
// Only the open and save dialogs are faked (in the main process). Each run gets its own settings folder.
import { _electron as electron } from 'playwright-core'
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, writeFileSync, statSync, existsSync } from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import { join, resolve } from 'node:path'

const ROOT = resolve(process.cwd())
const WORK = mkdtempSync('/tmp/claude-0/s/511726110536/scratchpad/work/wg-page/run-')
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

// The sample card has no accented title, so one made-up file with an accent is put in its games folder first.
{
  const gb = listTree(sampleDir()).find((p) => /^[^\\/]+[\\/]gb[\\/][^\\/]+$/.test(p))
  if (gb) {
    const dir = join(sampleDir(), gb.replace(/[^\\/]+$/, ''))
    writeFileSync(join(dir, 'Pokémon Walk (USA).gb'), 'GBTEST-POKE-0003')
    // A second copy of the same title, for the duplicates walk.
    writeFileSync(join(dir, 'Pokémon Walk (Europe).gb'), 'GBTEST-POKE-0004')
  }
}
// ---- 1. Cheats: add, save, look at the card; switch off; a wrong code; remove; leaving with unsaved codes ----
const cheatsFile = () => {
  const d = sampleDir()
  const found = listTree(d).filter((p) => /^[^\\/]+[\\/]cheats[\\/][^\\/]+[\\/][^\\/]+\.cht$/.test(p))
  return { d, found }
}
const openCheatsFor = async (consoleName) => {
  await page.getByRole('tab', { name: 'Games', exact: true }).click(); await page.waitForTimeout(700)
  if (!(await page.locator('[aria-label^="Cheats for"]').count())) { await page.getByRole('button', { name: new RegExp('^' + consoleName) }).first().click(); await page.waitForTimeout(700) }
  await page.locator('[aria-label^="Cheats for"]').first().click({ timeout: 4000 }).catch(() => {})
  return waitText('Add a code', 8000)
}
const cheatsBack = async () => { const b = page.getByRole('button', { name: 'Back to games' }); if (await b.count()) { await b.click(); await page.waitForTimeout(700) } }
const addCheat = async (desc, code) => {
  await page.getByLabel('What it does').first().fill(desc)
  await page.getByLabel('Code', { exact: true }).first().fill(code)
  await page.locator('form.cheat-form').getByRole('button', { name: 'Add', exact: true }).click(); await page.waitForTimeout(500)
}
const saveCheats = async () => { await page.getByRole('button', { name: 'Save to card' }).click(); await page.waitForTimeout(1500) }
const cheatChecks = async () => {
  const opened = await openCheatsFor('Game Boy Advance')
  if (!opened) { fault('cheats: open', 'the Cheats screen did not open'); return }
  pass('cheats: open')
  await check('cheats: add a valid code', async () => { await addCheat('Walk infinite lives', '83001CD0+FFFF'); return (await body()).includes('Walk infinite lives') ? '' : 'the code is not in the list' })
  await check('cheats: save writes the code to the card', async () => {
    await saveCheats()
    if (!(await body()).includes('Saved to')) return 'no "Saved to" message after saving'
    const { d, found } = cheatsFile()
    if (found.length === 0) return 'no .cht file in cheats/ on the card'
    const text = readFileSync(join(d, found[0]), 'utf8')
    return /83001CD0\+FFFF/i.test(text) ? '' : 'the .cht file on the card lacks the code'
  })
  await check('cheats: switch off and save writes it off', async () => {
    await page.getByRole('checkbox', { name: 'Turn on Walk infinite lives' }).uncheck(); await page.waitForTimeout(300)
    await saveCheats()
    const { d, found } = cheatsFile()
    const text = readFileSync(join(d, found[0]), 'utf8')
    return /cheat0_enable = "false"/.test(text) ? '' : 'the card does not say the code is off'
  })
  await check('cheats: a wrong code is refused with a reason', async () => {
    await addCheat('Broken', 'ZZZZ-not-a-code')
    const t = await body()
    return /Some of these codes|look like|are .* codes/i.test(t) ? '' : 'no reason shown for the wrong code'
  })
  await check('cheats: remove deletes from the list', async () => {
    await page.getByRole('button', { name: 'Remove Walk infinite lives' }).click(); await page.waitForTimeout(400)
    return (await body()).includes('Walk infinite lives') ? 'the code is still in the list' : ''
  })
  await check('cheats: leaving with unsaved codes asks first', async () => {
    await addCheat('Unsaved one', '83001CD0+0001')
    await cheatsBack()
    const asked = (await body()).includes('Leave without saving?')
    if (!asked) return 'no question before leaving'
    await page.getByRole('button', { name: 'Stay' }).click(); await page.waitForTimeout(300)
    return ''
  })
  await check('cheats: Leave drops the unsaved codes', async () => {
    await cheatsBack()
    await page.getByRole('button', { name: 'Leave', exact: true }).click({ timeout: 4000 }); await page.waitForTimeout(700)
    if (!(await openCheatsFor('Game Boy Advance'))) return 'could not open the cheats again to look'
    return (await body()).includes('Unsaved one') ? 'the unsaved code came back' : ''
  })
  await cheatsBack()
}
await cheatChecks()

// ---- 2. Filters: each under More filters once, the count against the card; Clear all; accent search; Problems and Artwork ----
// Reads the games count once the list has settled: two equal readings, up to 4 seconds.
const countOnce = async () => {
  const t = await body()
  if (/No games match/.test(t)) return 0
  const m = t.match(/(\d[\d,]*) (?:games? match|games? on)/)
  return m ? Number(m[1].replace(/,/g, '')) : null
}
const countNow = async () => {
  let last = await countOnce(); const end = Date.now() + 4000
  while (Date.now() < end) { await page.waitForTimeout(400); const next = await countOnce(); if (next === last && next !== null) return next; last = next }
  return last
}
const cardGames = () => listTree(sampleDir()).filter((p) => /^[^\\/]+[\\/][^\\/]/.test(p) && !/[\\/]\.rk3326-studio[\\/]/.test(p) && !/^[^\\/]+[\\/]cheats[\\/]/.test(p) && !/[\\/]saves?[\\/]/i.test(p))
await page.getByRole('tab', { name: 'Games', exact: true }).click(); await page.waitForTimeout(700)
await page.getByRole('button', { name: /More filters/ }).click(); await page.waitForTimeout(600)
const panel = () => page.locator('body')
// Every checkbox that carries a count ("Europe 3", ".zip 185") is ticked once, counted, unticked, and the number is checked against the card.
const labelsWithCounts = await page.evaluate(() => [...document.querySelectorAll('input[type=checkbox]')].map((i) => (i.closest('label') || i.parentElement)?.innerText.trim()).filter((t) => t && /\d+$/.test(t)))
const allGames = await countNow()
pass('filters: panel opens with ' + labelsWithCounts.length + ' counted choices')
for (const label of labelsWithCounts) {
  const name = label.replace(/\s+\d+$/, '').trim()
  const shown = Number(label.match(/(\d+)$/)[1])
  await check('filters: ' + label, async () => {
    const box = page.locator('label', { hasText: new RegExp('^' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\d+$') }).first()
    await box.click(); await page.waitForTimeout(700)
    const got = await countNow()
    await box.click(); await page.waitForTimeout(500)
    if (got !== shown) return `the panel says ${shown}, the list shows ${got}`
    const files = cardGames()
    const onCard = name.startsWith('.') ? files.filter((p) => new RegExp(name.replace('.', '\\.') + '$', 'i').test(p)).length : files.filter((p) => p.includes('(' + name)).length
    if (onCard !== shown && !name.startsWith('.')) return `the card has ${onCard} files marked ${name}, the panel says ${shown}`
    if (name.startsWith('.') && onCard !== shown) return `the card has ${onCard} ${name} files, the panel says ${shown}`
    return ''
  })
}
await check('filters: Clear all brings every game back', async () => {
  await page.locator('label', { hasText: /^USA\s*\d+$/ }).first().click(); await page.waitForTimeout(700)
  const narrowed = await countNow()
  if (narrowed === allGames) return 'ticking USA did not narrow the list'
  await page.getByRole('button', { name: 'Clear all', exact: true }).click(); await page.waitForTimeout(700)
  const n = await countNow()
  return n === allGames ? '' : `after Clear all the list shows ${n}, was ${allGames}`
})
await check('filters: accent and no accent find the same games', async () => {
  const box = page.getByPlaceholder('Search games')
  await box.fill('pokemon'); await page.waitForTimeout(700); const plain = await countNow()
  await box.fill('Pokémon'); await page.waitForTimeout(700); const accented = await countNow()
  await box.fill(''); await page.waitForTimeout(400)
  if (plain === 0) return 'the sample card has no game to search for, so this proved nothing'
  if (plain !== accented) return `"pokemon" finds ${plain}, "Pokémon" finds ${accented}`
  return ''
})
for (const view of ['Problems', 'Artwork']) {
  await check('views: ' + view + ' says something true', async () => {
    await page.getByRole('radio', { name: view, exact: true }).check({ force: true }).catch(() => page.getByText(view, { exact: true }).first().click()); await page.waitForTimeout(900)
    const t = (await body()).replace(/\s+/g, ' ')
    if (/undefined|NaN|\[object/.test(t)) return 'the page shows an unfilled value'
    return t.length > 200 ? '' : 'the page is nearly empty'
  })
}
await page.getByRole('radio', { name: 'All games', exact: true }).check({ force: true }).catch(() => {}); await page.waitForTimeout(500)

// ---- 3. Duplicates: keep another copy, set the others aside, Undo in History, the card is identical again ----
const gameFiles = () => {
  return listTree(sampleDir())
    // The app's own folder (its notes and records) is left out: it is meant to keep a record of each change.
    .filter((p) => p.startsWith('EASYROMS/') && !p.startsWith('EASYROMS/rk3326-studio/') && !/(^|[\\/])\./.test(p))
    .map((p) => p + ' ' + readFileSync(join(sampleDir(), p)).toString('base64'))
    .sort()
    .join('\n')
}
await page.getByRole('tab', { name: 'Games', exact: true }).click(); await page.waitForTimeout(900)
const before = gameFiles()
await page.getByRole('radio', { name: 'Duplicates', exact: true }).check({ force: true }); await page.waitForTimeout(900)
const dupGroup = page.getByRole('group', { name: 'Pokémon Walk', exact: true }).first()
await check('duplicates: keep another copy and set the other aside', async () => {
  if ((await dupGroup.count()) === 0) return 'no duplicate group for Pokémon Walk'
  await dupGroup.getByLabel('Keep Pokémon Walk (Europe).gb').check({ force: true }); await page.waitForTimeout(400)
  await dupGroup.getByLabel('Set aside Pokémon Walk (USA).gb').check({ force: true }); await page.waitForTimeout(400)
  return (await dupGroup.innerText()).includes('You chose the copy to keep') ? '' : 'the group does not say the copy to keep was chosen'
})
await check('duplicates: Preview says what moves, Back goes back', async () => {
  await page.getByRole('button', { name: 'Preview', exact: true }).click(); await page.waitForTimeout(1200)
  if (!(await body()).includes('Nothing is deleted')) return 'the preview does not say nothing is deleted'
  await page.getByRole('button', { name: 'Back', exact: true }).click(); await page.waitForTimeout(700)
  return ''
})
await check('duplicates: set aside moves the other copy and says so', async () => {
  await page.getByRole('button', { name: 'Preview', exact: true }).click(); await page.waitForTimeout(1200)
  await page.getByRole('button', { name: /^Set aside \d/ }).click(); await page.waitForTimeout(2000)
  const t = await body()
  if (/undefined|NaN/.test(t)) return 'an unfilled value on the page'
  const now = gameFiles()
  if (now.includes('Pokémon Walk (USA).gb ')) return 'the USA copy is still in the games folder'
  if (!now.includes('Pokémon Walk (Europe).gb ')) return 'the kept copy went missing'
  return ''
})
await check('duplicates: Undo in History puts the card back identical', async () => {
  await undoFromHistory()
  const after = gameFiles()
  if (after !== before) { const a = new Set(before.split('\n')), b = new Set(after.split('\n')); return 'not identical: only before ' + [...a].filter((x) => !b.has(x)).map((x) => x.slice(0, 60)).join(' ; ') + ' | only after ' + [...b].filter((x) => !a.has(x)).map((x) => x.slice(0, 60)).join(' ; ') }
  return ''
})
await page.getByRole('tab', { name: 'Games', exact: true }).click(); await page.waitForTimeout(700)

// ---- 4. Edit game details: tidy the titles of a whole console, then Undo in History ----
const beforeTidy = gameFiles()
await check('details: tidy titles of a whole console shows a preview', async () => {
  await openTool('Edit game details')
  const sel = page.getByLabel('Console', { exact: true })
  const opt = await sel.locator('option').evaluateAll((os) => os.find((o) => /Game Boy Advance/.test(o.textContent))?.value ?? '')
  if (!opt) return 'no Game Boy Advance in the console list'
  await sel.selectOption(opt); await page.waitForTimeout(1200)
  await page.getByLabel(/^Tidy titles/).check(); await page.waitForTimeout(300)
  await page.getByRole('button', { name: 'Select shown', exact: true }).click(); await page.waitForTimeout(300)
  await page.getByRole('button', { name: 'Preview changes', exact: true }).click(); await page.waitForTimeout(2500)
  const t = await body()
  const m = t.match(/(\d[\d,]*) games? would change/)
  if (!m) return 'the preview does not say how many games would change'
  if (Number(m[1].replace(/,/g, '')) === 0) return 'nothing to tidy on the sample card, so this proved nothing'
  return ''
})
await check('details: apply writes the tidy titles to the card', async () => {
  await page.getByRole('button', { name: /^Apply \d/ }).click(); await page.waitForTimeout(2500)
  const f = listTree(sampleDir()).find((p) => /^EASYROMS[\\/]gba[\\/]gamelist\.xml$/.test(p))
  if (!f) return 'no gamelist.xml was written for Game Boy Advance'
  const names = [...readFileSync(join(sampleDir(), f), 'utf8').matchAll(/<name>([^<]*)<\/name>/g)].map((m) => m[1])
  if (names.length === 0) return 'the gamelist has no titles'
  const left = names.filter((n) => /\(USA\)/.test(n))
  if (left.length) return `${left.length} titles still show (USA) on the card, e.g. ${left[0]}`
  return names.some((n) => n === 'Copper Lagoon') ? '' : 'Copper Lagoon is not tidied on the card'
})
await check('details: Undo in History puts the card back identical', async () => {
  await undoFromHistory()
  return gameFiles() === beforeTidy ? '' : 'the games on the card are not identical to before'
})
await backToTools()

// ---- 5. Export game list: the HTML file opened as text; the right names and count; no computer folder name ----
const { writeFileSync: wf, mkdirSync: md, existsSync: ex } = await import('node:fs')
md(join(WORK, 'export'), { recursive: true })
const htmlPath = join(WORK, 'export', 'game-list.html')
await check('export: saves an HTML game list to a folder on this computer', async () => {
  await openTool('Export your game list')
  const count = (await body()).match(/(\d[\d,]*) games? on \d+ consoles?/)
  await fakeSave(htmlPath)
  await page.getByRole('button', { name: 'Save as web page (HTML)', exact: true }).click(); await page.waitForTimeout(2000)
  if (!ex(htmlPath)) return 'no HTML file was written'
  const html = readFileSync(htmlPath, 'utf8')
  const m = html.match(/(\d[\d,]*) games on (\d+) consoles/)
  if (!m) return 'the HTML does not say how many games it lists'
  const shownCount = (await body()).match(/Saved (\d[\d,]*) games/)
  if (!shownCount) return 'the window does not say how many games were saved'
  if (shownCount[1] !== m[1]) return `the window says ${shownCount[1]} games, the file says ${m[1]}`
  const leaks = [sampleDir(), WORK, tmpdir(), homedir(), 'rk3326-studio-sample', '/tmp/', '/home/', 'wgp-', 'walk-games-']
  const leak = leaks.find((x) => x && html.includes(x))
  if (leak) return 'the file shows a folder name of this computer: ' + leak
  if (!html.includes('Copper Lagoon')) return 'the names on the card are not in the file'
  return ''
})
console.log(results.map(([n, s]) => `${s === 'pass' ? 'pass' : s}  ${n}`).join('\n'))
console.log('page errors:', errors.length ? errors.join(' | ') : 'none')
await app.close()
process.exit(results.some(([, s]) => s !== 'pass') || errors.length ? 1 : 0)
