/*
 * Run by theme-bulk-kill.test.ts in a child process, which is killed at random points. Adds a small theme and undoes
 * it, again and again. Bundled by the test; not a test itself. argv[2] is JSON: { drive }.
 */
import { crc32 } from 'node:zlib'
import { applyThemeFiles, listChanges, undoChange } from '../src/core/changes'
import type { StreamedFile } from '../src/core/changes'
import type { Drive } from '../src/core/types'
import { KILL_THEME_FILES, killThemeBytes } from './theme-bulk-shared'

const config = JSON.parse(process.argv[2] ?? '{}') as { drive: Drive }

function themeFiles(): StreamedFile[] {
  return KILL_THEME_FILES.map((rel) => {
    const data = killThemeBytes(rel)
    return { path: `themes/Kill Theme/${rel}`, bytes: data.length, crc32: crc32(data), open: async () => (async function* () { yield data })() }
  })
}

async function main(): Promise<void> {
  for (;;) {
    await applyThemeFiles(config.drive, themeFiles(), 'Added theme Kill Theme')
    // Undo whatever is there, so the next round starts from the card as it was.
    for (const record of await listChanges(config.drive)) {
      if (record.state !== 'undone') await undoChange(config.drive, record.id)
    }
  }
}

void main()
