import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  REMAP_BUTTONS,
  checkValues,
  coreOfFolder,
  defaultValues,
  formatLayoutFile,
  isLayoutName,
  layoutFoldersOf,
  layoutGameName,
  layoutProblems,
  parseLayoutFile,
  remapFileText,
  remapName,
  swapButtons
} from '../src/core/button-layouts'

// Pure checks for button layouts (the card's line format and what a layout may do).
describe('button layouts', () => {
  it('swapping two buttons changes those two only, and the same swap twice gives the default back', () => {
    const once = swapButtons(defaultValues(), 'a', 'b')
    expect(REMAP_BUTTONS.map((_, i) => once[i]).filter((v, i) => v !== i)).toHaveLength(2)
    expect(once[REMAP_BUTTONS.indexOf('a')]).toBe(REMAP_BUTTONS.indexOf('b'))
    expect(swapButtons(once, 'a', 'b')).toEqual(defaultValues())
  })

  it('a table with a doubled physical button is refused, so two buttons never share one', () => {
    const doubled = defaultValues()
    doubled[0] = 1
    expect(checkValues(doubled).ok).toBe(false)
    expect(checkValues(defaultValues()).ok).toBe(true)
  })

  it('a button number out of range or a short table is refused', () => {
    expect(checkValues([...defaultValues().slice(0, 15)]).ok).toBe(false)
    const high = defaultValues()
    high[0] = 16
    expect(checkValues(high).ok).toBe(false)
  })

  it('Select and Start must keep a button, and a layout that drops one says which', () => {
    const v = defaultValues()
    expect(layoutProblems(v)).toEqual([])
    v[REMAP_BUTTONS.indexOf('start')] = -1
    expect(layoutProblems(v)).toEqual(['It leaves Start without a button.'])
  })

  it('the file round-trips, and a damaged file gives a reason and no lines', () => {
    const lines = [
      { scope: 'game' as const, core: 'Snes9x', target: 'Chrono Trigger (USA)', values: swapButtons(defaultValues(), 'a', 'b') },
      { scope: 'core' as const, core: 'Genesis Plus GX', target: '-', values: defaultValues() }
    ]
    const text = formatLayoutFile(lines)
    expect(text).not.toBeNull()
    const back = parseLayoutFile(text ?? '')
    expect(back).toEqual({ ok: true, lines })
    expect(parseLayoutFile('game\tSnes9x\tChrono\t1,2\n').ok).toBe(false)
    expect(parseLayoutFile('game\tSnes9x\t../x\t' + defaultValues().join(',') + '\n').ok).toBe(false)
    expect(parseLayoutFile('weird\tSnes9x\t-\t' + defaultValues().join(',') + '\n').ok).toBe(false)
  })

  it('a name with a slash or a dot-dot is refused for folders and games', () => {
    const v = defaultValues()
    expect(formatLayoutFile([{ scope: 'folder', core: 'Snes9x', target: 'a/b', values: v }])).toBeNull()
    expect(formatLayoutFile([{ scope: 'game', core: 'Snes9x', target: '..', values: v }])).toBeNull()
    expect(formatLayoutFile([{ scope: 'core', core: 'Snes9x', target: 'x', values: v }])).toBeNull()
  })

  it('the remap file is named after the core for a console, and after the folder or game otherwise', () => {
    expect(remapName({ scope: 'core', core: 'Snes9x', target: '-' })).toBe('Snes9x')
    expect(remapName({ scope: 'folder', core: 'Snes9x', target: 'snes' })).toBe('snes')
    expect(remapFileText(defaultValues()).split('\n')[0]).toBe('input_player1_btn_b = "0"')
  })

  it('a file over the size limit is refused before it is read', () => {
    expect(parseLayoutFile('x'.repeat(9000)).ok).toBe(false)
  })
})

// The order of the 16 buttons must be the same in three places: RetroArch's libretro.h (RETRO_DEVICE_ID_JOYPAD_*,
// values 0 to 15 in that file, lines 351 to 402 at libretro-common/include/libretro.h on master), the TypeScript list,
// and the names boot.sh writes (REMAP_NAMES). This test reads boot.sh and compares.
describe('button order matches RetroArch', () => {
  const LIBRETRO_JOYPAD = ['B', 'Y', 'SELECT', 'START', 'UP', 'DOWN', 'LEFT', 'RIGHT', 'A', 'X', 'L', 'R', 'L2', 'R2', 'L3', 'R3']

  it('REMAP_BUTTONS follows libretro.h, and boot.sh writes the same names in the same order', () => {
    expect(REMAP_BUTTONS.map((n) => n.toUpperCase())).toEqual(LIBRETRO_JOYPAD)
    const boot = readFileSync(join(process.cwd(), 'handheld/payload/boot.sh'), 'utf8')
    const line = boot.split('\n').find((l) => l.startsWith('REMAP_NAMES=('))
    expect(line).toBeDefined()
    const names = (line ?? '').replace('REMAP_NAMES=(', '').replace(/\)$/, '').split(' ')
    expect(names).toEqual([...REMAP_BUTTONS])
  })
})

describe('button layouts: choosing a game from the card', () => {
  it('a console offers its own games folders, and a folder maps back to its console', () => {
    expect(layoutFoldersOf('Snes9x')).toEqual(['snes', 'sfc'])
    expect(coreOfFolder('gbc')).toBe('Gambatte')
    expect(coreOfFolder('megadrive')).toBe('Genesis Plus GX')
    expect(coreOfFolder('arcade')).toBeNull()
    expect(layoutFoldersOf('Not a core')).toEqual([])
  })

  it('a game is named by its file name without the last extension, so the remap matches RetroArch', () => {
    expect(layoutGameName('Super Mario Bros. (USA).nes')).toBe('Super Mario Bros. (USA)')
    expect(layoutGameName('Tetris.gb')).toBe('Tetris')
    expect(layoutGameName('.hidden')).toBe('.hidden')
    expect(layoutGameName('NoExtension')).toBe('NoExtension')
  })

  it('a game name with a colon is refused by the layout check, so the page does not offer it', () => {
    expect(isLayoutName('Snes9x', layoutGameName('Zelda: A Link.sfc'), 'game')).toBe(false)
    expect(isLayoutName('Snes9x', layoutGameName('Super Metroid (USA).sfc'), 'game')).toBe(true)
  })
})
