import { defineConfig } from 'vitest/config'

export default defineConfig({
  // Tests check results, not speed, unless they say so. A busy computer needs more than the usual 5 seconds.
  // Two minutes: the handheld's scripts make every write reach the disk, and on a build computer whose other tests write
  // gigabytes at the same time, one such moment can take seconds. Tests about speed measure it themselves.
  test: { testTimeout: 120_000, hookTimeout: 60_000 }
})
