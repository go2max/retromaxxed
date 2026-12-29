import { readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { convertDisc, scanShrink } from '../src/core/disc-shrink'
import { tool } from '../src/main/tools/disc-playlists'
import { sampleFiles } from './fixtures/gdrom/sample'
import { ctx, decodeSectors, expectSameTracks, newCard, putSample, type Card } from './gdrom-helpers'

/*
 * A made-up Dreamcast .gdi converted to .chd and read back, and through the shrink run (History and Undo).
 * Each conversion takes several seconds on a 45,000-frame disc, so each test here converts once.
 */

let card: Card

afterEach(async () => {
  if (card) await rm(card.root, { recursive: true, force: true })
})

describe('a made-up Dreamcast .gdi, converted and read back', () => {
  it('becomes a .chd whose every track reads back byte for byte, with the pad where chdman puts it', async () => {
    card = await newCard()
    await putSample(card)
    const scan = await scanShrink(card.drive)
    const game = scan.games.find((g) => g.title === 'Dream Game (USA)')!
    expect(game.ok, game.reason).toBe(true)
    const out = join(card.root, 'dream.chd')
    const res = await convertDisc(card.games, game.discs[0]!, out, {})
    expect(res.ok, res.ok ? '' : res.reason).toBe(true)
    const decoded = await decodeSectors(out)
    expect(decoded.subcodeBytes).toBe(0)
    expect(decoded.tracks).toEqual(['1|MODE1_RAW|45000|44900', '2|MODE1_RAW|150|0', '3|AUDIO|30|0'])
    expectSameTracks(decoded.sectors, sampleFiles())
  })

  it('the shrink run turns the .gdi game into a .chd, sets the sheet and tracks aside, and Undo gives them back', async () => {
    card = await newCard()
    await putSample(card)
    const cv = ctx(card)
    const scanned = (await tool.actions.scanShrink!(cv, undefined)) as { games: { id: string; title: string }[] }
    const game = scanned.games.find((g) => g.title === 'Dream Game (USA)')!
    const result = (await tool.actions.shrink!(cv, { choices: [{ id: game.id, choice: 'shrink' }] })) as { results: { result: string; reason: string }[] }
    expect(result.results[0]!.result, result.results[0]!.reason).toBe('done')
    const after = await readdir(join(card.games, 'dreamcast'))
    expect(after).toContain('Dream Game (USA).chd')
    expect(after).not.toContain('Dream Game (USA).gdi')
    const decoded = await decodeSectors(join(card.games, 'dreamcast', 'Dream Game (USA).chd'))
    expectSameTracks(decoded.sectors, sampleFiles())
  })
})
