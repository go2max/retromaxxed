import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { checkComplete } from '../src/core/game-complete'

// Real files written by chdman (MAME's official tool) from 40 sectors of made-up bytes. The whole one is the
// file as chdman wrote it; the other is the same file with its last 200 bytes removed.
// Its index table would end past the end of the file, so it must not be called complete.

const dir = join(__dirname, 'fixtures', 'game-complete')

async function run(name: string) {
  const bytes = await readFile(join(dir, name))
  return checkComplete(name, bytes.length, async (offset, length) => bytes.subarray(offset, offset + length))
}

describe('CHD written by chdman', () => {
  it('the whole file: its header and index table are in the file, so it is complete as far as the check reads', async () => {
    expect((await run('made-by-chdman.chd')).verdict).toBe('complete')
  })
  it('the cut file: its index table is past the end, so it is incomplete', async () => {
    const f = await run('made-by-chdman-cut.chd')
    expect(f.verdict).toBe('incomplete')
    expect(f.share).toBeNull()
  })
})
