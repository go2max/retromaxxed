import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { build } from 'rolldown'
import { listChanges, undoChange } from '../src/core/changes'
import type { Drive } from '../src/core/types'
import { cardOf } from './saves-helpers'
import { KILL_THEME_FILES, killThemeBytes } from './theme-bulk-shared'

/*
 * A theme is added and undone by a child process, which is killed with SIGKILL at several points: during the add,
 * and during the undo. After each kill:
 *  - every file of the theme is absent or whole, never part of one;
 *  - the card's own files are unchanged;
 *  - recovery (Undo of every change that is not undone, as History and the Overview offer) leaves the card as it was.
 */

const KILLS = 8
let root = ''
let card = ''
let drive: Drive
let harness = ''

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-bulk-kill-'))
  card = join(root, 'EASYROMS')
  drive = cardOf('Bulk kill card', [{ label: 'EASYROMS', mountPath: card }])
  harness = join(root, 'harness.mjs')
  const bundle = await build({ input: join(process.cwd(), 'test', 'theme-bulk-harness.ts'), platform: 'node', write: false, logLevel: 'silent' })
  const output = bundle.output.find((o) => o.type === 'chunk')
  if (!output || output.type !== 'chunk') throw new Error('bundle failed')
  await writeFile(harness, output.code)
  await mkdir(join(card, 'nes'), { recursive: true })
  await writeFile(join(card, 'nes', 'Game.nes'), 'game')
}, 120_000)

afterAll(async () => {
  await rm(root, { recursive: true, force: true })
})

async function snapshot(folder: string, prefix = ''): Promise<string[]> {
  const out: string[] = []
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    if (prefix === '' && entry.name === '.rk3326-studio') continue
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) out.push(`${rel}/`, ...(await snapshot(join(folder, entry.name), rel)))
    else out.push(`${rel}:${(await readFile(join(folder, entry.name))).toString('hex')}`)
  }
  return out.sort()
}

describe('kills during an add and an undo of a theme', () => {
  it('after each SIGKILL every theme file is whole or absent, and recovery leaves the card as it was', async () => {
    const before = await snapshot(card)
    for (let round = 0; round < KILLS; round++) {
      const child = spawn(process.execPath, [harness, JSON.stringify({ drive })], { stdio: 'ignore' })
      // Spread the kills over the add and the undo of a round: a child that is killed early leaves an interrupted add,
      // a later one leaves a finished add that was not undone yet.
      await new Promise((resolve) => setTimeout(resolve, 60 + ((round * 397) % 1500)))
      child.kill('SIGKILL')
      await once(child, 'exit')

      for (const rel of KILL_THEME_FILES) {
        const abs = join(card, 'themes', 'Kill Theme', ...rel.split('/'))
        const present = await stat(abs).then((s) => s.isFile(), () => false)
        if (present) expect((await readFile(abs)).equals(killThemeBytes(rel)), `${rel} is not whole after kill ${round}`).toBe(true)
      }
      expect(await snapshot(card, '').then((all) => all.filter((l) => !l.startsWith('themes/')))).toEqual(before.filter((l) => !l.startsWith('themes/')))

      // Recovery: undo every change that is not undone yet.
      for (const record of await listChanges(drive)) {
        if (record.state === 'undone') continue
        const outcome = await undoChange(drive, record.id)
        expect(outcome, `recovery after kill ${round}`).toEqual({ status: 'done', files: expect.any(Number) })
      }
      const themes = await readdir(join(card, 'themes')).catch(() => [] as string[])
      expect(themes.filter((t) => t === 'Kill Theme')).toEqual([])
      expect(await snapshot(card)).toEqual(before)
    }
  }, 300_000)
})

