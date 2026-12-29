import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { applyPlan, planArchive, undoChange } from '../src/core/changes'
import { checkCardGames } from '../src/core/game-complete-card'
import { listGamesIn } from '../src/core/listing'
import type { Drive } from '../src/core/types'

// Made-up card: one whole game, one cut game with a save. The cut game is set aside and put back by Undo.
// The save and the whole game must not change at any point.

let root: string
let games: string
let drive: Drive

function whole(): Buffer {
  const b = Buffer.alloc(16 + 16384, 0x5a)
  b.write('NES\x1a', 0, 'latin1')
  b[4] = 1
  b[5] = 0
  b[6] = 0
  b[7] = 0
  return b
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-complete-aside-'))
  games = join(root, 'EASYROMS')
  await mkdir(join(games, 'nes'), { recursive: true })
  await writeFile(join(games, 'nes', 'made-up-whole.nes'), whole())
  await writeFile(join(games, 'nes', 'made-up-cut.nes'), whole().subarray(0, 1000))
  await writeFile(join(games, 'nes', 'made-up-cut.srm'), Buffer.from('made-up save bytes'))
  drive = {
    id: 'test-card',
    name: 'Test card',
    size: 32_000_000_000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'exFAT', size: 32_000_000_000, mountPath: games }]
  }
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

/** Every file inside nes/, with its bytes. Nothing else is looked at. */
async function nesFiles(): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  for (const name of await readdir(join(games, 'nes'))) out.set(name, (await readFile(join(games, 'nes', name))).toString('hex'))
  return out
}

describe('putting incomplete games aside, and undoing it', () => {
  it('moves only the incomplete game, keeps its save and the whole game, and Undo gives identical files', async () => {
    const before = await nesFiles()
    const listing = await listGamesIn(games, { titles: false })
    const check = await checkCardGames(games, listing.games.map((g) => ({ id: g.id, consoleFolder: g.consoleFolder, fileName: g.fileName, bytes: g.bytes })))
    const badIds = check.rows.filter((r) => r.verdict === 'incomplete').map((r) => r.id)
    expect(badIds).toEqual(['nes/made-up-cut.nes'])

    const plan = await planArchive(drive, badIds)
    expect(plan.steps.length).toBeGreaterThan(0)
    const outcome = await applyPlan(drive, plan)
    expect(outcome.status).toBe('done')

    const during = await nesFiles()
    expect(during.has('made-up-cut.nes')).toBe(false)
    expect(during.get('made-up-whole.nes')).toBe(before.get('made-up-whole.nes'))
    // The save is never set aside with its game by the completeness check: it is kept where it is.
    expect(during.get('made-up-cut.srm')).toBe(before.get('made-up-cut.srm'))

    if (outcome.status !== 'done') throw new Error('not done')
    const undone = await undoChange(drive, outcome.changeId)
    expect(undone.status).toBe('done')
    const after = await nesFiles()
    expect([...after.keys()].sort()).toEqual([...before.keys()].sort())
    for (const [name, hex] of before) expect(after.get(name)).toBe(hex)
  })
})
