import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { cleanup, makeCard, put, type CardFixture } from './saves-helpers'
import { cardFolderName, keepSaves, VAULT_UNREADABLE_TEXT } from '../src/core/save-vault'

// Injected read failure: while `busy` is set, reading the saves list fails with a locked-file error (not "no file").
const state = vi.hoisted(() => ({ busy: false }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...real,
    readFile: async (path: Parameters<typeof real.readFile>[0], options?: unknown) => {
      if (state.busy && String(path).endsWith('index.json')) {
        throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' })
      }
      return (real.readFile as (...a: unknown[]) => Promise<unknown>)(path, options) as ReturnType<typeof real.readFile>
    }
  }
})

let fx: CardFixture

beforeEach(async () => {
  state.busy = false
  fx = await makeCard('Busy card')
  await put(fx.games, 'gba/Zelda.gba', 'rom')
  await put(fx.games, 'gba/Zelda.srm', 'first save bytes')
})

afterEach(async () => {
  state.busy = false
  await cleanup(fx.root)
})

describe('the saves list that cannot be read right now', () => {
  it('is never moved aside or replaced by a new list', async () => {
    await keepSaves(fx.drive, fx.vault)
    const dir = join(fx.vault, 'saves', cardFolderName(fx.drive))
    const before = await stat(join(dir, 'index.json'))
    const damagedBefore = await readdir(join(dir, 'damaged')).catch(() => [] as string[])

    state.busy = true
    await expect(keepSaves(fx.drive, fx.vault)).rejects.toThrow(VAULT_UNREADABLE_TEXT)
    state.busy = false

    expect((await stat(join(dir, 'index.json'))).size).toBe(before.size)
    expect(await readdir(join(dir, 'damaged')).catch(() => [] as string[])).toEqual(damagedBefore)
    expect(await readdir(dir)).toContain('index.json')
  })
})
