/**
 * Starts the built app once and stops with an error when it doesn't open. The tests never start the app itself, so a
 * module that can't be loaded would pass them all. Run it after "npm run build": node scripts/check-start.mjs
 * On Linux without a screen: xvfb-run -a node scripts/check-start.mjs
 * It looks at two parts of the app's own self-check. The rest needs a packaged copy (see package.yml).
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const NEEDED = ['window loads', 'sample card opens']
const electron = createRequire(import.meta.url)('electron')
const temp = mkdtempSync(join(tmpdir(), 'rk3326-start-'))
try {
  const run = spawnSync(electron, ['--no-sandbox', `--user-data-dir=${join(temp, 'data')}`, '.'], {
    env: { ...process.env, RK3326_SELF_CHECK: '1', TMPDIR: temp, TEMP: temp, TMP: temp },
    encoding: 'utf8',
    timeout: 60_000
  })
  const file = join(temp, 'rk3326-self-check.json')
  if (!existsSync(file)) {
    console.error(`The app did not open (${run.error?.message ?? `exit code ${run.status}`}).\n${run.stdout ?? ''}${run.stderr ?? ''}`)
    process.exitCode = 1
  } else {
    const { checks } = JSON.parse(readFileSync(file, 'utf8'))
    for (const name of NEEDED) {
      const check = checks.find((c) => c.name === name)
      console.log(`${check?.ok === true ? 'pass' : 'FAIL'}  ${name}  (${check?.detail ?? 'not run'})`)
      if (check?.ok !== true) process.exitCode = 1
    }
    const noHandler = /No handler registered for '[^']+'/.exec(`${run.stdout}${run.stderr}`)
    if (noHandler) {
      console.error(`The window asked for something the app doesn't answer: ${noHandler[0]}`)
      process.exitCode = 1
    }
  }
} finally {
  rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}
