import { describe, expect, it } from 'vitest'
import { pickModel } from '../src/core/models'
import type { ModelFolder } from '../src/core/move-types'

const folder = (name: string, board: string, sameScreen: boolean): ModelFolder =>
  ({ folder: name, board, group: null, sameScreen }) as unknown as ModelFolder

const folders = [
  folder('dtb/r36s/A', 'R36S-V12 2023-08-18 Panel 4', true),
  folder('dtb/r36s/B', 'R36S-V12 2023-08-18 Panel 0', true),
  folder('dtb/r36s/C', 'R36S-V21 2024-12-18 2550', false)
]

describe('pickModel with the card board', () => {
  it('picks the one folder that matches both the board and the screen', () => {
    expect(pickModel(folders, 'R36S-V12 2023-08-18 Panel 4')).toEqual({ status: 'picked', folder: 'dtb/r36s/A' })
  })

  it('compares boards as text, ignoring case and dashes', () => {
    expect(pickModel(folders, 'r36s v12 2023 08 18 panel 4')).toEqual({ status: 'picked', folder: 'dtb/r36s/A' })
  })

  it('never picks from the screen alone when the board is not known', () => {
    expect(pickModel(folders, null).status).toBe('choose')
    expect(pickModel(folders, '   ').status).toBe('choose')
  })

  it('lists the names when the board and screen fit several folders, or none', () => {
    const same = [folder('x', 'Board A', true), folder('y', 'Board A', true)]
    expect(pickModel(same, 'Board A').status).toBe('choose')
    expect(pickModel(folders, 'Some other board').status).toBe('choose')
  })

  it('keeps the old screen-only answer when no board is passed', () => {
    expect(pickModel([folder('only', 'Any', true), folder('other', 'Any', false)])).toEqual({ status: 'picked', folder: 'only' })
    expect(pickModel(folders).status).toBe('choose')
  })
})
