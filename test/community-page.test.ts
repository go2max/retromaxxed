import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { communityPageShown } from '../src/core/community-tools'
import { buildSite, communityShown, helpMarkdown } from '../scripts/build-guide.mjs'

// No entry, no page. One entry, the page is there. Nothing here touches a real card.
const COMMIT = '0123456789abcdef0123456789abcdef01234567'
const made = {
  id: 'made-up',
  name: 'Made up (test only)',
  what: 'A made-up tool for the page test.',
  author: 'Test',
  licence: 'MIT',
  source: 'https://example.com/made-up',
  version: '1.0.0',
  download: `https://raw.githubusercontent.com/example/made-up/${COMMIT}/made-up.sh`,
  bytes: 3,
  sha256: 'a'.repeat(64),
  systems: ['arkos'],
  files: ['made-up.sh'],
  changes: 'Nothing else.',
  removal: 'Remove it in the tool.',
  checks: [{ by: 'test', when: '2026-12-31', what: 'made up' }],
  realHandheld: 'not-tried'
}

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('the Community tools page is shown only with an entry', () => {
  it('is hidden for an empty list and for a list that fails its check', () => {
    expect(communityPageShown({ format: 1, tools: [] })).toBe(false)
    expect(communityPageShown({ format: 1, tools: [{ ...made, download: 'https://example.com/x.sh' }] })).toBe(false)
    expect(communityPageShown('not a list')).toBe(false)
  })
  it('is shown for one valid entry', () => {
    expect(communityPageShown({ format: 1, tools: [made] })).toBe(true)
  })
  it('the shipped list decides the guide today: empty, so hidden', () => {
    expect(communityShown()).toBe(false)
  })
  it('the guide site has no page, no index line, and no help text while hidden', () => {
    const out = mkdtempSync(join(tmpdir(), 'ct-page-'))
    dirs.push(out)
    buildSite(out, undefined, { showCommunity: false })
    expect(existsSync(join(out, 'community-tools.html'))).toBe(false)
    expect(readFileSync(join(out, 'guide.html'), 'utf8')).not.toContain('community-tools')
    expect(helpMarkdown(undefined, { showCommunity: false })).not.toContain('How do I add a community tool')
  })
  it('the guide site has the page, its index line and its help text when shown', () => {
    const out = mkdtempSync(join(tmpdir(), 'ct-page-'))
    dirs.push(out)
    buildSite(out, undefined, { showCommunity: true })
    expect(existsSync(join(out, 'community-tools.html'))).toBe(true)
    expect(readFileSync(join(out, 'guide.html'), 'utf8')).toContain('href="community-tools.html"')
    expect(helpMarkdown(undefined, { showCommunity: true })).toContain('How do I add a community tool')
  })
})
