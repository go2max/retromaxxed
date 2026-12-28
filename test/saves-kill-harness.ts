/*
 * Run by the kill test in a separate process, which is killed at random points. Puts a set of saves back (applySaves)
 * and undoes each change (undoChange), again and again. Bundled by saves-kill.test.ts; not a test itself.
 * argv[2] is JSON: { drive, files: [{ path, oldText, newText }] }.
 */
import { createHash } from 'node:crypto'
import { applySaves, undoChange } from '../src/core/changes'
import type { Drive } from '../src/core/types'

const config = JSON.parse(process.argv[2] ?? '{}') as {
  drive: Drive
  files: { path: string; newText: string }[]
}

async function main(): Promise<void> {
  for (let round = 0; ; round++) {
    const writes = config.files.map((f) => {
      const data = Buffer.from(f.newText, 'utf8')
      return { label: 'EASYROMS', path: f.path, sha256: createHash('sha256').update(data).digest('hex'), data }
    })
    const outcome = await applySaves(config.drive, writes, `kill round ${round}`, () => {})
    if ('changeId' in outcome) await undoChange(config.drive, outcome.changeId)
  }
}

void main()
