import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { expect, it } from 'vitest'
import { buildApp } from '../src/core/handheld'

// Builds the handheld app exactly as the card gets it. The real-Debian run (scripts/handheld-real-debian/run.sh) sets
// RK3326_BUILD_APP_TO to a file in its own work folder and runs the app from there. Without it, this only checks the build.
it('builds the handheld app with its start-up scripts written in', () => {
  const app = buildApp()
  expect(app).toContain('PAYLOAD_BOOT=$(cat <<')
  expect(app).toContain('PAYLOAD_GAME_START=$(cat <<')
  expect(app).toContain('PAYLOAD_GAME_END=$(cat <<')
  expect(app).not.toContain('#@@PAYLOADS@@')
  expect(app).not.toContain('#@@SCREENS@@')
  const out = process.env.RK3326_BUILD_APP_TO
  if (out) {
    mkdirSync(dirname(out), { recursive: true })
    writeFileSync(out, app, { mode: 0o755 })
  }
})
