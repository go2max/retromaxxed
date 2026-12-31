import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { keptRecords, makeRecord, RECORD_KEEP_DAYS } from '../library/robot/src/records'
import { VIRUS_NOTICE } from '../src/renderer/src/SaveShare'

const LIB = fileURLToPath(new URL('../library/', import.meta.url))
const read = (rel: string) => readFileSync(LIB + rel, 'utf8')

describe('library policy and take-down (#341)', () => {
  it('has a policy page with the take-down route, the record and the stop switch', () => {
    expect(existsSync(LIB + 'POLICY.md')).toBe(true)
    const policy = read('POLICY.md')
    expect(policy).toContain('Security')
    expect(policy).toContain('takedown request')
    expect(policy).toContain('removed.json')
    expect(policy).toContain('12 months')
    expect(policy).toContain('"publishing": false')
    expect(policy).toMatch(/e-mail addresses, IP addresses, devices or locations/)
  })

  it('the shipped stop switch is off', () => {
    expect(JSON.parse(read('config.json'))).toMatchObject({ publishing: false })
  })

  it('the ruleset is active, protects the default branch and lists no bypass by hand', () => {
    const rs = JSON.parse(read('ruleset.json'))
    expect(rs).toMatchObject({ target: 'branch', enforcement: 'active', bypass_actors: [] })
    expect(rs.conditions.ref_name.include).toEqual(['~DEFAULT_BRANCH'])
    expect(rs.rules.map((r: { type: string }) => r.type).sort()).toEqual(['deletion', 'non_fast_forward', 'update'])
    expect(read('README.md')).toContain('Protecting main')
  })

  it('says before sending that files go to VirusTotal and its partners, in the app and on the form', () => {
    expect(VIRUS_NOTICE).toContain('VirusTotal')
    expect(VIRUS_NOTICE).toContain('partners')
    expect(read('issue-template/share.yml')).toContain('VirusTotal and to its partners')
  })
})

describe('the private record of bad submissions (#302)', () => {
  const good: Record<string, unknown> = { account: 42, name: 'someone', sha256: 'a'.repeat(64), day: '2026-12-01', result: 'refused', reason: 'Too big.' }

  it('keeps only the allowed fields', () => {
    expect(makeRecord(good)).toEqual(good)
  })

  it('refuses an e-mail, an IP address, a device or a location', () => {
    for (const extra of ['email', 'ip', 'device', 'location']) {
      expect(() => makeRecord({ ...good, [extra]: 'x' })).toThrow(/not kept/)
    }
  })

  it('refuses a bad account number, checksum, day, result or reason', () => {
    expect(() => makeRecord({ ...good, account: 0 })).toThrow()
    expect(() => makeRecord({ ...good, sha256: 'ABC' })).toThrow()
    expect(() => makeRecord({ ...good, day: '2026/12/01' })).toThrow()
    expect(() => makeRecord({ ...good, result: 'deleted' })).toThrow()
    expect(() => makeRecord({ ...good, reason: 'x'.repeat(301) })).toThrow()
  })

  it('drops a record after 12 months and keeps one just inside', () => {
    expect(RECORD_KEEP_DAYS).toBe(365)
    const recent = makeRecord({ ...good, day: '2026-01-01' })
    const old = makeRecord({ ...good, day: '2025-12-30' })
    expect(keptRecords([recent, old], '2026-12-31')).toEqual([recent])
    expect(keptRecords([old], '2026-12-31')).toEqual([])
  })
})

describe('library names (RetroMaxxed)', () => {
  it('the guide and the library README use the new repository names', () => {
    const guide = readFileSync(fileURLToPath(new URL('../docs/maintainers/open-the-library.md', import.meta.url)), 'utf8')
    expect(guide).toContain('retromaxxed-library')
    expect(guide).toContain('retromaxxed-library-records')
    expect(guide).not.toMatch(/rk3326-library/)
    expect(read('README.md')).not.toMatch(/rk3326-library/)
  })
})
