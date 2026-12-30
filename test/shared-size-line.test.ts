import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, makeCard, put, type CardFixture } from './saves-helpers'
import { buildSavesView } from '../src/core/saves-view'
import type { Drive } from '../src/core/types'

/** The Saves tab shows one line when the card has no volume ids: its copies are shared with cards of the same size. */

let fx: CardFixture

beforeEach(async () => {
  fx = await makeCard('Sized card')
  await put(fx.games, 'gba/Zelda.gba', 'rom')
  await put(fx.games, 'gba/Zelda.srm', 'save bytes')
})

afterEach(async () => {
  await cleanup(fx.root)
})

const marked = (base: Drive, volumeId: string): Drive => ({ ...base, partitions: base.partitions.map((p, i) => ({ ...p, volumeId: `${volumeId}-${i}` })) })

describe('the one line about cards of the same size', () => {
  it('is set for a card without volume ids, and not for a card with them', async () => {
    const weak = await buildSavesView(fx.drive, fx.vault)
    expect(weak).toMatchObject({ sharedSize: true })
    const strong = await buildSavesView(marked(fx.drive, 'AAAA-1111'), fx.vault)
    expect(strong).toMatchObject({ sharedSize: false })
  })
})
