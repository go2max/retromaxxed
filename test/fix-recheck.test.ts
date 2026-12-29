import { mkdir } from 'node:fs/promises'
import { afterEach, describe, expect, it } from 'vitest'
import { suggestEmulator, tryEmulator } from '../src/core/fix-card'
import { applyGameFix } from '../src/core/game-fix'
import { cleanup, makeCard, put, type CardFixture } from './saves-helpers'
import { makeDisc } from './ps1-fixtures'
import type { Drive } from '../src/core/types'

// Made-up files on a temp card. Each try is checked again on apply: a made-up or stale choice is refused.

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

describe('a suggestion is checked again when it is applied (#350)', () => {
  it('refuses an emulator the app does not list for this console', async () => {
    fixture = await makeCard('Recheck card')
    await mkdir(`${fixture.games}/gba`, { recursive: true })
    await put(fixture.games, 'gba/Game.gba', Buffer.from('ABCDEFGHIJKLMNOP', 'latin1'))
    const out = await tryEmulator(driveOf(fixture), 'gba/Game.gba', 'Made Up Emulator', null)
    expect(out.status).toBe('changed')
  })

  it('refuses a made-up or stale fix id: nothing the checker did not offer is applied', async () => {
    fixture = await makeCard('Stale card')
    await mkdir(`${fixture.games}/gba`, { recursive: true })
    await put(fixture.games, 'gba/Game.gba', Buffer.from('ABCDEFGHIJKLMNOP', 'latin1'))
    const out = await applyGameFix(driveOf(fixture), 'gba/Game.gba', {
      id: 'made-up-id',
      kind: 'switch-emulator',
      emulator: 'RetroArch',
      core: null,
      label: 'Made up'
    })
    expect(out.status).toBe('changed')
  })

  it('suggests the usual emulator with its reason for a whole game', async () => {
    fixture = await makeCard('Suggest card')
    await mkdir(`${fixture.games}/gba`, { recursive: true })
    await put(fixture.games, 'gba/Game.gba', Buffer.from('ABCDEFGHIJKLMNOP', 'latin1'))
    const s = await suggestEmulator(driveOf(fixture), 'gba/Game.gba')
    expect(s.kind).toBe('filled')
    if (s.kind === 'filled') expect(s.reason).toMatch(/The usual choice for gba/)
  })

  it('says why none is suggested for a cut-off disc', async () => {
    fixture = await makeCard('Cut suggest card')
    await mkdir(`${fixture.games}/psx`, { recursive: true })
    await put(fixture.games, 'psx/Cut.bin', makeDisc({ cut: true }))
    await put(fixture.games, 'psx/Cut.cue', 'FILE "Cut.bin" BINARY\r\n  TRACK 01 MODE2/2352\r\n    INDEX 01 00:00:00\r\n')
    const s = await suggestEmulator(driveOf(fixture), 'psx/Cut.cue')
    expect(s.kind).toBe('problem')
  })
})
