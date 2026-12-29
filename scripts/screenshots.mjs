import { mkdir } from 'node:fs/promises'
import { _electron as electron } from 'playwright-core'

const args = process.platform === 'linux' && process.getuid?.() === 0 ? ['--no-sandbox', '.'] : ['.']
const folder = 'docs/images'
await mkdir(folder, { recursive: true })

const app = await electron.launch({ args: ['--force-device-scale-factor=2', ...args] })
try {
  const page = await app.firstWindow()
  page.setDefaultTimeout(8000)
  page.on('pageerror', (error) => {
    console.error(error)
    process.exitCode = 1
  })
  await page.emulateMedia({ colorScheme: 'light' })
  // The first page asks how much the app should do. It is answered here, once, before any card is shown.
  await page.getByRole('heading', { name: 'How much should the app do for you?' }).waitFor()
  await page.screenshot({ path: `${folder}/app-question.png` })
  await page.getByRole('button', { name: 'Do it for me' }).click()
  await page.getByRole('button', { name: 'Try a sample card' }).waitFor()
  await page.screenshot({ path: `${folder}/app-welcome.png` })

  await page.getByRole('button', { name: 'Try a sample card' }).click()
  await page.getByRole('tab', { name: 'Overview', selected: true }).waitFor()
  await page.screenshot({ path: `${folder}/app-card-light.png` })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.screenshot({ path: `${folder}/app-card-dark.png` })

  await page.emulateMedia({ colorScheme: 'light' })

  // The copy report check runs after the last screenshot that shows the card header, so its "Copied" line stays out of every picture.

  await page.getByRole('tab', { name: 'Games' }).click()
  const search = page.getByRole('searchbox', { name: 'Search games' })
  const resultLine = page.locator('p.result-line')
  await resultLine.getByText(/games on \d+ consoles?$/).waitFor()
  await search.fill('Lantern')
  await resultLine.getByText(/games? match/).waitFor()
  await page.waitForTimeout(300) // let the disclosure arrows finish turning
  await page.screenshot({ path: `${folder}/app-games.png` })

  // Cheats: the sample SNES game, two made-up codes typed, a third added, one switched off, then saved to the sample card.
  // Nothing is fetched from the internet here: the public lists load only when "Show codes" is pressed.
  await page.getByRole('button', { name: /^Cheats for Lantern Road/ }).click()
  await page.getByRole('heading', { name: /^Cheats for Lantern Road/ }).waitFor()
  const addCheat = async (what, code) => {
    await page.getByLabel('What it does', { exact: true }).fill(what)
    await page.getByLabel('Code', { exact: true }).fill(code)
    await page.getByRole('button', { name: 'Add', exact: true }).click()
    await page.getByRole('checkbox', { name: `Turn on ${what}` }).waitFor()
  }
  await addCheat('Infinite lives', '7E0DBE03')
  await addCheat('Extra energy', '7E0DBF09')
  await addCheat('Big jump', 'c29b-ef0f')
  await page.getByRole('checkbox', { name: 'Turn on Big jump' }).uncheck()
  await page.getByRole('button', { name: 'Save to card' }).click()
  await page.getByText('Saved to cheats/snes/Lantern Road (Japan).cht.').waitFor()
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.waitForTimeout(300)
  await page.screenshot({ path: `${folder}/app-cheats.png` })
  await page.getByRole('button', { name: 'Back to games' }).click()
  await page.getByRole('button', { name: /^Cheats for Lantern Road/ }).waitFor()

  await search.fill('')
  await page.getByRole('radio', { name: 'Duplicates' }).check()
  await resultLine.getByText(/extra copies, using/).waitFor()
  await page.waitForTimeout(300)
  await page.screenshot({ path: `${folder}/app-duplicates.png` })

  // Artwork: the check runs on first open. The gameplay option stays off, so no picture is fetched from the internet.
  await page.getByRole('radio', { name: 'Artwork' }).check()
  await page.getByRole('checkbox', { name: 'Show gameplay pictures from the internet' }).waitFor()
  // The stand-in filter shows the games whose picture is the shared cartridge drawing on the sample card.
  await page.getByLabel('Show', { exact: true }).selectOption({ label: 'Stand-in picture' })
  // Pictures load only when their row is on screen, so the first row is scrolled into view before waiting for a picture.
  await page.locator('.art-box').first().scrollIntoViewIfNeeded()
  await page.locator('.art-box img').first().waitFor()
  // Pictures load when their row is near the screen, so each row is scrolled into view, then the page goes back to the top.
  for (const row of await page.locator('.art-rows li').all()) await row.scrollIntoViewIfNeeded()
  // Wait until every shown picture has loaded, not just the first one.
  await page.waitForFunction(
    () => {
      const images = [...document.querySelectorAll('.art-box img')]
      return images.length >= 8 && images.every((img) => img.complete && img.naturalWidth > 0)
    },
    null,
    { timeout: 15000 }
  )
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.waitForTimeout(300)
  await page.screenshot({ path: `${folder}/app-artwork.png` })
  await page.getByRole('radio', { name: 'Duplicates' }).check()
  await resultLine.getByText(/extra copies, using/).waitFor()

  // Setting games aside: tick, preview, cancel, preview again, set aside, check History, then undo.
  const copy = (name) => page.getByRole('checkbox', { name: `Set aside ${name}` })
  const selection = page.getByRole('region', { name: 'Selected copies' })
  await copy('Starlight Racer (Europe).zip').check()
  await copy('Moonlit Garden (Japan).zip').check()
  await copy('Pixel Knight (Japan).zip').check()
  await selection.getByText('3 copies selected').waitFor()
  await selection.getByRole('button', { name: 'Preview' }).click()
  await page.getByText('Saves stay where they are.').waitFor()
  await page.getByRole('button', { name: 'Cancel' }).click()
  await selection.getByText('3 copies selected').waitFor()
  await selection.getByRole('button', { name: 'Preview' }).click()
  await page.getByRole('button', { name: 'Set aside 3 files' }).waitFor()
  await page.waitForTimeout(300)
  await page.screenshot({ path: `${folder}/app-preview.png` })
  await page.getByRole('button', { name: 'Set aside 3 files' }).click()
  await page.locator('p.result', { hasText: '3 files set aside.' }).waitFor()
  // The copies have moved, so the library no longer lists them.
  await copy('Starlight Racer (Europe).zip').waitFor({ state: 'detached' })

  await page.getByRole('tab', { name: 'History' }).click()
  await page.getByRole('button', { name: /^Undo Set aside/ }).waitFor()
  await page.waitForTimeout(300)
  await page.screenshot({ path: `${folder}/app-history.png` })
  await page.getByRole('button', { name: /^Undo Set aside/ }).click()
  await page.getByRole('button', { name: 'Put back' }).click()
  await page.locator('p.result', { hasText: '3 files put back.' }).waitFor()

  // Put back, the copies are listed again.
  await page.getByRole('tab', { name: 'Games' }).click()
  await copy('Starlight Racer (Europe).zip').waitFor()

  // Logs: the sample card's start-up, settings and port logs. The findings are listed above the logs.
  await page.getByRole('tab', { name: 'Logs' }).click()
  await page.getByRole('heading', { name: 'What we found' }).waitFor()
  await page.locator('.log-row', { hasText: 'Sample Port' }).click()
  await page.locator('.log-line').first().waitFor()
  // The page goes back to the top, so the heading and the findings are in the picture.
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.waitForTimeout(300)
  await page.screenshot({ path: `${folder}/app-logs.png` })
  // Copy for sharing: the message appears, and the text reaches the clipboard from the main process.
  await page.getByRole('button', { name: 'Copy for sharing' }).click()
  await page.getByText(/^Copied\. Passwords, Wi-Fi names and addresses/).waitFor()
  await page.getByRole('button', { name: 'Check again' }).click()

  await page.getByRole('tab', { name: 'Backup' }).click()
  await page.getByRole('button', { name: 'Back up now' }).click()
  await page.getByText(/^Backup finished and checked/).waitFor()
  await page.getByText('Open backup folder').waitFor()
  await page.screenshot({ path: `${folder}/app-backup.png` })

  // Saves: the copies switch and the save list on the sample card. Nothing is changed here.
  await page.getByRole('tab', { name: 'Saves' }).click()
  await page.getByRole('heading', { name: 'Copies on this computer' }).waitFor()
  await page.getByRole('heading', { name: 'Copies on this computer' }).scrollIntoViewIfNeeded()
  await page.waitForTimeout(300)
  await page.screenshot({ path: `${folder}/app-saves.png` })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.screenshot({ path: `${folder}/app-saves-dark.png` })
  await page.emulateMedia({ colorScheme: 'light' })

  // Wi-Fi for the handheld: the write form only. Nothing is typed, previewed or written.
  await page.getByRole('tab', { name: 'Tools' }).click()
  await page.getByRole('button', { name: 'Open Wi-Fi for the handheld' }).click()
  await page.getByRole('heading', { name: 'Write the network name and password' }).waitFor()
  await page.getByRole('heading', { name: 'Write the network name and password' }).scrollIntoViewIfNeeded()
  await page.waitForTimeout(300)
  await page.screenshot({ path: `${folder}/app-wifi.png` })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.screenshot({ path: `${folder}/app-wifi-dark.png` })
  await page.emulateMedia({ colorScheme: 'light' })
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Open Wi-Fi for the handheld' }).waitFor()

  // Problems: the Games tab's Problems choice. The first check runs on opening; nothing is fixed here.
  await page.getByRole('tab', { name: 'Games' }).click()
  await page.getByRole('radio', { name: 'Problems' }).check()
  await page.getByText(/games? may not start\./).waitFor()
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.waitForTimeout(300)
  await page.screenshot({ path: `${folder}/app-problems.png` })

  // Handheld: the helper, startup volume, backgrounds, recording and Last played. Nothing is saved here.
  await page.getByRole('tab', { name: 'Handheld' }).click()
  await page.getByRole('heading', { name: 'Last played', exact: true }).waitFor()
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.waitForTimeout(300)
  await page.screenshot({ path: `${folder}/app-handheld.png` })

  // Play: total time, boards, what next, and badges from the sample card's made-up play history.
  await page.getByRole('tab', { name: 'Play' }).click()
  await page.getByRole('button', { name: 'Another one' }).waitFor()
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.waitForTimeout(300)
  await page.screenshot({ path: `${folder}/app-play.png` })

  // Move to a new system, practice only: the made-up cards and image, so the step list and the step 4 check can be shown.
  await page.getByRole('tab', { name: 'Overview' }).click()
  await page.getByRole('button', { name: 'Move to a new system' }).click()
  await page.getByRole('heading', { name: 'Move to a new system' }).waitFor()
  await page.getByRole('button', { name: 'Choose a folder' }).click()
  await page.getByRole('button', { name: 'Check what will be copied' }).click()
  await page.getByRole('button', { name: 'Copy now' }).click()
  await page.getByText(/^Copied to/).waitFor({ timeout: 240000 })
  await page.getByRole('button', { name: 'Next' }).click()
  await page.getByRole('button', { name: 'Choose this system' }).first().click()
  await page.getByText('Chosen', { exact: true }).first().waitFor()
  await page.getByRole('button', { name: 'Next' }).click()
  await page.getByRole('button', { name: 'Use the practice image' }).click()
  await page.getByText(/^Checked:/).waitFor()
  // The practice image has no published hash, so the page asks the person to go on without one. The script does the same.
  await page.getByText('I understand this file is not checked against a published hash, and I still want to go on.').click()
  await page.getByRole('button', { name: 'Next' }).click()
  await page.getByRole('checkbox', { name: /Card writing is new/ }).click()
  await page.getByRole('radio', { name: /Practice card 16 GB/ }).check()
  await page.getByRole('button', { name: 'Try a practice run' }).click()
  await page.getByText('Nothing was changed.').waitFor()
  await page.waitForTimeout(300)
  await page.screenshot({ path: `${folder}/app-move-write.png` })
  await page.getByRole('button', { name: 'Back to the card' }).click()
  await page.getByRole('tab', { name: 'Overview', selected: true }).waitFor()
  await page.getByRole('button', { name: 'Move to a new system' }).click()
  await page.getByRole('heading', { name: 'Move to a new system' }).waitFor()
  await page.getByRole('button', { name: 'Start over' }).click()
  await page.getByRole('button', { name: 'Clear my progress' }).click()
  await page.getByRole('button', { name: 'Move to a new system' }).waitFor()
  await page.getByRole('button', { name: 'Move to a new system' }).click()
  await page.getByRole('heading', { name: 'Move to a new system' }).waitFor()
  await page.screenshot({ path: `${folder}/app-move.png` })
  await page.getByRole('button', { name: 'Back to the card' }).click()
  await page.getByRole('tab', { name: 'Overview', selected: true }).waitFor()

  // Copy report: the text goes to the clipboard from the main process and must not name any game.
  // This runs after the last screenshot, and the "Copied" line is waited out before Eject.
  await page.getByRole('button', { name: 'Copy card report' }).click()
  await page.getByText(/^Copied\. Paste it where you're asking for help/).waitFor()
  const clipboardText = await app.evaluate(({ clipboard }) => clipboard.readText())
  if (!clipboardText.trim()) throw new Error('Copy report left the clipboard empty')
  for (const title of ['Starlight Racer', 'Moonlit Garden', 'Pixel Knight']) {
    if (clipboardText.includes(title)) throw new Error(`Copied report names a game: ${title}`)
  }
  await page.getByText(/^Copied\. Paste it where you're asking for help/).waitFor({ state: 'detached', timeout: 10000 })

  // Eject: the sample card closes its report, and the main area says it's safe. The card must not reopen by itself.
  await page.getByRole('button', { name: 'Eject' }).click()
  await page.getByRole('heading', { name: "It's safe to take the card out." }).waitFor()
  await page.waitForTimeout(5000)
  await page.getByRole('heading', { name: "It's safe to take the card out." }).waitFor()
  if ((await page.getByRole('tablist', { name: 'Card sections' }).count()) !== 0) {
    throw new Error('The report reopened after eject')
  }
} finally {
  await app.close()
}
