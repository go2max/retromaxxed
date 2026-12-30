import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..')
const workflows = join(root, '.github', 'workflows')

describe('dependency watch', () => {
  it('pins every outside action to a full commit hash with its version in a comment', () => {
    const bad: string[] = []
    for (const file of readdirSync(workflows).filter((f) => f.endsWith('.yml'))) {
      const lines = readFileSync(join(workflows, file), 'utf8').split(/\r?\n/)
      lines.forEach((line, i) => {
        const m = line.match(/uses:\s*(\S+)/)
        if (!m?.[1] || m[1].startsWith('./')) return
        // Full commit hash, then a comment with the full version (e.g. "# v7.0.1"), so the tag is visible in review.
        const pinned = /^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/.test(m[1]) && /# v\d+\.\d+\.\d+\s*$/.test(line)
        if (!pinned) {
          bad.push(`${file}:${i + 1}: ${line.trim()}`)
        }
      })
    }
    expect(bad).toEqual([])
  })

  it('checks npm and workflow actions weekly, grouped, with security updates not held back', () => {
    const text = readFileSync(join(root, '.github', 'dependabot.yml'), 'utf8')
    expect(text).toMatch(/package-ecosystem: npm/)
    expect(text).toMatch(/package-ecosystem: github-actions/)
    expect(text.match(/interval: weekly/g)).toHaveLength(2)
    expect(text.match(/groups:/g)).toHaveLength(2)
    expect(text).not.toMatch(/target-branch/)
  })

  it('runs the production audit only on Linux and fails on high or critical holes', () => {
    const text = readFileSync(join(workflows, 'check.yml'), 'utf8')
    const step = text.slice(text.indexOf('Known holes in shipped libraries'))
    expect(step).toMatch(/if: runner\.os == 'Linux'/)
    expect(step).toMatch(/run: npm audit --omit=dev --audit-level=high/)
  })

  it('warns about an old library with a known high hole (needs the npm audit service)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dep-watch-'))
    try {
      writeFileSync(
        join(dir, 'package.json'),
        JSON.stringify({ name: 'old-lib', version: '1.0.0', private: true, dependencies: { lodash: '4.17.15' } })
      )
      writeFileSync(
        join(dir, 'package-lock.json'),
        JSON.stringify({
          name: 'old-lib',
          version: '1.0.0',
          lockfileVersion: 3,
          requires: true,
          packages: {
            '': { name: 'old-lib', version: '1.0.0', dependencies: { lodash: '4.17.15' } },
            'node_modules/lodash': {
              version: '4.17.15',
              resolved: 'https://registry.npmjs.org/lodash/-/lodash-4.17.15.tgz'
            }
          }
        })
      )
      const run = spawnSync('npm', ['audit', '--omit=dev', '--audit-level=high'], {
        cwd: dir,
        encoding: 'utf8',
        shell: true,
        timeout: 110_000
      })
      const out = `${run.stdout}\n${run.stderr}`
      // A failed request would also exit non-zero, so insist on the library and the severity in the report.
      expect(run.status).not.toBe(0)
      expect(out).toMatch(/lodash/)
      expect(out).toMatch(/high/i)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 120_000)
})
