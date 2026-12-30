/**
 * Reads the facts file the handheld app wrote for the project (rk3326-studio/facts-for-project.txt on the games card).
 * Only reads. Nothing here sends anything. The checks of the text are in handheld-facts-view.ts.
 */
import { join } from 'node:path'
import { cardFor, FOLDER, readFileSafely } from './handheld'
import { FACTS_FILE, MAX_FACTS_BYTES, factsView, type FactsView } from './handheld-facts-view'
import type { Drive } from './types'

/** Reads the facts file from the handheld's folder on the games card. Only reads; a missing card or file is "not made". */
export async function readFacts(drive: Drive): Promise<FactsView> {
  try {
    const card = await cardFor(drive)
    if (!card.ok) return { kind: 'not-made' }
    const file = await readFileSafely(join(card.root, FOLDER, FACTS_FILE), MAX_FACTS_BYTES)
    if (file.kind === 'missing') return { kind: 'not-made' }
    if (file.kind !== 'file') return { kind: 'unreadable' }
    return factsView(file.text)
  } catch {
    return { kind: 'unreadable' }
  }
}
