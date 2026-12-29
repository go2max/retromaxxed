import { mkdir, writeFile } from 'node:fs/promises'
import { afterEach, describe, expect, it } from 'vitest'
import { discGate, tryEmulator } from '../src/core/fix-card'
import { cleanup, makeCard, put, type CardFixture } from './saves-helpers'
import { makeDisc } from './ps1-fixtures'
import type { Drive } from '../src/core/types'

// Made-up discs and folders on a temp card. Nothing real is read or written.

let fixture: CardFixture | null = null
afterEach(async () => {
  if (fixture) await cleanup(fixture.root)
  fixture = null
})

function driveOf(f: CardFixture): Drive {
  return {
    id: 'test-card',
    name: 'Test card',
    size: 32_000_000_000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'exFAT', size: 32_000_000_000, mountPath: f.games }]
  }
}

describe('the disc check runs before any emulator is suggested (#350)', () => {
  it('refuses a cut-off disc with a reason, and changes no emulator', async () => {
    fixture = await makeCard('Gate card')
    await mkdir(`${fixture.games}/psx`, { recursive: true })
    const disc = makeDisc({ cut: true })
    await put(fixture.games, 'psx/Cut.bin', disc)
    await put(fixture.games, 'psx/Cut.cue', 'FILE "Cut.bin" BINARY\r\n  TRACK 01 MODE2/2352\r\n    INDEX 01 00:00:00\r\n')
    const gate = await discGate(driveOf(fixture), 'psx/Cut.cue')
    expect(gate.ok).toBe(false)
    if (!gate.ok) {
      expect(gate.reason).toMatch(/cut off/)
      expect(gate.reason).toMatch(/none is suggested/)
    }
    const tried = await tryEmulator(driveOf(fixture), 'psx/Cut.cue', 'RetroArch', null)
    expect(tried.status).toBe('refused')
  })

  it('says a PSP game first, and suggests nothing', async () => {
    fixture = await makeCard('PSP gate card')
    await mkdir(`${fixture.games}/psp`, { recursive: true })
    await writeFile(`${fixture.games}/psp/Game.iso`, Buffer.alloc(16))
    const gate = await discGate(driveOf(fixture), 'psp/Game.iso')
    expect(gate.ok).toBe(false)
    if (!gate.ok) expect(gate.reason).toMatch(/PSP game/)
  })

  it('says a PSP disc kept in the psx folder belongs in the psp folder', async () => {
    fixture = await makeCard('PSP disc in psx')
    await mkdir(`${fixture.games}/psx`, { recursive: true })
    await put(fixture.games, 'psx/Demo.bin', makeDisc({ psp: true }))
    await put(fixture.games, 'psx/Demo.cue', 'FILE "Demo.bin" BINARY\r\n  TRACK 01 MODE2/2352\r\n    INDEX 01 00:00:00\r\n')
    const gate = await discGate(driveOf(fixture), 'psx/Demo.cue')
    expect(gate.ok).toBe(false)
    if (!gate.ok) expect(gate.reason).toBe('This is a PSP game. It belongs in the psp folder. No other emulator is suggested for it here.')
  })

  it('lets a whole disc through', async () => {
    fixture = await makeCard('Whole card')
    await mkdir(`${fixture.games}/psx`, { recursive: true })
    await put(fixture.games, 'psx/Good.bin', makeDisc({ boot: 'SLUS_123.45' }))
    await put(fixture.games, 'psx/Good.cue', 'FILE "Good.bin" BINARY\r\n  TRACK 01 MODE2/2352\r\n    INDEX 01 00:00:00\r\n')
    expect(await discGate(driveOf(fixture), 'psx/Good.cue')).toEqual({ ok: true })
  })
})
