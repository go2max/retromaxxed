import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { cardItems, cardName } from '../src/main/card-name'
import { addToLedger, readLedger } from '../src/core/ledger'
import { makeSampleCard } from '../src/core/sample'
import type { Drive } from '../src/core/types'

let root = ''
let drive: Drive
let vault = ''

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'card-names-'))
  vault = join(root, 'vault')
  await mkdir(vault)
  drive = await makeSampleCard(join(root, 'card'))
})

afterAll(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('card paths in the repair ledger', () => {
  it('spaces the slashes so a card path is not hidden', () => {
    expect(cardName('snes/images/x.png')).toBe('snes / images / x.png')
    expect(cardName('gba/Game.zip')).toBe('gba / Game.zip')
    expect(cardName('plain')).toBe('plain')
  })

  it('passes name, from and to through, and leaves other fields alone', () => {
    const items = cardItems([{ name: 'snes/a/b.png', from: 'snes/a/b.png', to: '.rk3326-studio/archive/x.png', console: 'Super Nintendo' }])
    expect(items).toEqual([{ name: 'snes / a / b.png', from: 'snes / a / b.png', to: '.rk3326-studio / archive / x.png', console: 'Super Nintendo' }])
  })

  it('keeps tool entries with card paths in the ledger text, and hides the raw form', async () => {
    const base = { action: 'repair' as const, title: 'Tool change', result: 'done' as const, appVersion: '0.1.0', when: new Date('2026-01-02T03:04:00Z') }
    await addToLedger(drive, vault, { ...base, items: cardItems([{ name: 'snes/images/x.png' }]) })
    await addToLedger(drive, vault, { ...base, title: 'Raw form', items: [{ name: 'snes/images/raw.png' }] })
    const read = await readLedger(drive, vault)
    expect(read).not.toBeNull()
    expect(read!.text).toContain('snes / images / x.png')
    expect(read!.text).toContain('[path removed]')
    expect(read!.text).not.toContain('snes/images/x.png')
  })
})
