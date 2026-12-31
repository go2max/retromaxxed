import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { LIBRARY_REPO } from '../src/core/library-address'
import { INDIE_OPEN, IndieTesterSettings } from '../src/renderer/src/IndieGames'
import { LibraryPage } from '../src/renderer/src/LibraryPage'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

/* With the library's address empty (as it is now), nothing of indie games is visible: not on the page, not in Settings. */

const share = { busy: false, setPanel: () => undefined } as unknown as Parameters<typeof LibraryPage>[0]['share']

describe('indie games while the library address is empty', () => {
  it('the address is empty and the indie part is closed', () => {
    expect(LIBRARY_REPO).toBe('')
    expect(INDIE_OPEN).toBe(false)
  })

  it('the Settings part renders nothing', () => {
    expect(renderToStaticMarkup(createElement(IndieTesterSettings))).toBe('')
  })

  it('the library page shows no indie text', () => {
    const html = renderToStaticMarkup(createElement(LibraryPage, { driveId: 'x', share, onClose: () => undefined }))
    expect(html).toContain('Shared saves library')
    expect(html).not.toMatch(/indie/i)
  })

  it('the Settings page gates its indie part on the same switch', () => {
    const source = readFileSync(fileURLToPath(new URL('../src/renderer/src/Settings.tsx', import.meta.url)), 'utf8')
    expect(source).toMatch(/\{INDIE_OPEN && \(\s*<section[^]*?indie-tester/)
  })
})
