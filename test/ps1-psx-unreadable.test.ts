import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { scanPsxFolder } from '../src/core/ps1-cards'

// Test folders are in the system temp folder. Nothing here touches a real card.
let root = ''
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ps1-unreadable-'))
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('psx folder that cannot be read', () => {
  it('a missing psx folder is reported as missing, and is not an error', async () => {
    const scan = await scanPsxFolder(join(root, 'psx'), 'games', [])
    expect(scan.ok).toBe(true)
    expect(scan.notes).toEqual(['There is no psx folder on this card.'])
  })

  it('a psx that is a file is not called "no psx folder": it is refused, so the window can offer Try again', async () => {
    await writeFile(join(root, 'psx'), 'a file where the folder should be\n')
    const scan = await scanPsxFolder(join(root, 'psx'), 'games', [])
    expect(scan.ok).toBe(false)
    expect(scan.refusal).toMatch(/could not be read/)
    expect(scan.notes.join(' ')).not.toMatch(/no psx folder/)
  })

  it('a psx folder that is there and readable still gives its games', async () => {
    await mkdir(join(root, 'psx'))
    const scan = await scanPsxFolder(join(root, 'psx'), 'games', [])
    expect(scan.ok).toBe(true)
  })
})
