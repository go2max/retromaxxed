import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import shipped from '../data/community-tools.json'
import { checkCommunityList, isPinnedDownload, isSafeToolFileName } from '../src/core/community-tools'

/*
 * The checked tools list (issue #162). Each case is a real-shaped entry with one thing wrong, so a refusal names that
 * thing. The shipped list is read straight from data/ and must pass.
 */

const COMMIT = 'a'.repeat(40)
const HASH = 'b'.repeat(64)

function tool(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'sample-tool',
    name: 'Sample tool',
    what: 'Shows a sample line in the Tools menu.',
    author: 'Example author',
    licence: 'MIT',
    source: 'https://github.com/example-author/sample-tool',
    version: '1.2.3',
    download: `https://raw.githubusercontent.com/example-author/sample-tool/${COMMIT}/sample-tool.sh`,
    bytes: 2048,
    sha256: HASH,
    systems: ['arkos'],
    files: ['Sample tool.sh'],
    changes: 'Adds one line to the Tools menu.',
    removal: 'Remove the file "Sample tool.sh" from the tools folder.',
    checks: [{ by: 'A maintainer', when: '2026-12-30', what: 'Read the whole script.' }],
    realHandheld: 'not-tried',
    ...overrides
  }
}

function list(tools: unknown[] = [tool()]): Record<string, unknown> {
  return { format: 1, tools }
}

describe('the shipped list', () => {
  it('is in the current format and passes the check', () => {
    const result = checkCommunityList(shipped)
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.list.tools).toEqual([])
  })

  it('is the file the app reads, with the same text on disk', () => {
    const onDisk = JSON.parse(readFileSync(join(__dirname, '..', 'data', 'community-tools.json'), 'utf8'))
    expect(onDisk).toEqual(shipped)
  })
})

describe('a well-formed entry', () => {
  it('is accepted', () => {
    const result = checkCommunityList(list())
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.list.tools[0]?.id).toBe('sample-tool')
  })

  it('accepts a second entry with other systems and files', () => {
    const second = tool({ id: 'other-tool', systems: ['arkos', 'darkos'], files: ['Other.sh', 'Other.txt'] })
    expect(checkCommunityList(list([tool(), second])).ok).toBe(true)
  })
})

describe('damaged entries are refused, and each problem is named', () => {
  const cases: [string, Record<string, unknown>, RegExp][] = [
    ['a branch name instead of a commit', { download: 'https://raw.githubusercontent.com/example-author/sample-tool/main/sample-tool.sh' }, /one commit/],
    ['a download on another host', { download: `https://example.com/x/${COMMIT}/sample-tool.sh` }, /one commit/],
    ['plain http', { download: `http://raw.githubusercontent.com/example-author/sample-tool/${COMMIT}/sample-tool.sh` }, /one commit/],
    ['a download with a query string', { download: `https://raw.githubusercontent.com/example-author/sample-tool/${COMMIT}/sample-tool.sh?x=1` }, /one commit/],
    ['a commit id that is too short', { download: 'https://raw.githubusercontent.com/example-author/sample-tool/abc123/sample-tool.sh' }, /one commit/],
    ['a source that is not https', { source: 'http://github.com/example-author/sample-tool' }, /source/],
    ['a version range', { version: '1.x' }, /version/],
    ['a version with words', { version: 'latest' }, /version/],
    ['zero bytes', { bytes: 0 }, /bytes/],
    ['a size that is not a whole number', { bytes: 1.5 }, /bytes/],
    ['a size over the limit', { bytes: 21 * 1024 * 1024 }, /bytes/],
    ['a checksum in capitals', { sha256: 'B'.repeat(64) }, /sha256/],
    ['a checksum that is too short', { sha256: 'b'.repeat(63) }, /sha256/],
    ['an unknown system', { systems: ['ubuntu'] }, /systems/],
    ['no system', { systems: [] }, /systems/],
    ['no licence', { licence: '' }, /licence/],
    ['no author', { author: '   ' }, /author/],
    ['a path inside the file name', { files: ['sub/Sample.sh'] }, /not allowed/],
    ['a backslash in the file name', { files: ['sub\\Sample.sh'] }, /not allowed/],
    ['two dots as a name', { files: ['..'] }, /not allowed/],
    ['a hidden file', { files: ['.hidden.sh'] }, /not allowed/],
    ['a name Windows will not keep (colon)', { files: ['Bad:name.sh'] }, /not allowed/],
    ['a name Windows will not keep (star)', { files: ['Bad*.sh'] }, /not allowed/],
    ['a reserved Windows name', { files: ['CON.sh'] }, /not allowed/],
    ['a name ending in a dot', { files: ['Sample.'] }, /not allowed/],
    ['the same file twice', { files: ['A.sh', 'a.SH'] }, /listed twice/],
    ['no files', { files: [] }, /files/],
    ['too many files', { files: Array.from({ length: 9 }, (_, i) => `F${i}.sh`) }, /files/],
    ['no removal text', { removal: '' }, /removal/],
    ['no checks', { checks: [] }, /checks/],
    ['a check with a date that is not a day', { checks: [{ by: 'A', when: '30/12/2026', what: 'x' }] }, /when/],
    ['a check with an extra field', { checks: [{ by: 'A', when: '2026-12-30', what: 'x', ok: true }] }, /unknown field/],
    ['already tried on a real handheld', { realHandheld: 'tried' }, /realHandheld/],
    ['an unknown field on the entry', { extra: 1 }, /unknown field "extra"/],
    ['a control character in the name', { name: 'Sam\u0007ple' }, /name/],
    ['an id with capitals', { id: 'Sample' }, /id/]
  ]
  for (const [label, change, pattern] of cases) {
    it(`refuses ${label}`, () => {
      const result = checkCommunityList(list([tool(change)]))
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.problems.join('\n')).toMatch(pattern)
    })
  }

  it('refuses a list that is not an object, or whose tools are not a list', () => {
    expect(checkCommunityList(null).ok).toBe(false)
    expect(checkCommunityList([]).ok).toBe(false)
    expect(checkCommunityList({ format: 1, tools: 'none' }).ok).toBe(false)
  })

  it('refuses another format number and unknown top-level fields', () => {
    expect(checkCommunityList({ format: 2, tools: [] }).ok).toBe(false)
    expect(checkCommunityList({ format: 1, tools: [], note: 'x' }).ok).toBe(false)
  })

  it('refuses two entries with the same id', () => {
    const result = checkCommunityList(list([tool(), tool()]))
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.problems.join('\n')).toMatch(/listed twice/)
  })

  it('reads every entry and lists the problems from all of them', () => {
    const result = checkCommunityList(list([tool({ bytes: 0 }), tool({ id: 'two', sha256: 'x' })]))
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.problems.length).toBeGreaterThanOrEqual(2)
  })

  it('refuses an entry that is not an object, without stopping the other entries', () => {
    const result = checkCommunityList(list(['nope', tool({ bytes: 0 })]))
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.problems.length).toBe(2)
  })
})

describe('helpers', () => {
  it('accepts a pinned raw address and nothing else', () => {
    expect(isPinnedDownload(`https://raw.githubusercontent.com/o/r/${COMMIT}/f.sh`)).toBe(true)
    expect(isPinnedDownload(`https://raw.githubusercontent.com/o/r/main/f.sh`)).toBe(false)
    expect(isPinnedDownload(`https://raw.githubusercontent.com/o/${COMMIT}`)).toBe(false)
  })

  it('accepts ordinary names and refuses the ones a card cannot keep', () => {
    expect(isSafeToolFileName('Sample tool (v2).sh')).toBe(true)
    expect(isSafeToolFileName('COM1.sh')).toBe(false)
    expect(isSafeToolFileName('lpt9.txt')).toBe(false)
    expect(isSafeToolFileName('nul')).toBe(false)
    expect(isSafeToolFileName('a?b.sh')).toBe(false)
  })
})
