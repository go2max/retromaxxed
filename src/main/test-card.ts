import { existsSync } from 'node:fs'
import type { Drive } from '../core/types'

/**
 * Test-only: when RK3326_STUDIO_TEST_CARD names a folder that holds a made test card (see scripts/make-test-card.mjs),
 * that folder is listed as one extra card, so the real app can be timed on it. Several made cards: separate the folders
 * with "|" (the first is "Full test card", the next are "Full test card 2", "3", …). Never used in a packaged app.
 * Each folder holds BOOT/ and EASYROMS/ in its top level. Without BOOT/ it is a card with games only. Paths are joined with "/", as for every card path.
 */
export function testCardDrives(isPackaged: boolean, folders: string | undefined): Drive[] {
  if (isPackaged || !folders) return []
  const list: Drive[] = []
  for (const [index, folder] of folders.split('|').entries()) {
    const card = oneTestCard(folder, index)
    if (card) list.push(card)
  }
  return list
}

function oneTestCard(folder: string, index: number): Drive | null {
  const root = folder.replace(/[\\/]+$/, '')
  // Taking the folder away (renaming it) makes the made-up card disappear from the list, as a pulled card does.
  if (root === '' || !existsSync(root)) return null
  const size = 512_000_000_000
  const id = index === 0 ? 'full-card' : `full-card-${index + 1}`
  return {
    id: `/test/${id}`,
    name: index === 0 ? 'Full test card' : `Full test card ${index + 1}`,
    size,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [
      ...(existsSync(`${root}/BOOT`)
        ? [{ label: 'BOOT', filesystem: 'vfat', size: 64_000_000, mountPath: `${root}/BOOT`, device: `/test/${id}1` }]
        : []),
      { label: 'EASYROMS', filesystem: 'exFAT', size: size - 64_000_000, mountPath: `${root}/EASYROMS`, device: `/test/${id}2` }
    ]
  }
}
