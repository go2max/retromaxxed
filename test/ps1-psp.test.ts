import { mkdir, readFile, readdir } from 'node:fs/promises'
import { afterEach, describe, expect, it } from 'vitest'
import { listChanges, undoChange } from '../src/core/changes'
import { readImage, assessImage, type Reader } from '../src/core/ps1-disc'
import { scanPs1 } from '../src/core/ps1-cards'
import { tool } from '../src/main/tools/ps1-cards'
import type { ToolContext } from '../src/core/tool-types'
import { cleanup, makeCard, put, type CardFixture } from './saves-helpers'
import { makeDisc } from './ps1-fixtures'

// A PSP game in the PlayStation folder is found, and moved only when the file is whole. Made-up names.

let f: CardFixture | null = null
afterEach(async () => {
  if (f) await cleanup(f.root)
  f = null
})

const readerOf = (buf: Buffer): Reader => (offset, length) => buf.subarray(offset, offset + length)

describe('PSP game detection', () => {
  it('finds a PSP game by its folder in the disc, and says it belongs in the psp folder', () => {
    const disc = makeDisc({ psp: true })
    const finding = assessImage(readImage(readerOf(disc), disc.length))
    expect(finding.psp).toBe(true)
    expect(finding.verdict).toBe('wont-start')
    expect(finding.reasons.join(' ')).toMatch(/belongs in the psp folder/)
  })

  it('does not call an ordinary disc a PSP game', () => {
    const disc = makeDisc()
    expect(assessImage(readImage(readerOf(disc), disc.length)).psp).toBeFalsy()
  })

  it('a cut-off PSP file is still a PSP game, and is flagged cut off', () => {
    const disc = makeDisc({ psp: true, cut: true })
    const finding = assessImage(readImage(readerOf(disc), disc.length))
    expect(finding.psp).toBe(true)
    expect(finding.cutOff).toBe(true)
  })
})

describe('moving a PSP game', () => {
  it('offers the move only for a whole file, and the move keeps the bytes and can be undone', async () => {
    f = await makeCard('psp card')
    await mkdir(`${f.games}/psx`, { recursive: true })
    const whole = makeDisc({ psp: true })
    await put(f.games, 'psx/Pocket Racer.iso', whole)
    await put(f.games, 'psx/Pocket Torn.iso', makeDisc({ psp: true, cut: true }))
    const scan = await scanPs1(f.drive)
    const moves = scan.fixes.filter((x) => x.kind === 'move-psp').map((x) => (x.kind === 'move-psp' ? x.file : ''))
    expect(moves).toEqual(['Pocket Racer.iso'])

    const context: ToolContext = {
      drive: f.drive,
      vault: f.vault,
      signal: new AbortController().signal,
      progress: () => {},
      change: async (task) => task(),
      record: async () => {},
      askSave: async () => null,
      askOpen: async () => []
    }
    const applied = (await tool.actions.apply!(context, { key: 'move-psp:Pocket Racer.iso' })) as { status: string }
    expect(applied.status).toBe('done')
    expect((await readdir(`${f.games}/psx`)).sort()).toEqual(['Pocket Torn.iso'])
    expect((await readFile(`${f.games}/psp/Pocket Racer.iso`)).equals(whole)).toBe(true)
    const change = (await listChanges(f.drive)).find((c) => c.state === 'done')!
    expect((await undoChange(f.drive, change.id)).status).toBe('done')
    expect((await readFile(`${f.games}/psx/Pocket Racer.iso`)).equals(whole)).toBe(true)
  })
})
