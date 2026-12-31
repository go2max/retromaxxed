import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

/* With a library address set, the Settings part shows the switch heading. The address is faked for this file only. */
vi.mock('../src/core/library-address', () => ({ LIBRARY_REPO: 'owner/library' }))

describe('indie games with a library address set', () => {
  it('the Settings part shows the indie tester heading and waits for the saved setting', async () => {
    const { IndieTesterSettings, INDIE_OPEN } = await import('../src/renderer/src/IndieGames')
    expect(INDIE_OPEN).toBe(true)
    const html = renderToStaticMarkup(createElement(IndieTesterSettings))
    expect(html).toContain('Indie tester')
    expect(html).toContain('Reading the setting')
  })
})
