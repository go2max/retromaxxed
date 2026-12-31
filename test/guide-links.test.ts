import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  buildSite,
  collectProblems,
  communityShown,
  GUIDE_DIR,
  pageHtml,
  parsePage,
  searchPages
} from '../scripts/build-guide.mjs'

/** Reads the real guide the same way the build does. */
function realPages() {
  return readdirSync(GUIDE_DIR)
    .filter((n) => n.endsWith('.md'))
    .sort()
    .map((name) => ({ name, source: readFileSync(resolve(GUIDE_DIR, name), 'utf8') }))
}

/** A small, sound page with the lines every page needs. Tests change one thing at a time. */
function page(body: string, name = 'sample.md') {
  return {
    name,
    source: [
      '# Sample page',
      '',
      "*Checked against the app's code on 2026-12-28. Not tried on a real handheld yet.*",
      '',
      body
    ].join('\n')
  }
}

const made: string[] = []
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true })
})

describe('the real guide', () => {
  const pages = realPages()

  it('has the pages the brief asks for', () => {
    const names = pages.map((p) => p.name.replace(/\.md$/, ''))
    expect(names).toEqual(
      expect.arrayContaining([
        'index',
        'what-handheld',
        'copy-old-card',
        'never-format',
        'new-system-card',
        'two-cards',
        'bring-over',
        'saves-gone',
        'black-screen',
        'games-menu',
        'mac-files',
        'smoother-games',
        'ask-for-help',
        'set-up-new-cards',
        'kept-backups'
      ])
    )
    // 47 pages: 33 before, adding games by dropping them,, and 11 added for the first version (issue 97): the Wi-Fi saves, deleted files, resting games,
    // zip storage, button layouts and borders, one copy per game, the problem list, the card map, the system download,
    // RetroAchievements and the card-name question. Then the computer's internet over USB (issue 334) and comparing saves (issue 127).
    // 48th: the backups on this computer page. 49th: Community tools (its page is on the site only with a list entry).
    // 50th: Play together (issue 128).
    expect(names).toHaveLength(50)
  })

  it('has no broken links, headings, forbidden links or unsupported Markdown', () => {
    const problems = collectProblems(pages).map((p) => `${p.file}:${p.line}: ${p.message}`)
    expect(problems).toEqual([])
  })

  it('says on every page when it was last checked, and that no handheld has tried it', () => {
    for (const p of pages) {
      const count = p.source.split("Checked against the app's code on ").length - 1
      expect(count, p.name).toBe(1)
      expect(p.source, p.name).toMatch(/Checked against the app's code on \d{4}-\d{2}-\d{2}\. Not tried on a real handheld yet\./)
    }
  })

  it('says that the brand name does not prove the chip, on the handheld page', () => {
    const text = pages.find((p) => p.name === 'what-handheld.md')!.source
    expect(text).toMatch(/name on the box does not prove/i)
    expect(text).toMatch(/not an RK3326 or PX30 handheld/)
  })

  it('links to no game, BIOS or download address', () => {
    for (const p of pages) {
      for (const link of parsePage(p.source).links) {
        // The app's own repository address has "rom" in its name; that is not a game link.
        const outside = link.href.replace(/^https:\/\/github\.com\/go2max\/retromaxxed(?=[/?#]|$)/, '')
        expect(outside, `${p.name}:${link.line}`).not.toMatch(/rom|bios|emu|\.(zip|7z|rar|iso|chd|bin|img)\b/i)
      }
    }
  })

  it('finds the black screen page from the words "black screen"', () => {
    const dir = mkdtempSync(resolve(tmpdir(), 'guide-test-'))
    made.push(dir)
    buildSite(dir)
    const index = JSON.parse(readFileSync(resolve(dir, 'search-index.json'), 'utf8'))
    const hits = searchPages(index, 'black screen')
    expect(hits[0]?.slug).toBe('black-screen')
  })

  it('builds a site with a menu, the search script, and light and dark colours', () => {
    const dir = mkdtempSync(resolve(tmpdir(), 'guide-test-'))
    made.push(dir)
    const count = buildSite(dir)
    // Every guide page, plus the Help page built from data/help/ (issue #361).
    // The Community tools page is left out while its list has no entry.
    expect(count).toBe(readdirSync(GUIDE_DIR).filter((n) => n.endsWith('.md')).length + 1 - (communityShown() ? 0 : 1))
    for (const name of ['index.html', 'black-screen.html', 'style.css', 'search.js', 'search-index.json']) {
      expect(existsSync(resolve(dir, name)), name).toBe(true)
    }
    const html = readFileSync(resolve(dir, 'black-screen.html'), 'utf8')
    expect(html).toContain('<nav class="menu"')
    expect(html).toContain('href="two-cards.html"')
    expect(html).toContain('<form class="search" role="search" hidden>')
    expect(readFileSync(resolve(dir, 'style.css'), 'utf8')).toContain('prefers-color-scheme: dark')
  })
})

describe('the checker catches damaged pages', () => {
  it('reports a broken internal link with its file and line', () => {
    const bad = page('Read [the next page](missing.md) now.')
    const found = collectProblems([bad])
    expect(found).toEqual([expect.objectContaining({ file: 'sample.md', line: 5, message: expect.stringContaining('missing.md') })])
  })

  it('reports a link to a heading that is not on the page', () => {
    const bad = page('See [below](#nowhere).')
    expect(collectProblems([bad])[0]).toMatchObject({ file: 'sample.md', line: 5 })
  })

  it('accepts a link to a heading that is on another page', () => {
    const a = page('Go to [step two](other.md#step-two).', 'sample.md')
    const b = { name: 'other.md', source: page('## Step two\n\nText.').source }
    expect(collectProblems([a, b])).toEqual([])
  })

  it('refuses a link outside the allowed address', () => {
    const bad = page('A [site](https://example.com/thing) here.')
    expect(collectProblems([bad])[0]?.message).toMatch(/not allowed/)
  })

  it('refuses a link whose address names a game or BIOS file', () => {
    const bad = page('Get [the file](https://github.com/go2max/retromaxxed/releases/roms-pack.zip).')
    expect(collectProblems([bad])[0]?.message).toMatch(/game, BIOS or download/)
  })

  it('refuses a sentence that tells someone to turn off a safety check', () => {
    const bad = page('Turn off the safety check and write the card.')
    expect(collectProblems([bad]).map((p) => p.message)).toContain('Never tell anyone to turn off a safety check or warning.')
  })

  it('refuses raw HTML and tables, which the site does not build', () => {
    const bad = page('<div>raw</div>\n\n| a | b |\n|---|---|')
    const lines = collectProblems([bad]).map((p) => p.line)
    expect(lines).toEqual([5, 7, 8])
  })

  it('refuses a page with two top headings or a skipped level', () => {
    const twice = { name: 'two.md', source: '# One\n\n# Two\n\n*Checked against the app\'s code on 2026-12-28. Not tried on a real handheld yet.*' }
    expect(collectProblems([twice]).map((p) => p.message)).toContain('Only one # heading per page.')
    const skip = { name: 'skip.md', source: "# Top\n\n### Deep heading\n\n*Checked against the app's code on 2026-12-28. Not tried on a real handheld yet.*" }
    expect(collectProblems([skip]).map((p) => p.message)).toContain('Heading jumps from 1 to 3.')
  })

  it('refuses a page with no check line, or a check line without a date', () => {
    const none = { name: 'none.md', source: '# Plain\n\nText only.' }
    expect(collectProblems([none]).map((p) => p.message).join(' ')).toMatch(/when the page was checked/)
    const nodate = { name: 'nodate.md', source: "# Plain\n\n*Checked against the app's code on today. Not tried on a real handheld yet.*" }
    expect(collectProblems([nodate]).map((p) => p.message).join(' ')).toMatch(/YYYY-MM-DD/)
  })

  it('refuses a bare web address in running text', () => {
    const bad = page('Visit https://example.com today.')
    expect(collectProblems([bad]).map((p) => p.message)).toContain('Bare web address: wrap it in a link with words.')
  })

  it('refuses a file name that Windows or a site would not take', () => {
    const bad = page('Fine.', 'Bad Name.md')
    expect(collectProblems([bad]).map((p) => p.message)).toContain('File name must use lower-case letters, digits and hyphens only.')
  })

  it('escapes text so a page cannot inject markup', () => {
    const p = page('Plain <script>alert(1)</script> text.')
    expect(collectProblems([p])).toEqual([])
    const html = pageHtml({ name: 'safe.md', slug: 'safe', source: '# Safe\n\n*Checked against the app\'s code on 2026-12-28. Not tried on a real handheld yet.*\n\n- Use `<b>` here.' }, [{ slug: 'safe', title: 'Safe' }])
    expect(html).toContain('<code>&lt;b&gt;</code>')
    expect(html).not.toContain('<b>')
  })
})

describe('search', () => {
  const entries = [
    { slug: 'black-screen', title: 'Black screen', headings: ['Things to try'], text: 'Answer two questions about the picture.' },
    { slug: 'mac-files', title: 'Hidden Mac files', headings: ['Undo'], text: 'Leftovers set aside.' }
  ]

  it('needs every word typed to be found', () => {
    expect(searchPages(entries, 'black mac')).toEqual([])
    expect(searchPages(entries, 'picture questions')[0]?.slug).toBe('black-screen')
  })

  it('ranks a title match above a body match', () => {
    const both = [
      { slug: 'body', title: 'Other', headings: [], text: 'mac' },
      { slug: 'title', title: 'Mac notes', headings: [], text: 'x' }
    ]
    expect(searchPages(both, 'mac')[0]?.slug).toBe('title')
  })

  it('returns nothing for an empty search', () => {
    expect(searchPages(entries, '   ')).toEqual([])
  })
})

describe('the link checker is a test, not a note', () => {
  it('stops the build when a page is damaged', () => {
    const dir = mkdtempSync(resolve(tmpdir(), 'guide-bad-'))
    made.push(dir)
    const guide = mkdtempSync(resolve(tmpdir(), 'guide-src-'))
    made.push(guide)
    writeFileSync(resolve(guide, 'index.md'), '# Start\n\n*Checked against the app\'s code on 2026-12-28. Not tried on a real handheld yet.*\n\n[gone](nope.md)\n')
    expect(() => buildSite(dir, guide)).toThrow(/index\.md:5: Broken internal link: nope\.md does not exist/)
  })
})
