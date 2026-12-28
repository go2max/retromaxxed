// Writes the draft release notes for one tag.
// Usage: node scripts/release-notes.mjs --tag v1.2.3 --out notes.md
// Reads git history only. Never publishes anything and never talks to GitHub.
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { buildNotes, parseLog } from './release-notes-lib.mjs'

const args = process.argv.slice(2)
const opt = (name, fallback = '') => {
  const i = args.indexOf(name)
  return i === -1 ? fallback : args[i + 1] || ''
}

const tag = opt('--tag', process.env.GITHUB_REF_NAME || 'HEAD')
const out = opt('--out', '')
const repo = process.env.GITHUB_REPOSITORY || 'go2max/rk3326-studio'
const repoUrl = `https://github.com/${repo}`

if (!/^[A-Za-z0-9._/-]{1,100}$/.test(tag) || tag.startsWith('-')) {
  console.error(`Refusing odd tag name: ${JSON.stringify(tag)}`)
  process.exit(2)
}

const git = (gitArgs, stdio = 'pipe') =>
  execFileSync('git', gitArgs, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', stdio] })

// The previous tag is the closest one before this tag. With none, every commit counts.
let previous = ''
try {
  previous = git(['describe', '--tags', '--abbrev=0', `${tag}^`], 'ignore').trim()
} catch {
  previous = ''
}

const range = previous ? `${previous}..${tag}` : tag
const log = git(['log', '--no-color', '--name-only', '--format=%x1e%H%x1f%P%x1f%s%x1f%b%x1d', range])
const commits = parseLog(log)
const compareUrl = previous ? `${repoUrl}/compare/${previous}...${tag}` : ''
const notes = buildNotes({ tag, commits, repoUrl, compareUrl })

if (out) writeFileSync(out, notes, 'utf8')
else process.stdout.write(notes)
console.error(`Read ${commits.length} commits from ${range}.`)
