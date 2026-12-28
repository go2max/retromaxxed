import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { makeSampleCard } from '../src/core/sample'
import { scanCard } from '../src/core/scan'
import { reportText } from '../src/core/report-text'
import type { CardReport, Drive } from '../src/core/types'

let folder: string
let card: Drive
const info = { appVersion: '1.2.3', computer: 'macOS 15.1 (arm64)' }

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'studio-report-'))
  card = await makeSampleCard(folder)
})
afterEach(() => rm(folder, { recursive: true, force: true }))

/** A report built by hand, for the parts of the text that depend on what was found. */
function handMade(overrides: Partial<CardReport> = {}): CardReport {
  return {
    driveId: 'disk9',
    title: 'Some Name',
    partitions: [{ label: 'BOOT', filesystem: 'FAT32', size: 117_000_000, mountPath: '/Volumes/BOOT' }],
    chip: { chip: 'rk3326', found: null, evidence: [] },
    system: { family: 'arkos-family', evidence: [] },
    cloneHint: null,
    screen: { status: 'unknown', panel: null, models: [], mayBeClone: false, evidence: [] },
    layout: 'system-only',
    dtbs: [],
    otherFiles: [],
    consoles: [],
    notes: [],
    isSample: false,
    ...overrides
  }
}

describe('reportText', () => {
  it('says first that the sample card is the sample', async () => {
    const report = await scanCard(card, true)
    const first = reportText(report, info).split('\n')[0]
    expect(first).toBe('This is the sample card: made-up data for trying the app, not a real card.')
  })

  it('states the version on the first line of a real card', () => {
    expect(reportText(handMade(), info).split('\n')[0]).toBe('RK3326 Studio 1.2.3 card report')
  })

  it('covers the main facts about the sample card', async () => {
    const text = reportText(await scanCard(card, true), info)
    expect(text).toContain('Partitions:')
    expect(text).toContain('  BOOT, FAT32,')
    expect(text).toContain('Chip: RK3326')
    expect(text).toContain('Screen: Sample panel (known)')
    expect(text).toContain('Used by: Sample handheld')
    expect(text).toContain('System: ArkOS family')
    expect(text).toContain('Layout: start-up files and games on this card')
    expect(text).toContain('rk3326-r35s-linux.dtb (in use)')
    expect(text).toMatch(/sha256 [0-9a-f]{16}, screen key [0-9a-f]{16}/)
    expect(text).toContain('Games: ')
  })

  it('contains no paths, game names, bios or backup file names', async () => {
    const text = reportText(await scanCard(card, true), info)
    expect(text).not.toContain(folder)
    expect(text).not.toMatch(/[\\/]/)
    for (const name of ['Starlight Racer', 'Moonlit Garden', 'Glass Orchard', 'Sample game', '.zip', 'sample-bios', 'arkosbackup', 'Some Name']) {
      expect(text).not.toContain(name)
    }
  })

  it('never shows a full hash or the drive id', async () => {
    const text = reportText(await scanCard(card, true), info)
    expect(text).not.toMatch(/[0-9a-f]{40,}/)
    // The drive id is never printed, whatever it is.
    expect(reportText(handMade({ driveId: 'disk9' }), info)).not.toContain('disk9')
  })

  it('keeps the report under about 40 short lines', async () => {
    const report = await scanCard(card, true)
    const lines = reportText(report, info).trimEnd().split('\n')
    expect(lines.length).toBeLessThanOrEqual(40)
    for (const line of lines) expect(line.length).toBeLessThanOrEqual(120)
  })

  it('replaces characters outside the safe set with "?" in labels and file names', () => {
    const text = reportText(
      handMade({
        partitions: [{ label: 'MY/CARD:é', filesystem: 'FAT32', size: 1e9, mountPath: null }],
        dtbs: [
          {
            name: 'rk3326 odd:name.dtb',
            size: 10,
            sha256: 'a'.repeat(64),
            compatible: [],
            model: null,
            screenKey: null,
            active: true,
            readable: true,
            modified: null,
            problem: null
          }
        ]
      }),
      info
    )
    expect(text).toContain('  MY?CARD??, FAT32, 1.0 GB, not readable')
    expect(text).toContain('  rk3326 odd?name.dtb (in use)')
  })

  it('shows the card size rounded, or unknown when it is not known', () => {
    expect(reportText(handMade(), { ...info, cardSize: 63_900_000_000 })).toContain('Card size: about 64 GB')
    expect(reportText(handMade(), { ...info, cardSize: null })).toContain('Card size: unknown')
    // Without a size, the partitions are added up.
    const sized = handMade({ partitions: [{ label: 'A', filesystem: 'FAT32', size: 63_000_000_000, mountPath: null }] })
    expect(reportText(sized, info)).toContain('Card size: about 63 GB')
  })

  it('lists the games per console folder, with no game titles', () => {
    const text = reportText(
      handMade({
        consoles: [
          { folder: 'gba', name: 'Game Boy Advance', games: 42, bytes: 1 },
          { folder: 'nes', name: 'NES', games: 31, bytes: 1 }
        ]
      }),
      info
    )
    expect(text).toContain('Games: 73 in 2 console folders.')
    expect(text).toContain('  gba 42, nes 31')
  })

  it('says none found for a card with no known console folders', () => {
    expect(reportText(handMade(), info)).toContain('Games: none in the known console folders.')
  })

  it('describes a conflict and an unknown screen in plain words', () => {
    expect(reportText(handMade({ screen: { status: 'conflict', panel: null, models: [], mayBeClone: false, evidence: [] } }), info)).toContain(
      'Screen: the hardware files disagree'
    )
    expect(reportText(handMade(), info)).toContain('Screen: unknown')
  })

  it('lists models and the clone hint when they apply', () => {
    const text = reportText(
      handMade({
        screen: {
          status: 'known',
          panel: 'Panel 4',
          models: ['R36S', 'R36H', 'O30S'],
          mayBeClone: true,
          evidence: []
        },
        cloneHint: 'rf3536k4ka.dtb is a file usually seen on "EmuELEC-type" clones. Standard ArkOS images may not start on this handheld.'
      }),
      info
    )
    expect(text).toContain('Screen: Panel 4 (known)')
    expect(text).toContain('Used by: R36S, R36H, O30S')
    expect(text).toContain('Clones among these: yes')
    expect(text).toContain('Clone hint: rf3536k4ka.dtb is a file')
  })

  it('wraps a long list of models over several lines', () => {
    const models = Array.from({ length: 20 }, (_, i) => `Model number ${i}`)
    const text = reportText(
      handMade({ screen: { status: 'known', panel: null, models, mayBeClone: false, evidence: [] } }),
      info
    )
    const used = text.split('\n').filter((l) => l.startsWith('Used by:') || l.startsWith('         '))
    expect(used.length).toBeGreaterThan(1)
    for (const model of models) expect(text).toContain(model)
  })

  it('shows notes, each on its own line', () => {
    const text = reportText(handMade({ notes: ['The games partition couldn\'t be read.'] }), info)
    expect(text).toContain("Note: The games partition couldn't be read.")
  })
})
