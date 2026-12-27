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
  await page.getByRole('heading', { name: 'Set up for an RK3326 handheld' }).waitFor()
  await page.screenshot({ path: `${folder}/app-card-light.png` })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.screenshot({ path: `${folder}/app-card-dark.png` })
} finally {
  await app.close()
}
