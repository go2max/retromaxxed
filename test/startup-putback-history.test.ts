import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = join(__dirname, '..')
const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8')

describe('putting start-up files back, as History and the repair ledger see it', () => {
  it('History reads the card again each time it opens, not only the first time', () => {
    const source = read('src/renderer/src/useChanges.ts')
    const ensure = source.slice(source.indexOf('const ensureHistory = useCallback('), source.indexOf('}, [refreshHistory])'))
    // The once-only guard may set "loading" the first time, but must not stop the re-read.
    expect(ensure).not.toMatch(/if \(historyRequested\.current\) return/)
    expect(ensure).toMatch(/void refreshHistory\(\)/)
  })

  it('a start-up put-back that changed the card is written to the repair ledger', () => {
    const source = read('src/main/saves.ts')
    const handler = source.slice(source.indexOf("'bootrestore:apply'"), source.indexOf("'saves:keep-version'"))
    expect(handler).toMatch(/recordBootRestore\(drive, deps\.vaultFor\(drive\), outcome\)/)
    const record = source.slice(source.indexOf('async function recordBootRestore('))
    expect(record).toMatch(/outcome\.files > 0/)
  })
})
