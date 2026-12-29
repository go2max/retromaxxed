/*
 * A child that crashes, floods its output, or goes silent never takes the app down: the engine ends the run with a
 * plain outcome and the child is gone. Uses real child processes (node), so it runs the same on every platform.
 */
import { describe, expect, it } from 'vitest'
import { spawn } from 'node:child_process'
import { drive } from '../src/core/test-run/engine'
import { LIMITS } from '../src/core/test-run/rules'

const rec = { format: 'rk-test-run-recording', version: 1, game: { sha256: 'a'.repeat(64), system: 'gb', bytes: 1 }, emulator: { name: 'x', version: '1' }, frames: 600, presses: [] } as never

function child(script: string) {
  return spawn(process.execPath, ['-e', script], { stdio: ['pipe', 'pipe', 'ignore'] })
}

describe('a crashing child cannot take the app down', () => {
  it('a segfault stand-in (exit code 139, no output) ends as a core error', async () => {
    const c = child('process.exit(139)')
    const d = await drive(c, rec, [Buffer.from('frames 600\n')], { wallMs: 30_000 })
    expect(d.outcome).toEqual({ status: 'failed', reason: 'core-error' })
    expect(c.exitCode ?? c.signalCode).not.toBeNull()
  }, 60_000)

  it('endless output is cut off, and the child is killed', async () => {
    const c = child("setInterval(() => process.stdout.write('x'.repeat(65536)), 0)")
    const d = await drive(c, rec, [Buffer.from('frames 600\n')], { wallMs: 30_000 })
    expect(d.outcome.status).toBe('failed')
    expect(await new Promise((r) => (c.exitCode !== null || c.signalCode !== null ? r(true) : c.once('exit', () => r(true))))).toBe(true)
    expect(LIMITS.maxWallMs).toBeGreaterThan(0)
  }, 60_000)

  it('a child that stops answering is ended after a minute of silence', async () => {
    const c = child('setInterval(() => {}, 1000000)')
    const d = await drive(c, rec, [Buffer.from('frames 600\n')], { wallMs: 120_000 })
    expect(d.outcome).toEqual({ status: 'failed', reason: 'core-error' })
    await new Promise<void>((r) => (c.exitCode !== null || c.signalCode !== null ? r() : c.once('exit', () => r())))
    expect(c.exitCode !== null || c.signalCode !== null).toBe(true)
  }, 150_000)
})
