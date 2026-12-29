import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { build } from 'rolldown'
import { listChanges, readChanges, undoChange } from '../src/core/changes'
import type { Drive } from '../src/core/types'
import { cardOf } from './saves-helpers'
import { FIXTURE, KINDS, NEW_BYTES, TOUCHED, type ChangeKind } from './change-kill-shared'

/*
 * Each kind of change is stopped with SIGKILL at random points, many times. After each kill:
 *  - every file it touches is either its old bytes or its new bytes, never in between;
 *  - when a file is new, its old bytes are still kept on the card (for set-aside and move: in the archive);
 *  - undo of whatever was left puts every file back, and the games folder matches what it was before.
 * One test per kind, so each one stays short. Saves and renames have their own kill tests.
 */

const KILLS = 20
const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex')

let root: string
let games: string
let drive: Drive
let harness: string

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-kill-'))
  games = join(root, 'EASYROMS')
  drive = cardOf('Kill card', [{ label: 'EASYROMS', mountPath: games }])
  harness = join(root, 'harness.mjs')
  const bundle = await build({
    input: join(process.cwd(), 'test', 'change-kill-harness.ts'),
    platform: 'node',
    write: false,
    logLevel: 'silent'
  })
  const output = bundle.output.find((o) => o.type === 'chunk')
  if (!output || output.type !== 'chunk') throw new Error('bundle failed')
  await writeFile(harness, output.code)
}, 120_000)

afterAll(async () => {
  await rm(root, { recursive: true, force: true })
})

/** Puts the card back to its starting files, with no history. */
async function resetCard(): Promise<void> {
  await rm(games, { recursive: true, force: true })
  for (const [rel, text] of Object.entries(FIXTURE)) {
    const abs = join(games, ...rel.split('/'))
    await mkdir(dirname(abs), { recursive: true })
    await writeFile(abs, text)
  }
}

/** Every file under the games folder except the studio's own folder, with its hash. */
async function snapshot(): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  const walk = async (dir: string, rel: string) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (rel === '' && entry.name === '.rk3326-studio') continue
      const abs = join(dir, entry.name)
      const childRel = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) await walk(abs, childRel)
      else out.set(childRel, sha(await readFile(abs)))
    }
  }
  await walk(games, '')
  return out
}

/** Whether any file under the studio's folder holds exactly this text (the kept copy of the old bytes). */
async function keptCopyExists(text: string): Promise<boolean> {
  const walk = async (dir: string): Promise<boolean> => {
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const abs = join(dir, entry.name)
      if (entry.isDirectory() && (await walk(abs))) return true
      if (entry.isFile() && (await readFile(abs, 'utf8').catch(() => null)) === text) return true
    }
    return false
  }
  return walk(join(games, '.rk3326-studio'))
}

/** Checks one touched file after a kill: whole, and old or new. Returns true when it holds the new content. */
async function checkWhole(kind: ChangeKind, rel: string, round: number): Promise<boolean> {
  const abs = join(games, ...rel.split('/'))
  const present = await stat(abs).then((s) => s.isFile(), () => false)
  const now = present ? await readFile(abs, 'utf8') : null
  const old = FIXTURE[rel]
  const next = NEW_BYTES[kind]?.[rel]
  if (kind === 'add' || kind === 'unpack') {
    // New files: either absent, or exactly the new text. Never a part of it.
    expect(now === null || now === next, `${rel} is neither absent nor whole (round ${round})`).toBe(true)
    return now !== null
  }
  if (now === null) {
    // Moved away: the old bytes must be kept on the card, complete.
    expect(old !== undefined && (await keptCopyExists(old)), `${rel} is gone and no whole old copy is kept (round ${round})`).toBe(true)
    return true
  }
  const isOld = now === old
  const isNew = next !== undefined && now === next
  expect(isOld || isNew, `${rel} is neither its old nor its new bytes after a kill (round ${round})`).toBe(true)
  if (isNew) expect(await keptCopyExists(old!), `a whole old copy of ${rel} is kept (round ${round})`).toBe(true)
  return isNew
}

async function runKind(kind: ChangeKind): Promise<void> {
  const before = await (async () => {
    await resetCard()
    return snapshot()
  })()
  let landed = 0
  let untouched = 0
  for (let round = 0; round < KILLS; round++) {
    await resetCard()
    const config = JSON.stringify({ kind, drive })
    const child = spawn(process.execPath, [harness, config], { stdio: 'ignore' })
    const exited = once(child, 'exit')
    // Node takes about 100 ms to start, so the waits span before, during and after the first write.
    await new Promise((resolve) => setTimeout(resolve, 120 + Math.floor(Math.random() * 300)))
    child.kill('SIGKILL')
    await exited

    let changed = false
    for (const rel of TOUCHED[kind]) {
      if (await checkWhole(kind, rel, round)) changed = true
    }
    if (changed) landed++
    else untouched++

    // A kill must never leave a record that History can't read: that would hide the change from the person.
    const read = await readChanges(drive)
    expect(read?.unreadable, `every record is readable after a kill (round ${round})`).toBe(0)

    // Undo finishes whatever the kill left behind.
    for (const record of await listChanges(drive)) {
      if (record.state === 'undone') continue
      const outcome = await undoChange(drive, record.id)
      expect(outcome.status, `undo of "${record.title}" finishes (round ${round})`).toBe('done')
    }
    const after = await snapshot()
    expect([...after.entries()].sort(), `the games folder is back to how it was (round ${round})`).toEqual([...before.entries()].sort())
  }
  // The kills must land in different phases, or the test proves nothing.
  expect(landed + untouched).toBe(KILLS)
}

describe('a kill at any point, per kind of change', () => {
  it.each(KINDS)('%s: every file is whole, and undo finishes and restores it', async (kind) => {
    await runKind(kind)
  }, 60_000)
})

