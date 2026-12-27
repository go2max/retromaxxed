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
  await page.getByRole('button', { name: 'Try a sample card' }).waitFor()
  await page.screenshot({ path: `${folder}/app-welcome.png` })

  await page.getByRole('button', { name: 'Try a sample card' }).click()
  await page.getByRole('tab', { name: 'Overview', selected: true }).waitFor()
  await page.screenshot({ path: `${folder}/app-card-light.png` })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.screenshot({ path: `${folder}/app-card-dark.png` })

  await page.emulateMedia({ colorScheme: 'light' })

  // Copy report: the text goes to the clipboard from the main process and must not name any game.
  await page.getByRole('button', { name: 'Copy card report' }).click()
  await page.getByText(/^Copied\. Paste it where you're asking for help/).waitFor()
  const clipboardText = await app.evaluate(({ clipboard }) => clipboard.readText())
  if (!clipboardText.trim()) throw new Error('Copy report left the clipboard empty')
  for (const title of ['Starlight Racer', 'Moonlit Garden', 'Pixel Knight']) {
    if (clipboardText.includes(title)) throw new Error(`Copied report names a game: ${title}`)
  }

  await page.getByRole('tab', { name: 'Games' }).click()
  const search = page.getByRole('searchbox', { name: 'Search games' })
  const resultLine = page.locator('p.result-line')
  await resultLine.getByText(/games on \d+ consoles?$/).waitFor()
  await search.fill('Lantern')
  await resultLine.getByText(/games? match/).waitFor()
  await page.waitForTimeout(300) // let the disclosure arrows finish turning
  await page.screenshot({ path: `${folder}/app-games.png` })

  await search.fill('')
  await page.getByRole('radio', { name: 'Duplicates' }).check()
  await resultLine.getByText(/extra copies, using/).waitFor()
  await page.waitForTimeout(300)
  await page.screenshot({ path: `${folder}/app-duplicates.png` })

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
  await page.getByRole('button', { name: /^Undo / }).waitFor()
  await page.waitForTimeout(300)
  await page.screenshot({ path: `${folder}/app-history.png` })
  await page.getByRole('button', { name: /^Undo / }).click()
  await page.getByRole('button', { name: 'Put back' }).click()
  await page.locator('p.result', { hasText: '3 files put back.' }).waitFor()

  // Put back, the copies are listed again.
  await page.getByRole('tab', { name: 'Games' }).click()
  await copy('Starlight Racer (Europe).zip').waitFor()

  await page.getByRole('tab', { name: 'Backup' }).click()
  await page.getByRole('button', { name: 'Back up now' }).click()
  await page.getByText(/^Backup finished and checked/).waitFor()
  await page.getByText('Open backup folder').waitFor()
  await page.screenshot({ path: `${folder}/app-backup.png` })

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
