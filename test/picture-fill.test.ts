import { describe, expect, it } from 'vitest'
import { keepFill, screenSizeFromSummary, shouldFillCrop, suggestCrop, suggestPictureGame, suggestPictureSide, USUAL_PICTURE_SIDE } from '../src/core/picture-fill'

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

describe("the screen's own size from the card's DTB", () => {
  it('reads Picture size lines from the hardware summary', () => {
    expect(screenSizeFromSummary(['Panel start-up data: 12 bytes', 'Picture size: 640 × 480 pixels'])).toEqual({ width: 640, height: 480 })
  })

  it("can't tell: no line, or a damaged one", () => {
    expect(screenSizeFromSummary(['Panel start-up data: 12 bytes'])).toBeNull()
    expect(screenSizeFromSummary(['Picture size: 0 × 480 pixels'])).toBeNull()
    expect(screenSizeFromSummary(['Picture size: 640 × x pixels'])).toBeNull()
  })

  it('uses the card size in the size suggestion', () => {
    expect(suggestPictureSide(screenSizeFromSummary(['Picture size: 720 × 720 pixels'])?.width ?? null)).toMatchObject({ side: 720, known: true })
  })
})

describe('the crop fill waits for the person', () => {
  const base = { level: 'auto' as const, sizeKnown: true, personChose: false, alreadyFilled: false }

  it('fills in for Do it for me once the size is known', () => {
    expect(shouldFillCrop(base)).toBe(true)
  })

  it("keeps the person's choice: never fills after they picked a part", () => {
    expect(shouldFillCrop({ ...base, personChose: true })).toBe(false)
  })

  it('fills in the same part in Let me decide, and nothing before the answer', () => {
    expect(shouldFillCrop({ ...base, level: 'technical' })).toBe(true)
    expect(shouldFillCrop({ ...base, level: null })).toBe(false)
    expect(shouldFillCrop({ ...base, level: null })).toBe(false)
  })

  it("does nothing while the size is not known", () => {
    expect(shouldFillCrop({ ...base, sizeKnown: false })).toBe(false)
  })

  it('fills only once', () => {
    expect(shouldFillCrop({ ...base, alreadyFilled: true })).toBe(false)
  })
})

describe("the card's screen with the crop and the size", () => {
  it('uses a 4:3 card screen for the middle-part suggestion', () => {
    expect(suggestCrop(300, 300, { width: 640, height: 480 })).toMatchObject({ preset: 'screen' })
  })

  it("asks when the card's screen is not 4:3, instead of cutting the wrong shape", () => {
    const fill = suggestCrop(300, 300, { width: 800, height: 480 })
    expect(fill.preset).toBeNull()
    expect(fill.reason).toMatch(/read from this card/)
  })

  it("says the card's screen is read from this card when it sets the size", () => {
    expect(suggestPictureSide(480).reason).toMatch(/^Your handheld's screen, read from this card/)
  })
})
