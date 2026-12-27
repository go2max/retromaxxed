// Opens the built app and takes the pictures used in the README and photobook.
// Run with: npm run screenshots
import { mkdir } from 'node:fs/promises'
import { _electron as electron } from 'playwright-core'

const args = process.platform === 'linux' && process.getuid?.() === 0 ? ['--no-sandbox', '.'] : ['.']
const folder = 'docs/images'
await mkdir(folder, { recursive: true })

const app = await electron.launch({ args: ['--force-device-scale-factor=2', ...args] })
try {
  const page = await app.firstWindow()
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
  await page.getByRole('tab', { name: 'Games' }).click()
  await page.getByRole('tabpanel').getByText('No games found on this card.', { exact: true }).or(page.getByText(/^About /)).waitFor()
  await page.screenshot({ path: `${folder}/app-games.png` })

  await page.getByRole('tab', { name: 'Backup' }).click()
  await page.getByRole('button', { name: 'Back up now' }).click()
  await page.getByText(/^Backup finished and checked/).waitFor()
  await page.getByText('Open backup folder').waitFor()
  await page.screenshot({ path: `${folder}/app-backup.png` })
} finally {
  await app.close()
}
