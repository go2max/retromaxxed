import { existsSync } from 'node:fs'
import type { Drive } from '../core/types'

/**
 * Test-only: when RK3326_STUDIO_TEST_CARD names a folder that holds a made test card (see scripts/make-test-card.mjs),
 * that folder is listed as one extra card, so the real app can be timed on it. Never used in a packaged app.
 * The folder must hold BOOT/ and EASYROMS/ in its top level. Paths are joined with "/", as for every card path.
 */
export function testCardDrives(isPackaged: boolean, folder: string | undefined): Drive[] {
  if (isPackaged || !folder) return []
  const root = folder.replace(/[\\/]+$/, '')
  // Taking the folder away (renaming it) makes the made-up card disappear from the list, as a pulled card does.
  if (!existsSync(root)) return []
  const size = 512_000_000_000
  return [
    {
      id: '/test/full-card',
      name: 'Full test card',
      size,
      bus: 'usb',
      removable: true,
      system: false,
      partitions: [
        { label: 'BOOT', filesystem: 'vfat', size: 64_000_000, mountPath: `${root}/BOOT`, device: '/test/full-card1' },
        { label: 'EASYROMS', filesystem: 'exFAT', size: size - 64_000_000, mountPath: `${root}/EASYROMS`, device: '/test/full-card2' }
      ]
    }
  ]
}
