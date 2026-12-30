// Press every media tool once, through the window only (Electron + Playwright, under xvfb).
// Run: xvfb-run -a node scripts/walk/media.mjs [tool title]. Needs a built app: npx electron-vite build.
// Prints one line per tool: "pass" or what is wrong. Exits 1 on a fault. Keep the work folder out of the repo.
import { _electron as electron } from 'playwright-core'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, dirname, relative } from 'node:path'
import { execSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const WORK = process.env.WALK_WORK || join(REPO, '..', '..', 'work', 'walk-media')
const PACK = join(WORK, 'pack')
mkdirSync(join(WORK, 'tmp'), { recursive: true })
mkdirSync(PACK, { recursive: true })
const only = process.argv[2]
const faults = []
const hash = (b) => createHash('sha256').update(b).digest('hex').slice(0, 12)

// Made-up inputs, so the walk needs no real pictures or music.
function makeFixtures() {
  const big = join(PACK, 'big.png')
  const small = join(PACK, 'small.png')
  const junk = join(PACK, 'junk.png')
  const track = join(PACK, 'track.mp3')
  writeFileSync(junk, 'not a picture at all')
  return { big, small, junk, track }
}

function snapshot(root) {
  const out = new Map()
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name)
      if (statSync(p).isDirectory()) walk(p)
      else out.set(relative(root, p).split('\\').join('/'), hash(readFileSync(p)))
    }
  }
  walk(root)
  // The app's own bookkeeping (history, repairs log, set-aside copies) is not the person's card; only their files are compared.
  for (const k of [...out.keys()]) if (/(^|\/)(\.rk3326-studio|rk3326-studio)\//.test(k)) out.delete(k)
  return out
}

function diff(a, b) {
  const added = [...b.keys()].filter((k) => !a.has(k))
  const removed = [...a.keys()].filter((k) => !b.has(k))
  const changed = [...a.keys()].filter((k) => b.has(k) && a.get(k) !== b.get(k))
  return { added, removed, changed }
}

const same = (a, b) => { const d = diff(a, b); return d.added.length + d.removed.length + d.changed.length === 0 }
const describe = (a, b) => { const d = diff(a, b); return `added ${d.added.slice(0, 3).join(', ')} removed ${d.removed.slice(0, 3).join(', ')} changed ${d.changed.slice(0, 3).join(', ')}` }

const fx = makeFixtures()
execSync(`ffmpeg -loglevel error -y -f lavfi -i "sine=frequency=880:duration=1" -ac 1 -ar 22050 "${join(PACK, 'alt.wav')}"`)
execSync(`ffmpeg -loglevel error -y -f lavfi -i "sine=frequency=660:duration=0.3" -ac 1 -ar 22050 "${join(PACK, 'click.wav')}"`)
fx.alt = join(PACK, 'alt.wav')
fx.click = join(PACK, 'click.wav')
// The sample card is made by the app in the work folder; remove leftovers from earlier runs first.
for (const n of readdirSync(join(WORK, 'tmp'))) if (/^rk3326-studio-(sample|backups)-/.test(n)) rmSync(join(WORK, 'tmp', n), { recursive: true, force: true })

// Every start gets its own settings folder (the app exits at once when it sees another copy's).
const app = await launchWithRetry()
const page = await app.firstWindow()
page.setDefaultTimeout(8000)
await page.setViewportSize({ width: 1080, height: 900 })
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()) })
await page.waitForTimeout(1500)
const welcome = page.getByRole('button', { name: /Do it for me/ })
if (await welcome.count()) await welcome.first().click()
await page.getByRole('button', { name: 'Try a sample card' }).click()
await page.waitForTimeout(1500)
const sample = readdirSync(join(WORK, 'tmp')).find((n) => n.startsWith('rk3326-studio-sample-'))
const card = join(WORK, 'tmp', sample)

const tools = {}
const run = async (title, fn, label = title) => {
  if (only && only !== title && only !== label) return
  errors.length = 0
  const problems = []
  try { await openTool(title); await fn(problems) } catch (e) { problems.push('the walk stopped: ' + String(e.message).split('\n')[0]) }
  if (errors.length) problems.push('error in the window: ' + errors[0])
  await page.getByRole('button', { name: 'Back to tools' }).click().catch(() => {})
  await page.waitForTimeout(300)
  const line = problems.length ? 'FAULT ' + problems.join(' ; ') : 'pass'
  console.log(label.padEnd(28), line)
  if (problems.length) faults.push(label)
}
const openTool = async (title) => {
  await page.getByRole('tab', { name: 'Tools', exact: true }).click()
  await page.waitForTimeout(400)
  await page.locator(`xpath=(//*[normalize-space(text())=${JSON.stringify(title)}])[1]/following::button[normalize-space()="Open"][1]`).click()
  await page.waitForTimeout(800)
}
const pickFiles = (files) => app.evaluate(({ dialog }, paths) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: paths }) }, files)
const dropFile = async (selector, file) => {
  const b64 = readFileSync(file).toString('base64')
  await page.evaluate(([sel, data, name]) => {
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0))
    const dt = new DataTransfer()
    dt.items.add(new File([bytes], name))
    document.querySelector(sel).dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }))
  }, [selector, b64, file.split('/').pop()])
}
const screenText = async () => (await page.locator('body').innerText()).replace(/\n+/g, ' | ')
const undoLatest = async (problems, debug) => {
  await page.getByRole('tab', { name: 'History', exact: true }).click()
  await page.waitForTimeout(600)
  if (debug) console.log('   history:', (await screenText()).split('Changes this app made')[1]?.slice(0, 400))
  const undo = page.getByText('Undo', { exact: true }).first()
  if (!(await undo.count())) { problems.push('History has no Undo for the change'); return }
  await undo.click()
  await page.waitForTimeout(500)
  const put = page.getByRole('button', { name: /^(Put back|Remove)$/ })
  if (await put.count()) await put.first().click()
  await page.waitForTimeout(1500)
  if (debug) console.log('   after undo:', (await screenText()).split('Changes this app made')[1]?.slice(0, 300), '| photo on card:', snapshot(card).has('EASYROMS/photos/rk-photo-001.jpg'))
  await page.getByRole('tab', { name: 'Tools', exact: true }).click()
  await page.waitForTimeout(300)
}

// ---- the tools -------------------------------------------------------------
await run('Mac leftover files', async (problems) => {
  writeFileSync(join(card, 'EASYROMS/gba/._Sample game 2.zip'), Buffer.from('00051607000200000004', 'hex'))
  const seeded = snapshot(card)
  await page.getByRole('button', { name: 'Look for Mac leftover files', exact: true }).click()
  await page.waitForTimeout(1500)
  await page.getByRole('button', { name: /^Preview setting aside/ }).click()
  await page.waitForTimeout(1200)
  await page.getByRole('button', { name: 'Set aside these', exact: true }).click().catch(() => problems.push('no "Set aside these" after preview'))
  await page.waitForTimeout(1500)
  if (snapshot(card).has('EASYROMS/gba/._Sample game 2.zip')) problems.push('the Mac file is still on the card')
  await undoLatest(problems)
  if (!same(seeded, snapshot(card))) problems.push('Undo did not give back identical files: ' + describe(seeded, snapshot(card)))
})

await run('Unused pictures and videos', async (problems) => {
  const img = join(card, 'EASYROMS/gba/images/Orphan-image.png')
  copyFileSync(fx.big, img)
  const seeded = snapshot(card)
  await page.getByRole('button', { name: 'Look for unused pictures and videos', exact: true }).click()
  await page.waitForTimeout(1500)
  await page.getByRole('button', { name: 'Choose all', exact: true }).click().catch(() => {})
  await page.getByRole('button', { name: /^Preview/ }).click()
  await page.waitForTimeout(1200)
  await page.getByRole('button', { name: 'Set aside these', exact: true }).click()
  await page.waitForTimeout(1500)
  const gone = !snapshot(card).has('EASYROMS/gba/images/Orphan-image.png')
  if (!gone) problems.push('the unused picture is still on the card')
  await undoLatest(problems)
  if (!same(seeded, snapshot(card))) problems.push('Undo did not give back identical files: ' + describe(seeded, snapshot(card)))
})

await run('Make pictures smaller', async (problems) => {
  const img = join(card, 'EASYROMS/gba/images/Sample game 1-image.png')
  copyFileSync(fx.big, img)
  writeFileSync(join(card, 'EASYROMS/gba/gamelist.xml'), '<?xml version="1.0"?>\n<gameList>\n<game><path>./Sample game 1.zip</path><name>Sample game 1</name><image>./images/Sample game 1-image.png</image></game>\n</gameList>\n')
  const seeded = snapshot(card)
  await page.getByRole('button', { name: 'Look at pictures', exact: true }).click()
  await page.waitForTimeout(2500)
  await page.getByRole('button', { name: /^Make 1 picture smaller/ }).click()
  await page.waitForTimeout(3000)
  if (hash(readFileSync(img)) === hash(readFileSync(fx.big))) problems.push('the picture was not made smaller')
  await undoLatest(problems)
  if (!same(seeded, snapshot(card))) problems.push('Undo did not give back identical files: ' + describe(seeded, snapshot(card)))
})

await run('Make pictures smaller', async (problems) => {
  // The wrong way: the picture changes between the look and the press. Nothing may be written.
  const img = join(card, 'EASYROMS/gba/images/Sample game 1-image.png')
  copyFileSync(fx.big, img)
  writeFileSync(join(card, 'EASYROMS/gba/gamelist.xml'), '<?xml version="1.0"?>\n<gameList>\n<game><path>./Sample game 1.zip</path><name>Sample game 1</name><image>./images/Sample game 1-image.png</image></game>\n</gameList>\n')
  await page.getByRole('button', { name: 'Look at pictures', exact: true }).click()
  await page.waitForTimeout(2500)
  copyFileSync(fx.small, img)
  const seeded = snapshot(card)
  await page.getByRole('button', { name: /^Make 1 picture smaller/ }).click().catch(() => problems.push('no make button after the look'))
  await page.waitForTimeout(2500)
  if (!same(seeded, snapshot(card))) problems.push('a changed picture was written after the preview')
  if (!/changed after the preview|Look again/.test(await screenText())) problems.push('no plain message that the picture changed')
}, 'Make pictures (changed after look)')

await run('Personal photo loader', async (problems) => {
  // The wrong way: cancel the file dialog. Nothing may be copied and no error may show.
  const before = snapshot(card)
  await pickFiles([])
  await page.getByRole('button', { name: 'Choose pictures', exact: true }).click()
  await page.waitForTimeout(1200)
  if (!same(before, snapshot(card))) problems.push('cancelling the dialog changed the card')
  await pickFiles([fx.small])
  const seeded = snapshot(card)
  await page.getByRole('button', { name: 'Choose pictures', exact: true }).click()
  await page.waitForTimeout(1500)
  await page.getByRole('button', { name: 'Copy to the card', exact: true }).click({ timeout: 8000 }).catch(() => problems.push('no "Copy to the card" after choosing a picture'))
  await page.waitForTimeout(2500)
  if (same(seeded, snapshot(card))) problems.push('no picture was copied to the card')
  await undoLatest(problems, 'photo')
  if (!same(seeded, snapshot(card))) problems.push('Undo did not give back identical files: ' + describe(seeded, snapshot(card)))
})

await run('Menu music', async (problems) => {
  const seeded = snapshot(card)
  await page.getByRole('button', { name: 'Look at the menu music', exact: true }).click()
  await page.waitForTimeout(1500)
  console.log('   drop zone present:', await page.locator('.menu-music-drop').count(), '| headings:', (await page.locator('h3').allTextContents()).join(' ; '))
  await dropFile('.menu-music-drop', fx.track)
  await page.waitForTimeout(1500)
  const add = page.getByRole('button', { name: 'Add to the card', exact: true })
  if (!(await add.count())) { problems.push('dropping a track shows no "Add" button: ' + (await screenText()).slice(0, 200)); return }
  await add.click()
  await page.waitForTimeout(2000)
  if (same(seeded, snapshot(card))) problems.push('no track was added')
  await undoLatest(problems)
  if (!same(seeded, snapshot(card))) problems.push('Undo did not give back identical files: ' + describe(seeded, snapshot(card)))
})

await run('Start-up picture', async (problems) => {
  const seeded = snapshot(card)
  await pickFiles([fx.small])
  await page.getByRole('button', { name: 'Choose a picture…', exact: true }).click().catch(() => problems.push('no "Choose a picture" button'))
  await page.waitForTimeout(1500)
  const guess = page.getByRole('button', { name: 'Guess 640 by 480, 24 bit', exact: true })
  if (await guess.count()) { await guess.click({ timeout: 8000 }).catch(() => problems.push('guess button stays disabled after choosing a picture')); await page.waitForTimeout(1500) }
  const write = page.getByRole('button', { name: 'Write the picture', exact: true })
  if (!(await write.count())) { problems.push('no "Write the picture" after the preview: ' + (await screenText()).slice(0, 160)); return }
  await write.click()
  await page.waitForTimeout(2500)
  if (!snapshot(card).has('BOOT/logo.bmp')) problems.push('logo.bmp was not written to the card')
  await undoLatest(problems)
  if (!same(seeded, snapshot(card))) problems.push('Undo did not give back identical files: ' + describe(seeded, snapshot(card)))
})

await run('Remove numbers from titles', async (problems) => {
  // A console folder whose file names start with numbers in order, and whose game list names carry the same numbers.
  const nes = join(card, 'EASYROMS/nes')
  const names = readdirSync(nes).filter((n) => /^Sample game \d+\.zip$/.test(n))
  for (const n of names) {
    const num = n.match(/\d+/)[0].padStart(2, '0')
    const { renameSync } = await import('node:fs')
    renameSync(join(nes, n), join(nes, `${num} - ${n}`))
  }
  const entries = names.map((n) => { const num = n.match(/\d+/)[0].padStart(2, '0'); return `<game><path>./${num} - ${n}</path><name>${num} - Sample game ${n.match(/\d+/)[0]}</name></game>` })
  writeFileSync(join(nes, 'gamelist.xml'), `<?xml version="1.0"?>\n<gameList>\n${entries.join('\n')}\n</gameList>\n`)
  const seeded = snapshot(card)
  await page.getByRole('button', { name: 'Look at the names', exact: true }).click()
  await page.waitForTimeout(2000)
  const t = await screenText()
  const m = t.match(/Change (\d+) titles?/)
  if (!m) { problems.push('no change offered for numbered titles: ' + t.slice(0, 160)); return }
  await page.getByRole('button', { name: new RegExp(`^Change ${m[1]} titles?$`) }).click()
  await page.waitForTimeout(2500)
  if (same(seeded, snapshot(card))) problems.push('the list was not changed')
  await undoLatest(problems)
  if (!same(seeded, snapshot(card))) problems.push('Undo did not give back identical files: ' + describe(seeded, snapshot(card)))
})

await run('Space Saver', async (problems) => {
  await page.getByRole('button', { name: 'Look at the card', exact: true }).click()
  await page.waitForTimeout(1500)
  if (!/could be freed/.test(await screenText())) problems.push('no list of space after looking')
  await page.getByRole('button', { name: 'Look again', exact: true }).click()
  await page.waitForTimeout(1500)
  if (!/could be freed/.test(await screenText())) problems.push('the list went empty after Look again')
  const goTo = page.getByRole('button', { name: /^Go to / }).first()
  if (!(await goTo.count())) problems.push('no way to go to the tool that does the first line: ' + (await page.getByRole('button').allTextContents()).map((x) => x.trim()).join(' ; ').slice(0, 300))
  else {
    const target = (await goTo.textContent()).replace(/^Go to /, '').trim()
    await goTo.click()
    await page.waitForTimeout(800)
    const title = target.split(', ').pop()
    if (!(await page.getByRole('button', { name: 'Back to tools' }).count()) || !(await screenText()).includes(title)) problems.push(`the Go to button did not open ${title}`)
  }
})

await run("What's using the space", async (problems) => {
  await page.getByRole('button', { name: 'Scan this card', exact: true }).click()
  await page.waitForTimeout(2000)
  if (!/Counted \d/.test(await screenText())) problems.push('scan did not finish with a count')
})

await run('Screenshot gallery', async (problems) => {
  // Three made-up screenshots where the handheld keeps them: EASYROMS/_screenshots.
  const dir = join(card, 'EASYROMS/_screenshots')
  mkdirSync(dir, { recursive: true })
  for (const name of ['Sample game 1-2026-12-30-10-00-00.png', 'Sample game 2-2026-12-30-10-05-00.png', 'Sample game 3-2026-12-30-10-10-00.png']) copyFileSync(fx.small, join(dir, name))
  const seeded = snapshot(card)
  await page.getByRole('button', { name: 'Look for screenshots', exact: true }).click()
  await page.waitForTimeout(2000)
  const t = await screenText()
  if (!/3 files|Unmatched/.test(t)) { problems.push('gallery does not show the three screenshots: ' + t.split('Help with this page')[1]?.slice(0, 400)); return }
  await page.getByRole('button', { name: 'Choose all', exact: true }).click()
  // Copy to the computer: the folder dialog is replaced with a made-up folder in the work folder.
  const out = join(WORK, 'export')
  mkdirSync(out, { recursive: true })
  await app.evaluate(({ dialog }, folder) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] }) }, out)
  await page.getByRole('button', { name: 'Copy 3 files to computer', exact: true }).click().catch(() => problems.push('no "Copy 3 files to computer" button'))
  await page.waitForTimeout(2000)
  const copied = join(out, 'Sample game 1-2026-12-30-10-00-00.png')
  if (!existsSync(copied)) problems.push('the copy is not on the computer')
  else if (hash(readFileSync(copied)) !== hash(readFileSync(fx.small))) problems.push('the copy is not the same bytes as the card')
  if (!same(seeded, snapshot(card))) problems.push('copying changed the card: ' + describe(seeded, snapshot(card)))
  // Use one as a game's picture, then Undo it from History.
  const beforePicture = snapshot(card)
  await page.locator('.shot-open').first().click().catch(() => problems.push('no screenshot to open'))
  await page.waitForTimeout(1200)
  await page.getByRole('button', { name: "Use as this game's picture…" }).click().catch(() => problems.push('no "Use as this game\'s picture" button'))
  await page.waitForTimeout(800)
  const gameValue = await page.locator('#shot-art-game option').evaluateAll((opts) => opts.map((o) => o.value).find((v) => v))
  if (!gameValue) problems.push('no game offered for the picture')
  else {
    await page.locator('#shot-art-game').selectOption(gameValue)
    await page.getByRole('button', { name: 'Show the change', exact: true }).click()
    await page.waitForTimeout(1500)
    await page.getByRole('button', { name: 'Save change', exact: true }).click().catch(() => problems.push('no "Save change" after the preview'))
    await page.waitForTimeout(2000)
    if (same(beforePicture, snapshot(card))) problems.push('the game picture was not written')
    await undoLatest(problems)
    if (!same(beforePicture, snapshot(card))) problems.push('Undo of the game picture did not give back identical files: ' + describe(beforePicture, snapshot(card)))
  }
  await page.getByRole('button', { name: 'Back to screenshots', exact: true }).click().catch(() => {})
  await page.getByRole('button', { name: 'Look again', exact: true }).click().catch(() => {})
  await page.waitForTimeout(1200)
  // Delete with Undo.
  await page.getByRole('button', { name: /^Delete 3/ }).click().catch(() => problems.push('no "Delete 3" button'))
  await page.waitForTimeout(800)
  await page.getByRole('button', { name: 'Delete these', exact: true }).click().catch(() => problems.push('no "Delete these" after the preview'))
  await page.waitForTimeout(2000)
  if (snapshot(card).has('EASYROMS/_screenshots/Sample game 1-2026-12-30-10-00-00.png')) problems.push('the screenshot is still on the card after delete')
  await undoLatest(problems)
  if (!same(seeded, snapshot(card))) problems.push('Undo did not give back identical files: ' + describe(seeded, snapshot(card)))
})

await run('Menu sounds', async (problems) => {
  // A made-up theme with one menu sound, in the card's themes folder.
  const theme = join(card, 'EASYROMS/themes/Walk Theme')
  mkdirSync(join(theme, 'sounds'), { recursive: true })
  writeFileSync(join(theme, 'theme.xml'), '<theme>\n  <view name="system">\n    <sound name="Scroll">\n      <path>./sounds/scroll.wav</path>\n    </sound>\n  </view>\n</theme>\n')
  copyFileSync(fx.click, join(theme, 'sounds', 'scroll.wav'))
  const seeded = snapshot(card)
  await page.getByRole('button', { name: 'Look at the menu sounds', exact: true }).click()
  await page.waitForTimeout(1500)
  const t = await screenText()
  if (!/Walk Theme/.test(t)) { problems.push('the made-up theme is not listed: ' + t.split('Help with this page')[1]?.slice(0, 200)); return }
  await pickFiles([fx.alt])
  await page.getByRole('button', { name: 'Replace', exact: true }).first().click()
  await page.waitForTimeout(800)
  await page.getByRole('button', { name: 'Replace the sound', exact: true }).click().catch(() => problems.push('no "Replace the sound" after choosing a file'))
  await page.waitForTimeout(2000)
  if (hash(readFileSync(join(theme, 'sounds', 'scroll.wav'))) !== hash(readFileSync(fx.alt))) problems.push('the sound on the card was not replaced')
  await undoLatest(problems)
  if (!same(seeded, snapshot(card))) problems.push('Undo did not give back identical files: ' + describe(seeded, snapshot(card)))
  // Silence, then Undo.
  await page.getByRole('button', { name: 'Silence', exact: true }).first().click().catch(() => problems.push('no "Silence" button'))
  await page.waitForTimeout(800)
  await page.getByRole('button', { name: 'Replace the sound', exact: true }).click().catch(() => problems.push('no confirm after Silence'))
  await page.waitForTimeout(2000)
  if (same(seeded, snapshot(card))) problems.push('Silence did not change the sound')
  await undoLatest(problems)
  if (!same(seeded, snapshot(card))) problems.push('Undo of Silence did not give back identical files: ' + describe(seeded, snapshot(card)))
  // Replace again, then the restore button puts the original back (it is not an Undo).
  await pickFiles([fx.alt])
  await page.getByRole('button', { name: 'Replace', exact: true }).first().click()
  await page.waitForTimeout(800)
  await page.getByRole('button', { name: 'Replace the sound', exact: true }).click()
  await page.waitForTimeout(2000)
  await page.getByRole('button', { name: 'Restore theme sounds', exact: true }).click().catch(() => problems.push('no "Restore theme sounds" button'))
  await page.waitForTimeout(2000)
  if (hash(readFileSync(join(theme, 'sounds', 'scroll.wav'))) !== hash(readFileSync(fx.click))) problems.push('Restore did not put the original sound back')
})

await run('Themes and video previews', async (problems) => {
  mkdirSync(join(card, 'EASYROMS/gba/videos'), { recursive: true })
  copyFileSync(fx.click, join(card, 'EASYROMS/gba/videos/Sample game 1-video.mp4'))
  const seeded = snapshot(card)
  await page.getByRole('button', { name: 'Look at themes and video previews', exact: true }).click()
  await page.waitForTimeout(2000)
  const t = await screenText()
  if (!/Not now|Yes, add it|Themes/.test(t)) problems.push('no plain answer about themes')
  const notNow = page.getByRole('button', { name: 'Not now', exact: true })
  if (await notNow.count()) { await notNow.click(); await page.waitForTimeout(800); if (/Yes, add it/.test(await screenText())) problems.push('Not now did not close the question') }
  const setAside = page.getByRole('button', { name: 'Set aside', exact: true })
  if (!(await setAside.count())) { problems.push('no "Set aside" for the videos or themes'); return }
  await setAside.first().click()
  await page.waitForTimeout(800)
  const askFirst = page.getByRole('button', { name: 'Yes, set it aside', exact: true })
  if (await askFirst.count()) { await askFirst.click(); await page.waitForTimeout(800) }
  await page.getByRole('button', { name: 'Set aside these', exact: true }).click().catch(() => problems.push('no "Set aside these" after the choice'))
  await page.waitForTimeout(2000)
  if (same(seeded, snapshot(card))) problems.push('nothing was set aside')
  await undoLatest(problems)
  if (!same(seeded, snapshot(card))) problems.push('Undo did not give back identical files: ' + describe(seeded, snapshot(card)))
})

// Offline: the requests are blocked in the main process, so the look fails. The walk never contacts the internet.
await run('Find missing pictures', async (problems) => {
  await app.evaluate(({ net }) => {
    globalThis.__walkNetFetch = net.fetch
    net.fetch = async () => { throw new Error('blocked by the walk') }
  })
  try {
    await page.getByRole('button', { name: 'Look for missing pictures', exact: true }).click()
    await page.waitForTimeout(3000)
    const t = await screenText()
    if (!/Couldn't reach Libretro's picture server\. Check the internet connection and try again\./.test(t)) problems.push('no plain sentence for the offline case: ' + t.split('Help with this page')[1]?.slice(0, 200))
    if (!(await page.getByRole('button', { name: 'Try again', exact: true }).count())) problems.push('no "Try again" button after the offline look')
  } finally {
    await app.evaluate(({ net }) => { net.fetch = globalThis.__walkNetFetch })
  }
})

await app.close()
const failed = faults.length
console.log(failed ? `${failed} tool(s) with a fault` : 'all pressed tools passed')
process.exit(failed ? 1 : 0)

async function launchWithRetry() {
  for (let i = 0; i < 12; i++) {
    try {
      return await electron.launch({ args: ['--no-sandbox', `--user-data-dir=${join(WORK, 'ud' + Date.now() + i)}`, '.'], cwd: REPO, env: { ...process.env, TMPDIR: join(WORK, 'tmp'), HOME: join(WORK, 'home' + Date.now() + i), XDG_CONFIG_HOME: join(WORK, 'cfg' + Date.now() + i) } })
    } catch (e) {
      console.log('launch retry', i, String(e.message).split('\n')[0])
      await new Promise((r) => setTimeout(r, 2000))
    }
  }
  throw new Error('the app did not start')
}
