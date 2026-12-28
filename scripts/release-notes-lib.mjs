// Pure helpers for release notes and the pull request title check.
// No packages: Node only. Used by scripts/release-notes.mjs, scripts/check-pr-title.mjs and test/release-notes.test.ts.

export const ALLOWED_TYPES = ['feat', 'fix', 'docs', 'style', 'refactor', 'perf', 'test', 'build', 'ci', 'chore', 'revert']

// Any "word(scope)!: text" line. Used for release notes, where odd messages must still work.
const LOOSE = /^([A-Za-z]+)(?:\(([^()\r\n]{1,40})\))?(!)?:[ \t]+(\S.*)$/

// Pull request titles must use an allowed type.
const STRICT = /^(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(?:\(([a-z0-9][a-z0-9 ._/-]{0,29})\))?(!)?: (\S.{0,99})$/

const CARD_SCOPES = new Set(['card', 'cards', 'flash', 'write', 'writing'])
const DEVICE_SCOPES = new Set(['device', 'devices', 'compat', 'compatibility', 'handheld'])
const CARD_FILE = /^src\/core\/(flash\/|os-image\.ts$)/
const DEVICE_WORD = /\bdevices?\b/i

export function parseSubject(subject) {
  const m = LOOSE.exec(String(subject).trim())
  if (!m) return null
  const pr = /\s\(#(\d+)\)$/.exec(m[4])
  return {
    type: m[1].toLowerCase(),
    scope: (m[2] || '').toLowerCase(),
    breaking: Boolean(m[3]),
    text: pr ? m[4].slice(0, pr.index).trim() : m[4].trim(),
    pr: pr ? pr[1] : null
  }
}

// Returns { ok, message }. Used by the pull request title check.
export function checkTitle(title) {
  const t = String(title ?? '').trim()
  const example = 'Example: "fix(saves): keep the save list after a refresh"'
  if (!STRICT.test(t)) {
    return {
      ok: false,
      message: `The pull request title must look like "type(optional scope): short summary", with type one of ${ALLOWED_TYPES.join(', ')}. ${example}`
    }
  }
  return { ok: true, message: `Title is fine: ${t}` }
}

// Splits `git log --name-only --format=%x1e%H%x1f%P%x1f%s%x1f%b%x1d` output into commits.
export function parseLog(text) {
  const commits = []
  for (const chunk of String(text).split('\x1e')) {
    if (!chunk.trim()) continue
    const cut = chunk.indexOf('\x1d')
    const head = cut === -1 ? chunk : chunk.slice(0, cut)
    const files = cut === -1 ? [] : chunk.slice(cut + 1).split('\n').map((f) => f.trim()).filter(Boolean)
    const [sha, parents = '', subject = '', ...bodyParts] = head.split('\x1f')
    if (!sha) continue
    commits.push({
      sha: sha.trim(),
      parents: parents.trim().split(/\s+/).filter(Boolean),
      subject: subject.trim(),
      body: bodyParts.join('\x1f'),
      files
    })
  }
  return commits
}

// Decides which section one commit belongs to.
export function classify(commit) {
  const parsed = parseSubject(commit.subject)
  const files = commit.files || []
  const cardFiles = files.some((f) => CARD_FILE.test(f))
  if (parsed && (CARD_SCOPES.has(parsed.scope) || cardFiles) && parsed.type !== 'docs' && parsed.type !== 'test') {
    return 'card'
  }
  if (cardFiles && !parsed) return 'card'
  if (parsed && (parsed.breaking || /^BREAKING[ -]CHANGE:/m.test(commit.body || ''))) return 'breaking'
  if (parsed && (parsed.type === 'feat' || parsed.type === 'fix') && (DEVICE_SCOPES.has(parsed.scope) || DEVICE_WORD.test(parsed.text))) {
    return 'device'
  }
  if (parsed && parsed.type === 'feat') return 'features'
  if (parsed && parsed.type === 'fix') return 'fixes'
  return 'other'
}

const SECTIONS = [
  ['card', 'Card writing (check these before you flash)'],
  ['breaking', 'Breaking changes'],
  ['device', 'Device support'],
  ['features', 'Features'],
  ['fixes', 'Fixes'],
  ['other', 'Other changes']
]

function entryFor(commit, repoUrl) {
  const parsed = parseSubject(commit.subject)
  const text = (parsed ? parsed.text : commit.subject).replace(/[<>]/g, (c) => (c === '<' ? '&lt;' : '&gt;')) || '(no message)'
  const prNumber = parsed?.pr || /\s\(#(\d+)\)$/.exec(commit.subject)?.[1]
  const link = prNumber
    ? `[#${prNumber}](${repoUrl}/pull/${prNumber})`
    : `[${commit.sha.slice(0, 7)}](${repoUrl}/commit/${commit.sha})`
  return `- ${text} (${link})`
}

// Builds the markdown for one release. Empty sections are left out.
export function buildNotes({ tag, commits, repoUrl, compareUrl = '' }) {
  const groups = Object.fromEntries(SECTIONS.map(([key]) => [key, []]))
  const counted = commits.filter((c) => c.parents.length < 2) // merge commits add nothing
  for (const c of counted) groups[classify(c)].push(entryFor(c, repoUrl))

  const lines = [`# ${tag}`, '', '<!-- Maintainer: add a short summary and any warnings here, then publish. -->', '']
  let any = false
  for (const [key, heading] of SECTIONS) {
    if (groups[key].length === 0) continue
    any = true
    lines.push(`## ${heading}`, '', ...groups[key], '')
  }
  if (!any) lines.push('No changes since the last version.', '')
  if (compareUrl) lines.push(`Full list of changes: ${compareUrl}`, '')
  return lines.join('\n')
}
