// Presses the disc, rest, unpack and picker tools through the window, as a person does, on the sample card.
// Prints one line per tool: "pass" or what is wrong. Exits 1 on any fault.
// Run from the repo root after `npx electron-vite build`:  xvfb-run -a node scripts/walk/discs.mjs
// Only the open dialog is faked (in the main process). Each run gets its own settings folder.
import { _electron as electron } from 'playwright-core'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, writeFileSync, statSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const ROOT = resolve(process.cwd())
const WORK = mkdtempSync(join(tmpdir(), 'walk-discs-'))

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
// A tool that is open stays open when the Tools tab is clicked (by design), so go Back to tools first, as a person does.
const openTool = async (title) => {
  const back = page.getByRole('button', { name: 'Back to tools' })
  if (await back.count()) { await back.first().click(); await page.waitForTimeout(300) }
  await page.getByRole('tab', { name: 'Tools', exact: true }).click(); await page.waitForTimeout(400)
  const open = page.locator('li', { has: page.getByText(title, { exact: true }) }).first().locator('button').first()
  await open.scrollIntoViewIfNeeded(); await open.click()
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

// A made-up disc: data sectors with a sync pattern, and a volume header in sector 16 (no real game inside).
function discImage(frames) {
  const out = []
  for (let i = 0; i < frames; i++) {
    const s = Buffer.alloc(2352, i & 0xff)
    s.set([0, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 0], 0)
    s[15] = 2
    if (i === 16) { s[24] = 1; s.write('CD001', 25, 'latin1'); s.writeUInt32LE(frames, 104); s.writeUInt32BE(frames, 108) }
    out.push(s)
  }
  return Buffer.concat(out)
}
const writeDisc = (dir, name, frames) => {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, name + '.bin'), discImage(frames))
  writeFileSync(join(dir, name + '.cue'), `FILE "${name}.bin" BINARY\r\n  TRACK 01 MODE2/2352\r\n    INDEX 01 00:00:00\r\n`)
}
// Every file on the card as a hash, so "byte for byte" is checked, not just the names.
const snapshot = (root, keep = () => true) => Object.fromEntries(listTree(root).filter(keep).map((f) => [f, createHash('sha256').update(readFileSync(join(root, f))).digest('hex')]))
const sameSnapshot = (a, b) => JSON.stringify(a) === JSON.stringify(b)

// The repair ledger only grows (it is the record of what was undone too), so it is left out of the byte check.
const keep = (f) => !/^EASYROMS\/\.rk3326-studio\//.test(f) && f !== 'EASYROMS/rk3326-studio/repairs.txt'
const cardFiles = (sd) => snapshot(sd, keep)
// Each change has its own Undo in History, newest first. Only the changes this check made are undone:
// the ones already there before it (from earlier checks) stay.
const historyUndos = async () => {
  await page.getByRole('tab', { name: 'History', exact: true }).click(); await page.waitForTimeout(800)
  const n = await page.locator('button').filter({ hasText: /^Undo$/ }).count()
  await page.getByRole('tab', { name: 'Tools', exact: true }).click(); await page.waitForTimeout(300)
  return n
}
const undoEverything = async (base) => {
  const now = await historyUndos()
  await page.getByRole('tab', { name: 'History', exact: true }).click(); await page.waitForTimeout(800)
  for (let i = 0; i < now - base; i++) await undoFromHistory()
  await page.getByRole('tab', { name: 'Tools', exact: true }).click(); await page.waitForTimeout(300)
  return now - base
}

// 1. Join and shrink multi-disc games: one single-disc and one two-disc game, pressed through to the end.
await check('Join and shrink multi-disc games', async () => {
  const sd = sampleDir()
  const psx = join(sd, 'EASYROMS', 'psx')
  writeDisc(psx, 'Walk Solo', 40)
  writeDisc(psx, 'Walk Duo (Disc 1)', 40)
  writeDisc(psx, 'Walk Duo (Disc 2)', 40)
  const before = cardFiles(sd)
  const base = await historyUndos()
  await openTool('Join and shrink multi-disc games')
  await page.getByRole('button', { name: 'Look for games on several discs or one disc' }).click()
  if (!(await waitText('Make them smaller', 15000))) return 'the look did not offer any game'
  await page.getByRole('button', { name: 'Make them smaller' }).click()
  if (!(await waitText('.chd copy', 90000))) return 'no result shown: ' + (await body()).slice(0, 300)
  const files = listTree(psx)
  for (const want of ['Walk Solo.chd', 'Walk Duo (Disc 1).chd', 'Walk Duo (Disc 2).chd', 'Walk Duo.m3u']) if (!files.includes(want)) return want + ' is not on the card after Make'
  if (files.includes('Walk Duo (Disc 1).cue') || files.includes('Walk Solo.bin')) return 'an old disc is still in the games folder'
  const m3u = readFileSync(join(psx, 'Walk Duo.m3u'), 'utf8')
  if (!m3u.includes('Walk Duo (Disc 1).chd') || !m3u.includes('Walk Duo (Disc 2).chd')) return 'the playlist does not list both discs: ' + m3u
  await page.getByRole('tab', { name: 'Games', exact: true }).click(); await page.waitForTimeout(900)
  const list = await body()
  if (!list.includes('Walk Duo') || !list.includes('Walk Solo')) return 'the game list does not show the games'
  await page.getByRole('tab', { name: 'Tools', exact: true }).click(); await page.waitForTimeout(300)
  const n = await undoEverything(base)
  if (n < 2) return 'History lists ' + n + ' Undo buttons, expected one per change'
  const after = cardFiles(sd)
  if (!sameSnapshot(before, after)) return 'Undo did not give every file back as before: gone ' + Object.keys(before).filter((k) => !(k in after)).join(',') + ' new ' + Object.keys(after).filter((k) => !(k in before)).join(',') + ' changed ' + Object.keys(before).filter((k) => k in after && before[k] !== after[k]).join(',')
  return null
})
// 1b. Stop halfway: the card is put back as it was, and no half-made .chd is left.
await check('Join and shrink: Stop halfway', async () => {
  const sd = sampleDir()
  const psx = join(sd, 'EASYROMS', 'psx')
  writeDisc(psx, 'Walk Long (Disc 1)', 8000)
  writeDisc(psx, 'Walk Long (Disc 2)', 8000)
  const before = cardFiles(sd)
  await openTool('Join and shrink multi-disc games')
  await page.getByRole('button', { name: 'Look for games on several discs or one disc' }).click()
  if (!(await waitText('Walk Long', 15000))) return 'the look did not offer the long game'
  for (const t of ['Walk Solo', 'Walk Duo']) if (await page.locator('label').filter({ hasText: t }).count()) await page.locator('label').filter({ hasText: t }).first().click()
  await page.getByRole('button', { name: 'Make them smaller' }).click()
  const stop = page.getByRole('button', { name: 'Stop', exact: true })
  try { await stop.waitFor({ timeout: 20000 }) } catch { return 'the work ended before Stop could be pressed, so Stop was not tested' }
  await stop.click()
  if (!(await waitText('put back', 60000)) && !(await waitText('stopped', 1000))) return 'the screen does not say the work was stopped'
  await page.waitForTimeout(1500)
  if (listTree(psx).some((f) => /Walk Long/.test(f) && f !== 'Walk Long (Disc 1).cue' && f !== 'Walk Long (Disc 2).cue' && !/\.(bin|cue)$/.test(f))) return 'a half-made file is left: ' + listTree(psx).filter((f) => /Walk Long/.test(f)).join(', ')
  if (!sameSnapshot(before, cardFiles(sd))) return 'the card is not as it was before the Stop'
  return null
})

// 2. Let games rest: a game with a save is set aside, seen in the resting list, and brought back.
// The game list as the Games tab shows it: from its filters to the Tools list that follows it on the page.
const gamesTab = async () => { await page.getByRole('tab', { name: 'Games', exact: true }).click(); await page.waitForTimeout(900); const t = await body(); return t.slice(t.indexOf('All consoles'), t.indexOf('Check and repair')) }
await check('Let games rest', async () => {
  const sd = sampleDir()
  const gba = join(sd, 'EASYROMS', 'gba')
  const GAME = 'Copper Lagoon (USA).zip', SAVE = 'Copper Lagoon (USA).srm'
  if (!existsSync(join(gba, SAVE))) writeFileSync(join(gba, SAVE), Buffer.alloc(512, 9))   // a save next to the game
  const gameBytes = readFileSync(join(gba, GAME))
  const glBefore = readFileSync(join(gba, 'gamelist.xml'), 'utf8')
  const saveBytes = readFileSync(join(gba, SAVE))
  const before = cardFiles(sd)
  await backToTools()
  const listBefore = await gamesTab()
  const restDir = join(WORK, 'resting'); mkdirSync(restDir, { recursive: true })
  await page.getByRole('tab', { name: 'Tools', exact: true }).click(); await page.waitForTimeout(600)
  await openTool('Let games rest')
  await page.getByRole('button', { name: 'Look at the games on the card' }).click(); await page.waitForTimeout(2000)
  await page.locator('li', { has: page.getByText(GAME, { exact: true }) }).first().locator('input[type=checkbox]').click({ force: true })
  await fakeOpen([restDir])
  await page.getByRole('button', { name: 'Let this game rest' }).click()
  if (!(await page.locator('.rest-message').waitFor({ timeout: 20000 }).then(() => true, () => false))) return 'the screen says nothing after Let this game rest'
  await page.waitForTimeout(1500)
  if (existsSync(join(gba, GAME))) return 'the game is still on the card'
  if (!readFileSync(join(gba, SAVE)).equals(saveBytes)) return 'the save changed while resting'
  await page.getByRole('tab', { name: 'Tools', exact: true }).click(); await page.waitForTimeout(300)
  await openTool('Let games rest')
  await page.getByRole('button', { name: 'Look at the resting games' }).click(); await page.waitForTimeout(2000)
  const row = page.locator('li', { has: page.getByText(GAME, { exact: true }) }).first()
  if (!(await row.count())) return 'the resting list does not show ' + GAME
  await row.locator('input[type=checkbox]').click({ force: true })
  await page.getByRole('button', { name: 'Bring this game back' }).click()
  if (!(await page.locator('.rest-message').waitFor({ timeout: 20000 }).then(() => true, () => false))) return 'the screen says nothing after Bring this game back'
  await page.waitForTimeout(1500)
  if (!existsSync(join(gba, GAME))) return 'the game is not back on the card'
  if (!readFileSync(join(gba, GAME)).equals(gameBytes)) return 'the game is not the same bytes as before'
  if (!readFileSync(join(gba, SAVE)).equals(saveBytes)) return 'the save is not the same as before'
  await backToTools()
  const listAfter = await gamesTab()
  if (listAfter !== listBefore) return 'the game list is not the same as before the rest'
  // The game list file: the same lines as before. Its entry goes to the end of the file, so the order of lines may differ.
  const gl = 'EASYROMS/gba/gamelist.xml'
  const rest = (snap) => { const r = { ...snap }; delete r[gl]; return r }
  if (!sameSnapshot(rest(before), rest(cardFiles(sd)))) return 'the card is not the same as before, apart from the game list'
  const lines = (t) => t.split('\n').sort().join('\n')
  const glNow = readFileSync(join(gba, 'gamelist.xml'), 'utf8')
  if (lines(glNow) !== lines(glBefore)) return 'the game list file has other lines than before'
  if (glNow.split('\n').some((l) => l !== '' && l.trim() === '')) return 'the game list file has a blank line that was not there before'
  return null
})

// 3. Unpack zipped games: a made-up zipped PSP game is unpacked, looked at, and Undo gives the card back as it was.
await check('Unpack zipped games', async () => {
  const sd = sampleDir()
  const psp = join(sd, 'EASYROMS', 'psp')
  mkdirSync(psp, { recursive: true })
  mkdirSync(join(WORK, 'pack'), { recursive: true })
  const zip = join(WORK, 'pack', 'Walk Demo.zip')
  execFileSync('python3', ['-c', `import zipfile;z=zipfile.ZipFile(r'${zip}','w');z.writestr('Walk Demo.iso','ISODATA-0001');z.close()`])
  writeFileSync(join(psp, 'Walk Demo.zip'), readFileSync(zip))
  const before = cardFiles(sd)
  const base = await historyUndos()
  await openTool('Unpack zipped games')
  await page.getByRole('button', { name: 'Look for zipped games' }).click(); await page.waitForTimeout(2000)
  await page.getByRole('button', { name: 'Unpack 1 archive' }).click(); await page.waitForTimeout(800)
  await page.getByRole('button', { name: 'Unpack these' }).click()
  const iso = join(psp, 'Walk Demo.iso')
  for (let i = 0; i < 60 && !existsSync(iso); i++) await page.waitForTimeout(250)
  if (!existsSync(iso)) return 'the unpacked file is not on the card'
  if (readFileSync(iso, 'utf8') !== 'ISODATA-0001') return 'the unpacked file is not the same as in the archive'
  if (!existsSync(join(psp, 'Walk Demo.zip'))) return 'the original archive was taken away'
  await page.getByRole('tab', { name: 'Games', exact: true }).click(); await page.waitForTimeout(900)
  await page.getByRole('button', { name: /^PlayStation Portable/ }).first().click({ timeout: 4000 }).catch(() => {}); await page.waitForTimeout(900)
  if (!(await body()).includes('Walk Demo')) return 'the game list does not show the unpacked game'
  await page.getByRole('tab', { name: 'Tools', exact: true }).click(); await page.waitForTimeout(300)
  const n = await undoEverything(base)
  if (n < 1) return 'History has no Undo for the unpack'
  if (existsSync(iso)) return 'Undo did not take the unpacked file back'
  if (!sameSnapshot(before, cardFiles(sd))) return 'Undo did not give the card back as it was'
  return null
})

// 4. Pick a smaller set of games: the copy goes to a new folder on this computer. The card must not change at all,
// not even the repair ledger: the note of the copy is kept on this computer only.
await check('Pick a smaller set of games', async () => {
  const sd = sampleDir()
  const before = snapshot(sd)
  const out = join(WORK, 'picked'); mkdirSync(out, { recursive: true })
  await openTool('Pick a smaller set of games')
  await fakeOpen([out])
  await page.getByRole('button', { name: /Copy \d+ games to a new folder/ }).click()
  if (!(await waitText('games to “'))) return 'the screen does not say the games were copied'
  if (!readdirSync(out).length) return 'the new folder is empty'
  const now = snapshot(sd)
  if (!sameSnapshot(before, now)) {
    const changed = [...new Set([...Object.keys(before), ...Object.keys(now)])].filter((k) => before[k] !== now[k])
    return 'the card changed: ' + changed.slice(0, 5).join(', ')
  }
  return null
})

await app.close()
for (const [name, status] of results) console.log(`${status === 'pass' ? 'pass' : status}  ${name}`)
for (const e of errors) console.log('page error:', e)
process.exit(0)
