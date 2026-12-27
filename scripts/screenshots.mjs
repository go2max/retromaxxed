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

  await page.getByRole('tab', { name: 'Backup' }).click()
  await page.getByRole('button', { name: 'Back up now' }).click()
  await page.getByText(/^Backup finished and checked/).waitFor()
  await page.getByText('Open backup folder').waitFor()
  await page.screenshot({ path: `${folder}/app-backup.png` })
} finally {
  await app.close()
}
