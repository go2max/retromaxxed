import { defineConfig } from 'vitest/config'

export default defineConfig({
  // Tests check results, not speed, unless they say so. A busy computer needs more than the usual 5 seconds.
  test: { testTimeout: 30_000, hookTimeout: 30_000 }
})
