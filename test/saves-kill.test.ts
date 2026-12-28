import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { build } from 'rolldown'
import { cleanup, makeCard, type CardFixture } from './saves-helpers'

/*
 * A process that puts saves back and undoes them over and over is killed at random points, at least 100 times.
 * After each kill, every save on the card must be byte for byte its old content or its new content, and when it is
 * the new content, a copy of the old content must be on the card. Nothing may be half written.
 */

const KILLS = 100
const FILES = [
  { path: 'gba/Zelda.srm', oldText: 'OLD zelda save bytes', newText: 'NEW zelda save, a little longer than before' },
  { path: 'gba/Metroid.srm', oldText: 'OLD metroid save', newText: 'NEW metroid save bytes' },
  { path: 'psp/PSP/SAVEDATA/ULUS10160/DATA.BIN', oldText: 'OLD psp data', newText: 'NEW psp data, longer' }
]

let fx: CardFixture
let harness: string

beforeAll(async () => {
  fx = await makeCard('Kill card')
  harness = join(fx.root, 'harness.mjs')
  // Bundle the real write code into one file, so a child process can run it.
  const bundle = await build({
    input: join(process.cwd(), 'test', 'saves-kill-harness.ts'),
    platform: 'node',
    write: false,
    logLevel: 'silent'
  })
  const output = bundle.output.find((o) => o.type === 'chunk')
  if (!output || output.type !== 'chunk') throw new Error('bundle failed')
  await writeFile(harness, output.code)
}, 120_000)

afterAll(async () => {
  await cleanup(fx.root)
})

async function resetCard(): Promise<void> {
  await rm(join(fx.games, '.rk3326-studio'), { recursive: true, force: true })
  for (const file of FILES) {
    const abs = join(fx.games, ...file.path.split('/'))
    await mkdir(join(abs, '..'), { recursive: true })
    await writeFile(abs, file.oldText)
  }
}

async function copiesOf(text: string): Promise<boolean> {
  const root = join(fx.games, '.rk3326-studio', 'saves-before')
  const ids = await readdir(root).catch(() => [] as string[])
  for (const id of ids) {
    const walk = async (dir: string): Promise<boolean> => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const abs = join(dir, entry.name)
        if (entry.isDirectory() && (await walk(abs))) return true
        if (entry.isFile() && (await readFile(abs, 'utf8').catch(() => null)) === text) return true
      }
      return false
    }
    if (await walk(join(root, id))) return true
  }
  return false
}

describe('a kill at any point', () => {
  it(`leaves every save whole, old or new, across ${KILLS} kills`, async () => {
    const config = JSON.stringify({ drive: fx.drive, files: FILES })
    // The kills must land in different phases. If the child never reached the write, every round would read as old.
    let roundsWithNew = 0
    let roundsAllOld = 0
    for (let round = 0; round < KILLS; round++) {
      await resetCard()
      const child = spawn(process.execPath, [harness, config], { stdio: 'ignore' })
      const exited = once(child, 'exit')
      await new Promise((resolve) => setTimeout(resolve, 60 + Math.floor(Math.random() * 360)))
      child.kill('SIGKILL')
      await exited

      let anyNew = false
      for (const file of FILES) {
        const abs = join(fx.games, ...file.path.split('/'))
        const info = await stat(abs).catch(() => null)
        expect(info?.isFile(), `${file.path} is still on the card`).toBe(true)
        const now = await readFile(abs, 'utf8')
        const isOld = now === file.oldText
        const isNew = now === file.newText
        expect(isOld || isNew, `${file.path} is neither its old nor its new bytes after a kill (round ${round})`).toBe(true)
        if (isNew) {
          anyNew = true
          expect(await copiesOf(file.oldText), `a copy of the old ${file.path} exists (round ${round})`).toBe(true)
        }
      }
      if (anyNew) roundsWithNew++
      else roundsAllOld++
    }
    expect(roundsWithNew, 'some kills landed after a put back had written a file').toBeGreaterThan(0)
    expect(roundsAllOld, 'some kills landed before any file was written').toBeGreaterThan(0)
  }, 600_000)
})
