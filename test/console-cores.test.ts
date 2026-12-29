import { describe, expect, it } from 'vitest'
import { checkCoreChoice, coresOnCard, readCoreList } from '../src/core/console-cores'
import { checkTestedEntries, testedFor } from '../src/core/console-tested'

const CARD = `<?xml version="1.0"?>
<systemList>
  <system>
    <name>snes</name>
    <path>/roms/snes</path>
    <emulators>
      <emulator name="retroarch">
        <cores>
          <core default="true">snes9x</core>
          <core>snes9x2010</core>
        </cores>
      </emulator>
    </emulators>
  </system>
  <system>
    <name>psx</name>
    <emulators>
      <emulator name="retroarch"><cores><core>pcsx_rearmed</core></cores></emulator>
    </emulators>
  </system>
  <system>
    <name>bad name!</name>
  </system>
</systemList>`

describe('readCoreList', () => {
  it('lists systems, emulators and cores that are on the card', () => {
    const r = readCoreList(CARD)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.systems.map((s) => s.name)).toEqual(['snes', 'psx'])
    expect(coresOnCard(r.systems, 'snes', 'retroarch')).toEqual(['snes9x', 'snes9x2010'])
    expect(r.skipped).toBe(1)
  })

  it('says why when the file is empty, has no list, or is cut off', () => {
    expect(readCoreList('')).toEqual({ ok: false, reason: 'The system list file is empty.' })
    expect(readCoreList('<foo/>')).toEqual({ ok: false, reason: 'The file has no system list.' })
    const cut = CARD.slice(0, CARD.indexOf('</systemList>'))
    expect(readCoreList(cut)).toEqual({ ok: false, reason: 'The system list is cut off or damaged.' })
  })

  it('never turns a damaged file into an empty list', () => {
    const r = readCoreList('<systemList></systemList')
    expect(r.ok).toBe(false)
  })
})

describe('checkCoreChoice', () => {
  const list = readCoreList(CARD)
  if (!list.ok) throw new Error('fixture must read')

  it('accepts a core the card lists', () => {
    expect(checkCoreChoice(list.systems, { system: 'snes', emulator: 'retroarch', core: 'snes9x2010' })).toEqual({ ok: true })
  })

  it('refuses an unknown system, a missing emulator and a missing core, each with a reason', () => {
    const sys = checkCoreChoice(list.systems, { system: 'nes', emulator: 'retroarch', core: 'fceumm' })
    expect(sys.ok).toBe(false)
    const emu = checkCoreChoice(list.systems, { system: 'snes', emulator: 'standalone', core: 'snes9x' })
    expect(emu.ok).toBe(false)
    const core = checkCoreChoice(list.systems, { system: 'snes', emulator: 'retroarch', core: 'mednafen' })
    expect(core).toEqual({ ok: false, reason: 'The core "mednafen" is not on this card for snes.' })
  })
})

describe('tested list', () => {
  it('ships empty, so nothing is shown as tested', () => {
    const shipped = checkTestedEntries({ format: 1, entries: [] })
    expect(shipped).toEqual({ entries: [], leftOut: 0 })
    expect(testedFor('snes', 'retroarch', 'snes9x')).toBeNull()
  })

  it('counts an entry only with system, emulator, core, version and tester', () => {
    const r = checkTestedEntries({
      entries: [
        { system: 'snes', emulator: 'retroarch', core: 'snes9x', version: 'dArkOS 1', tester: 'owner' },
        { system: 'snes', emulator: 'retroarch', core: 'snes9x', version: 'dArkOS 1' },
        { system: 'psx', emulator: 'retroarch', core: 'pcsx_rearmed', version: '', tester: 'owner' },
        'not an object',
      ],
    })
    expect(r.entries).toHaveLength(1)
    expect(r.leftOut).toBe(3)
  })
})
