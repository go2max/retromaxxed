/*
 * A crashing or hanging emulator can't stop the app or change the card. The game's folder is listed and hashed
 * before and after each run, and must be the same. With the real harness (RK_TEST_RUN_HARNESS, see
 * tools/test-run-harness/README.md) the real crash and hang games are used. Without it, a stand-in program that
 * crashes or hangs is used. The stand-in needs a shell, so it runs on Linux and macOS only; on Windows it runs only
 * with the real harness, and the block says so in its name.
 */
import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import { chmod, copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { testCardGame } from '../src/core/test-run/card-test'
import type { HarnessLookup } from '../src/core/test-run/locate'
import type { Drive } from '../src/core/types'

const HARNESS = process.env.RK_TEST_RUN_HARNESS ?? ''
const FIXTURES = new URL('./fixtures/test-run/gb/', import.meta.url)
const CAN_STAND_IN = process.platform !== 'win32'

/** Every file and folder under `root`, with its size and SHA-256. Sorted, so two listings compare with ===. */
async function treeOf(root: string): Promise<string> {
  const lines: string[] = []
  const walk = async (dir: string, rel: string) => {
    const entries = (await readdir(dir, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : 1))
    for (const entry of entries) {
      const path = join(dir, entry.name)
      const name = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        lines.push(`dir ${name}`)
        await walk(path, name)
      } else {
        const data = await readFile(path)
        lines.push(`file ${name} ${data.byteLength} ${createHash('sha256').update(data).digest('hex')}`)
      }
    }
  }
  await walk(root, '')
  return lines.join('\n')
}

/** A stand-in emulator: a shell script that runs a node program which crashes or hangs at once. */
async function standIn(dir: string, mode: 'crash' | 'hang'): Promise<HarnessLookup> {
  const impl = join(dir, `${mode}.mjs`)
  await writeFile(impl, mode === 'crash' ? 'process.exit(139)\n' : 'setInterval(() => {}, 1000000)\n')
  const script = join(dir, `stand-in-${mode}`)
  await writeFile(script, `#!/bin/sh\nexec "${process.execPath}" "${impl}" "$@"\n`)
  await chmod(script, 0o755)
  return { ok: true, path: script } as HarnessLookup
}

describe('a crashing or hanging emulator leaves the card and the app alone', () => {
  let root: string
  let games: string
  let drive: Drive
  let before: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'rk-safety-test-'))
    games = join(root, 'games')
    await mkdir(join(games, 'gb'), { recursive: true })
    await copyFile(new URL('crash.gb', FIXTURES), join(games, 'gb', 'Crash.gb'))
    await copyFile(new URL('hang.gb', FIXTURES), join(games, 'gb', 'Hang.gb'))
    await writeFile(join(games, 'gb', 'Notes.txt'), 'keep me')
    drive = {
      id: 'safety-card',
      name: 'Safety card',
      size: 1,
      bus: 'usb',
      removable: true,
      system: false,
      partitions: [{ label: 'EASYROMS', filesystem: 'exFAT', size: 1, mountPath: games }]
    }
    before = await treeOf(games)
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it.skipIf(!HARNESS)('the real harness: a crash game and a hang game leave the folder as it was', { timeout: 240_000 }, async () => {
    const harness: HarnessLookup = { ok: true, path: HARNESS } as HarnessLookup
    const crash = await testCardGame({ drive, gameId: 'gb/Crash.gb', harness })
    expect(await treeOf(games)).toBe(before)
    const hang = await testCardGame({ drive, gameId: 'gb/Hang.gb', harness })
    expect(await treeOf(games)).toBe(before)
    // Each run gave the app a plain answer, not an error: a freeze or a crash is a result.
    expect(crash.ok).toBe(true)
    expect(hang.ok).toBe(true)
    expect(hang).toMatchObject({ headline: expect.stringMatching(/^It stopped after \d+ seconds$/) })
  })

  it.skipIf(!CAN_STAND_IN || !!HARNESS)(
    'stand-in on Linux and macOS: a program that crashes at once, then one that hangs, leave the folder as it was',
    { timeout: 240_000 },
    async () => {
      const dir = await mkdtemp(join(tmpdir(), 'rk-standin-'))
      try {
        const crash = await testCardGame({ drive, gameId: 'gb/Crash.gb', harness: await standIn(dir, 'crash') })
        expect(crash).toMatchObject({ ok: true, headline: "Can't tell" })
        expect(await treeOf(games)).toBe(before)

        // A hang is ended after a minute of silence, so this run takes about a minute.
        const hang = await testCardGame({ drive, gameId: 'gb/Hang.gb', harness: await standIn(dir, 'hang') })
        expect(hang).toMatchObject({ ok: true, headline: "Can't tell" })
        expect(await treeOf(games)).toBe(before)
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    }
  )
})
