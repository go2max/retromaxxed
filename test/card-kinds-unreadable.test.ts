import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = vi.hoisted(() => ({ dir: '' }))
vi.mock('electron', () => ({ app: { getPath: () => home.dir } }))

import { saveCorrection } from '../src/main/card-kinds'

const FP = 'abcdef012345'

describe('card kind choices that cannot be read', () => {
  beforeEach(async () => {
    home.dir = await mkdtemp(join(tmpdir(), 'card-kinds-'))
  })
  afterEach(async () => {
    await rm(home.dir, { recursive: true, force: true })
  })

  it('a file that cannot be read is never written over', async () => {
    // A folder where the file should be: reading it fails with an error that is not "no file".
    const file = join(home.dir, 'card-kinds.json')
    await mkdir(file)
    await expect(saveCorrection(FP, 'games-only')).rejects.toThrow(/couldn't be read/)
    expect(await readdir(home.dir)).toEqual(['card-kinds.json'])
    expect(await readdir(file)).toEqual([])
  })
})
