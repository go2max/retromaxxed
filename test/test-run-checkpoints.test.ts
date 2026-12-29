/*
 * Writes the checkpoints of one fixed run (the made-up Game Boy title game, 60 seconds of probe presses) to the file
 * named by RK_TEST_RUN_CHECKPOINTS. The workflow compares these files across platforms (compare-checkpoints.mjs).
 * Without the variable the test is listed as skipped; with the harness but no output file it fails.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { runNative } from '../src/core/test-run/native'
import { probePresses } from '../src/core/test-run/verdict'
import { FRAMES_PER_SECOND } from '../src/core/test-run/rules'

const HARNESS = process.env.RK_TEST_RUN_HARNESS ?? ''
const OUT = process.env.RK_TEST_RUN_CHECKPOINTS ?? ''

describe.skipIf(!HARNESS || !OUT)('checkpoints of one fixed run (needs RK_TEST_RUN_HARNESS and RK_TEST_RUN_CHECKPOINTS)', () => {
  it('writes the checkpoints of the title game, 60 seconds with probe presses', { timeout: 180_000 }, async () => {
    const game = new Uint8Array(readFileSync(fileURLToPath(new URL('./fixtures/test-run/gb/title.gb', import.meta.url))))
    const sha = createHash('sha256').update(game).digest('hex')
    const frames = 60 * FRAMES_PER_SECOND
    const r = await runNative({ harnessPath: HARNESS, game, system: 'gb', presses: probePresses(frames), frames, expectedSha256: sha })
    expect(r.outcome.status).toBe('passed')
    if (r.outcome.status !== 'passed') return
    writeFileSync(OUT, JSON.stringify({ game: sha, frames, checkpoints: r.outcome.checkpoints }, null, 1) + '\n')
    expect(r.outcome.checkpoints.length).toBeGreaterThan(0)
  })
})
