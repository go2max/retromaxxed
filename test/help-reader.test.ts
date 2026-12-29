import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { isAllowedHelpLink, readHelpFile, readHelpFiles } from '../src/core/help'

const DIR = fileURLToPath(new URL('../data/help/', import.meta.url))

function loadAll() {
  const files = readdirSync(DIR)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map((name) => ({ name, text: readFileSync(`${DIR}${name}`, 'utf8') }))
  return readHelpFiles(files)
}

const ONE = {
  id: 'sample-word',
  kind: 'word',
  title: 'Sample',
  also: [],
  short: 'A short line.',
  body: [{ type: 'p', text: 'Some text.' }],
  where: null,
  links: [],
  outside: [],
  tried: 'no'
}

describe('help reader', () => {
  it('reads the example files', () => {
    const result = loadAll()
    expect(result.ok, result.ok ? '' : result.problems.join('\n')).toBe(true)
  })

  it('refuses a file that is not a list', () => {
    const result = readHelpFile('{"id":"x"}', 'odd.json')
    expect(result.ok).toBe(false)
  })

  it('refuses invalid JSON without throwing', () => {
    const result = readHelpFile('[{', 'broken.json')
    expect(result.ok).toBe(false)
  })

  it('refuses an unknown field', () => {
    const result = readHelpFile(JSON.stringify([{ ...ONE, extra: 1 }]), 'x.json')
    expect(result.ok).toBe(false)
  })

  it('refuses markup in text', () => {
    const result = readHelpFile(JSON.stringify([{ ...ONE, short: 'Click <b>here</b>' }]), 'x.json')
    expect(result.ok).toBe(false)
  })

  it('refuses a short text over 200 characters', () => {
    const result = readHelpFile(JSON.stringify([{ ...ONE, short: 'a'.repeat(201) }]), 'x.json')
    expect(result.ok).toBe(false)
  })

  it('refuses an outside link that is not on the allow list', () => {
    const result = readHelpFile(
      JSON.stringify([{ ...ONE, outside: [{ label: 'x', url: 'https://example.com/' }] }]),
      'x.json'
    )
    expect(result.ok).toBe(false)
  })

  it('refuses a duplicate id across files', () => {
    const text = JSON.stringify([ONE])
    const result = readHelpFiles([
      { name: 'a.json', text },
      { name: 'b.json', text }
    ])
    expect(result.ok).toBe(false)
  })
})

describe('outside links', () => {
  it('allows only https addresses on the allow list', () => {
    expect(isAllowedHelpLink('https://github.com/go2max/rk3326-studio/')).toBe(true)
    expect(isAllowedHelpLink('http://github.com/go2max/rk3326-studio/')).toBe(false)
    expect(isAllowedHelpLink('https://github.com/other/repo')).toBe(false)
    expect(isAllowedHelpLink('https://github.com/go2max/rk3326-studio/ x')).toBe(false)
    expect(isAllowedHelpLink(42)).toBe(false)
  })
})
