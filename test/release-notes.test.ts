import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildNotes, checkTitle, classify, parseLog, parseSubject } from '../scripts/release-notes-lib.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const cli = join(here, '..', 'scripts', 'release-notes.mjs')
const REPO = 'https://github.com/go2max/rk3326-studio'
// GitHub sets this to the repository the test runs in, whatever its name is now. The test has its own.
process.env.GITHUB_REPOSITORY = REPO.slice('https://github.com/'.length)

function commit(subject: string, files: string[] = [], body = '', parents = ['p1']) {
  return { sha: 'abcdef1234567890abcdef1234567890abcdef12', parents, subject, body, files }
}

describe('parseSubject', () => {
  it('reads type, scope, breaking flag, text and PR number', () => {
    expect(parseSubject('feat(card): add a card check (#123)')).toEqual({
      type: 'feat', scope: 'card', breaking: false, text: 'add a card check', pr: '123'
    })
    expect(parseSubject('fix!: drop old saves')).toMatchObject({ type: 'fix', breaking: true, text: 'drop old saves', pr: null })
  })

  it('returns null for messages that are not Conventional Commits', () => {
    expect(parseSubject('Bring the README up to date')).toBeNull()
    expect(parseSubject('WIP')).toBeNull()
    expect(parseSubject('')).toBeNull()
    expect(parseSubject('Merge branch main')).toBeNull()
  })
})

describe('checkTitle', () => {
  it('accepts titles in the format, with or without scope and PR number', () => {
    expect(checkTitle('fix(saves): keep the save list after a refresh').ok).toBe(true)
    expect(checkTitle('feat: add a wifi check (#214)').ok).toBe(true)
    expect(checkTitle('feat(card)!: new card layout').ok).toBe(true)
  })

  it('rejects wrong titles and gives an example of the right format', () => {
    for (const bad of ['Fix stuff', 'fixes: typo', 'feat:no space', 'feat: ', '', 'FEAT: loud', 'wip: later']) {
      const result = checkTitle(bad)
      expect(result.ok, bad).toBe(false)
      expect(result.message).toContain('Example:')
    }
  })

  it('treats a missing title as a failure, not as fine', () => {
    expect(checkTitle(undefined).ok).toBe(false)
  })
})

describe('classify and grouping', () => {
  it('puts card-writing commits at the top by file path or scope', () => {
    expect(classify(commit('fix: whatever', ['src/core/flash/write.ts']))).toBe('card')
    expect(classify(commit('feat(flash): faster write'))).toBe('card')
    expect(classify(commit('fix: change the os image list', ['src/core/os-image.ts']))).toBe('card')
  })

  it('marks breaking changes from ! or a BREAKING CHANGE line', () => {
    expect(classify(commit('feat!: new save folder'))).toBe('breaking')
    expect(classify(commit('feat: x', [], 'BREAKING CHANGE: saves move'))).toBe('breaking')
  })

  it('groups device support, features, fixes and everything else', () => {
    expect(classify(commit('feat(devices): support the Mini'))).toBe('device')
    expect(classify(commit('fix: works on a new device'))).toBe('device')
    expect(classify(commit('feat: add a tool'))).toBe('features')
    expect(classify(commit('fix: stop a crash'))).toBe('fixes')
    expect(classify(commit('docs: update readme'))).toBe('other')
  })

  it('sends odd or empty messages to Other changes without throwing', () => {
    const notes = buildNotes({
      tag: 'v1.0.0',
      repoUrl: REPO,
      commits: [commit(''), commit('🎮 emoji only'), commit('x'.repeat(400)), commit('<b>tag</b> text')]
    })
    expect(notes).toContain('## Other changes')
    expect(notes).toContain('&lt;b&gt;tag&lt;/b&gt; text')
    expect(notes).toContain('(no message)')
  })

  it('leaves out merge commits', () => {
    const notes = buildNotes({ tag: 'v1', repoUrl: REPO, commits: [commit('Merge branch x', [], '', ['a', 'b'])] })
    expect(notes).toContain('No changes since the last version.')
  })
})

describe('buildNotes', () => {
  it('groups entries under plain headings and links each one', () => {
    const notes = buildNotes({
      tag: 'v2.0.0',
      repoUrl: REPO,
      commits: [
        commit('feat: add a tool (#10)'),
        commit('fix: stop a crash (#11)'),
        commit('fix(flash): safer write', ['src/core/flash/x.ts'])
      ]
    })
    const card = notes.indexOf('## Card writing')
    const features = notes.indexOf('## Features')
    expect(card).toBeGreaterThan(-1)
    expect(card).toBeLessThan(features)
    expect(notes).toContain(`- add a tool ([#10](${REPO}/pull/10))`)
    expect(notes).toContain(`- stop a crash ([#11](${REPO}/pull/11))`)
    expect(notes).toContain('Maintainer: add a short summary')
  })

  it('falls back to a commit link when there is no PR number', () => {
    const notes = buildNotes({ tag: 'v1', repoUrl: REPO, commits: [commit('fix: no pr here')] })
    expect(notes).toContain(`([abcdef1](${REPO}/commit/abcdef1234567890abcdef1234567890abcdef12))`)
  })
})

describe('parseLog', () => {
  it('reads a real-shaped log with file lists and empty bodies', () => {
    const text = '\x1eaaa111\x1fp1\x1ffix: one (#5)\x1f\x1d\nsrc/core/flash/a.ts\nREADME.md\n' +
      '\x1ebbb222\x1fp1 p2\x1fMerge x\x1f\x1d\n'
    const commits = parseLog(text)
    expect(commits.map((c) => c.sha)).toEqual(['aaa111', 'bbb222'])
    expect(commits[0]?.files).toEqual(['src/core/flash/a.ts', 'README.md'])
    expect(commits[1]?.parents).toEqual(['p1', 'p2'])
  })
})

describe('release-notes CLI on a real repository', () => {
  let repo: string
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'tag.gpgsign=false', ...args], {
      cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']
    })

  beforeEach(async () => {
    repo = await mkdtemp(join(tmpdir(), 'studio-notes-'))
    git('init', '-q', '-b', 'main')
    git('commit', '-q', '--allow-empty', '-m', 'chore: start')
    git('tag', 'v1.0.0')
    await mkdir(join(repo, 'src', 'core', 'flash'), { recursive: true })
    await writeFile(join(repo, 'src', 'core', 'flash', 'write.ts'), 'x\n')
    git('add', '-A')
    git('commit', '-q', '-m', 'fix(flash): write more carefully (#30)')
    git('commit', '-q', '--allow-empty', '-m', 'Oddly worded commit with no type')
    git('commit', '-q', '--allow-empty', '-m', 'feat!: remove the old saves folder (#31)')
    git('tag', 'v1.1.0')
  })

  afterEach(() => rm(repo, { recursive: true, force: true }))

  it('writes draft notes for the new tag only, with the compare link', async () => {
    const out = join(repo, 'notes.md')
    execFileSync(process.execPath, [cli, '--tag', 'v1.1.0', '--out', out], { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'] })
    const notes = await readFile(out, 'utf8')
    expect(notes).toContain('# v1.1.0')
    expect(notes).toContain('## Card writing')
    expect(notes).toContain('## Breaking changes')
    expect(notes).toContain(`(${REPO}/pull/30)`)
    expect(notes).toContain('Oddly worded commit with no type')
    expect(notes).toContain(`${REPO}/compare/v1.0.0...v1.1.0`)
    expect(notes).not.toContain('chore: start')
  })

  it('still works for the first tag, with every commit in the notes', () => {
    const notes = execFileSync(process.execPath, [cli, '--tag', 'v1.0.0'], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    expect(notes).toContain('- start (')
  })

  it('puts a text written by hand first, and lets it stand alone for the first version', async () => {
    await mkdir(join(repo, 'docs', 'releases'), { recursive: true })
    await writeFile(join(repo, 'docs', 'releases', 'v1.0.0.md'), 'Hello, first version.\n')
    await writeFile(join(repo, 'docs', 'releases', 'v1.1.0.md'), 'Hello, second version.\n')
    const run = (tag: string) => execFileSync(process.execPath, [cli, '--tag', tag], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    expect(run('v1.0.0')).toBe('Hello, first version.\n')
    const second = run('v1.1.0')
    expect(second.startsWith('Hello, second version.\n')).toBe(true)
    expect(second).toContain('## Card writing')
  })

  it('refuses a tag name that could be read as an option', () => {
    expect(() => execFileSync(process.execPath, [cli, '--tag', '--evil'], { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'] })).toThrow()
  })
})
