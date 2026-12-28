import { stat } from 'node:fs/promises'
import { expect, it } from 'vitest'
import { handheldSourceUrl } from '../src/core/source-link'

it('links to the exact version of the handheld app, in a folder that exists', async () => {
  const commit = 'a1'.repeat(20)
  expect(handheldSourceUrl(commit)).toBe(`https://github.com/go2max/rk3326-studio/tree/${commit}/handheld`)
  expect((await stat('handheld')).isDirectory()).toBe(true)
})

it('opens the project page when the build does not know its commit, or it is not one', () => {
  for (const odd of ['', 'main', '../../x', 'A1'.repeat(20), `${'a1'.repeat(20)}/x`]) {
    expect(handheldSourceUrl(odd)).toBe('https://github.com/go2max/rk3326-studio')
  }
})
