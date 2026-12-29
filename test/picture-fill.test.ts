import { describe, expect, it } from 'vitest'
import { keepFill, suggestCrop, suggestPictureGame, suggestPictureSide, USUAL_PICTURE_SIDE } from '../src/core/picture-fill'

describe('picture size', () => {
  it('uses the screen size when the card says it', () => {
    expect(suggestPictureSide(640)).toMatchObject({ side: 640, known: true, source: 'card' })
  })

  it("can't tell: suggests the usual size and says it isn't known", () => {
    const fill = suggestPictureSide(null)
    expect(fill).toMatchObject({ side: USUAL_PICTURE_SIDE, known: false, source: 'usual' })
    expect(fill.reason).toMatch(/isn't known/)
  })

  it('does not trust a damaged screen size', () => {
    expect(suggestPictureSide(0).known).toBe(false)
    expect(suggestPictureSide(-4).known).toBe(false)
    expect(suggestPictureSide(12.5).known).toBe(false)
  })
})

describe('crop', () => {
  it('keeps the middle in the screen shape for a picture of another shape', () => {
    expect(suggestCrop(300, 300)).toMatchObject({ preset: 'screen', source: 'picture' })
  })

  it('keeps the whole picture when it already has the screen shape', () => {
    expect(suggestCrop(640, 480)).toMatchObject({ preset: 'whole' })
  })

  it("can't tell from a damaged size: the person chooses", () => {
    expect(suggestCrop(0, 480)).toMatchObject({ preset: null, source: 'none' })
    expect(suggestCrop(Number.NaN, 480).preset).toBeNull()
  })
})

describe('which game a picture belongs to', () => {
  const games = [
    { id: 'gba/Racer (USA).zip', consoleFolder: 'gba', fileName: 'Racer (USA).zip' },
    { id: 'gba/Tetra (USA).zip', consoleFolder: 'gba', fileName: 'Tetra (USA).zip' },
    { id: 'nes/Racer (USA).zip', consoleFolder: 'nes', fileName: 'Racer (USA).zip' }
  ]

  it('fills in the one game with that title in the same console', () => {
    const fill = suggestPictureGame('Racer (Europe).png', 'gba', games)
    expect(fill).toMatchObject({ status: 'one', gameId: 'gba/Racer (USA).zip', source: 'name' })
  })

  it("can't tell when no game has the title", () => {
    expect(suggestPictureGame('Zelda.png', 'gba', games).status).toBe('none')
  })

  it("can't tell when more than one game has the title: the person picks", () => {
    const twice = [...games, { id: 'gba/Racer (Japan).zip', consoleFolder: 'gba', fileName: 'Racer (Japan).zip' }]
    const fill = suggestPictureGame('Racer.png', 'gba', twice)
    expect(fill.status).toBe('many')
  })

  it("can't tell from a name with no title", () => {
    expect(suggestPictureGame('(USA).png', 'gba', games).status).toBe('none')
  })
})

describe('a filled-in value is cleared when the card or game changes', () => {
  it('keeps it for the same card and a game still there', () => {
    expect(keepFill({ cardId: 'a', gameId: 'g1' }, { cardId: 'a', gameIds: new Set(['g1']) })).toBe(true)
  })

  it('drops it when the card changes', () => {
    expect(keepFill({ cardId: 'a', gameId: 'g1' }, { cardId: 'b', gameIds: new Set(['g1']) })).toBe(false)
  })

  it('drops it when the game is gone', () => {
    expect(keepFill({ cardId: 'a', gameId: 'g1' }, { cardId: 'a', gameIds: new Set(['g2']) })).toBe(false)
  })
})
