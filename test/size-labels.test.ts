import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { formatSize } from '../src/renderer/src/format'

/*
 * One size formatter for the whole app: decimal (1 GB = 1,000,000,000 bytes), labelled kB, MB, GB. That is what macOS and
 * the labels on SD cards show. Counting in 1024s under a GB label made a 1.06 GB copy look like 1.9 GB of room needed.
 */
const root = join(__dirname, '..', 'src', 'renderer', 'src')
const read = (file: string) => readFileSync(join(root, file), 'utf8')

describe('size labels', () => {
  it('the shared formatter counts in 1000s with kB, MB and GB labels', () => {
    expect(formatSize(1_060_000_000)).toBe('1.1 GB')
    expect(formatSize(38_350_000_000)).toBe('38 GB')
    expect(formatSize(9_600_000)).toBe('9.6 MB')
    expect(formatSize(300_000_000)).toBe('300 MB')
    expect(formatSize(12_000)).toBe('12 kB')
  })

  it('the fill page shows sizes with the shared formatter, not its own 1024 counting', () => {
    const fill = read('tools/fill-from-folder/tool.tsx')
    expect(fill).toMatch(/import \{ formatSize \} from '\.\.\/\.\.\/format'/)
    expect(fill).not.toMatch(/1024/)
  })

  it('the other size helpers the app had also use the shared formatter', () => {
    const files = [
      'tools/check-up/CompleteGames.tsx',
      'tools/portmaster-install/tool.tsx',
      'tools/disc-playlists/tool.tsx',
      'tools/ports/tool.tsx',
      'tools/patches/tool.tsx',
      'tools/screenshots/UseAsPicture.tsx',
      'ArtPictureChange.tsx'
    ]
    for (const file of files) {
      const text = read(file)
      expect(text, file).toMatch(/formatSize/)
      expect(text, file).not.toMatch(/1024/)
    }
  })

  it('the game size filter uses the same units as its labels', () => {
    const panel = read('games/FilterPanel.tsx')
    expect(panel).toMatch(/label: '1 GB', bytes: 1000 \*\* 3/)
    expect(panel).not.toMatch(/1024/)
  })
})
