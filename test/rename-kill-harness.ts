/*
 * Run by rename-change.test.ts in a child process, which is killed at random points. Renames a game, its saves,
 * its picture and its gamelist entry, then undoes it, again and again. Bundled by the test; not a test itself.
 * argv[2] is JSON: { drive, games, files } where files are the names to rename (each contains "Game").
 */
import { createHash } from 'node:crypto'
import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { applyRename, undoChange } from '../src/core/changes'
import type { Drive } from '../src/core/types'

const config = JSON.parse(process.argv[2] ?? '{}') as { drive: Drive; games: string; files: string[] }

async function main(): Promise<void> {
  for (let round = 0; ; round++) {
    const moves = []
    for (const f of config.files) {
      const info = await lstat(join(config.games, ...f.split('/')))
      moves.push({ from: f, to: f.replace('Game', 'Game B'), expectSize: info.size, expectMtimeMs: info.mtimeMs })
    }
    const gamelist = await readFile(join(config.games, 'gamelist.xml'), 'utf8')
    const expectSha = createHash('sha256').update(Buffer.from(gamelist, 'utf8')).digest('hex')
    const next = Buffer.from(gamelist.split('Game.sfc').join('Game B.sfc'), 'utf8')
    const outcome = await applyRename(
      config.drive,
      { label: 'EASYROMS', title: `kill round ${round}`, moves, edits: [{ path: 'gamelist.xml', next, expectSha }] },
      () => {}
    )
    if ('changeId' in outcome) await undoChange(config.drive, outcome.changeId)
  }
}

void main()
