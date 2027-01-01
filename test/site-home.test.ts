import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildSite } from '../scripts/build-guide.mjs'
import { SEARCH_TITLES, SITE_URL, VISITS_ID } from '../scripts/site-home.mjs'

let dir = ''
let pages: string[] = []
const read = (name: string) => readFileSync(join(dir, name), 'utf8')

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'site-home-'))
  buildSite(dir)
  // 404.html is for addresses that don't exist, so it has no address of its own.
  pages = readdirSync(dir).filter((n) => n.endsWith('.html') && n !== '404.html')
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('the built site', () => {
  it('has no link or picture that leads nowhere, on any page', () => {
    const broken: string[] = []
    for (const page of [...pages, '404.html']) {
      for (const m of read(page).matchAll(/(?:href|src|srcset)="([^"]+)"/g)) {
        const target = m[1] ?? ''
        if (/^https:/.test(target)) continue
        const [file, anchor] = target.split('#')
        const on = file || page
        if (!existsSync(join(dir, on))) broken.push(`${page}: ${target}`)
        else if (anchor && !read(on).includes(`id="${anchor}"`)) broken.push(`${page}: ${target}`)
      }
    }
    expect(broken).toEqual([])
  })

  it('gives every page its own title, description and address', () => {
    const pick = (re: RegExp) => pages.map((p) => re.exec(read(p))?.[1])
    for (const values of [pick(/<title>([^<]+)</), pick(/name="description" content="([^"]+)"/), pick(/rel="canonical" href="([^"]+)"/)]) {
      expect(values).not.toContain(undefined)
      expect(new Set(values).size).toBe(pages.length)
    }
  })

  it('lists every page in the site map, and names the site map in robots.txt', () => {
    const map = read('sitemap.xml')
    for (const page of pages) expect(map).toContain(`<loc>${SITE_URL}${page === 'index.html' ? '' : page}</loc>`)
    expect(read('robots.txt')).toContain(`${SITE_URL}sitemap.xml`)
  })

  it('asks on every guide page what was missing, and names the page', () => {
    for (const page of pages.filter((p) => p !== 'index.html' && p !== 'privacy.html')) expect(read(page)).toContain('template=guide-feedback.yml&amp;page=')
    const form = readFileSync(join(__dirname, '..', '.github', 'ISSUE_TEMPLATE', 'guide-feedback.yml'), 'utf8')
    expect(form).toContain('id: page')
  })

  it('counts visits on every page, never for advertising, and says so on the privacy page', () => {
    expect(VISITS_ID).toMatch(/^G-[A-Z0-9]{8,12}$/)
    for (const page of pages) {
      expect(read(page)).toContain(`gtag/js?id=${VISITS_ID}`)
      if (page !== 'privacy.html') expect(read(page)).toContain('href="privacy.html"')
      expect(read(page)).not.toMatch(/ad_(storage|user_data|personalization):'granted'/)
    }
    expect(read('privacy.html')).toContain('Google Analytics')
  })

  it('keeps the page for a wrong address out of search', () => {
    expect(read('404.html')).toContain('noindex')
    expect(read('sitemap.xml')).not.toContain('404')
  })

  it('has a page for every search title', () => {
    for (const slug of Object.keys(SEARCH_TITLES)) expect(pages).toContain(`${slug}.html`)
  })

  it('finds pages from the search box at the address they are built at', () => {
    for (const entry of JSON.parse(read('search-index.json')) as { slug: string }[]) expect(pages).toContain(`${entry.slug}.html`)
  })
})
