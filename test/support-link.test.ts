import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (...parts: string[]) => readFileSync(join(__dirname, '..', ...parts), 'utf8')

describe('the support link', () => {
  it('goes to the same Ko-fi page from the app, the README and the GitHub button', () => {
    const name = /^ko_fi: (\S+)$/m.exec(read('.github', 'FUNDING.yml'))?.[1]
    expect(name).toBeTruthy()
    const page = `https://ko-fi.com/${name}`
    expect(read('src', 'main', 'index.ts')).toContain(`const SUPPORT_PAGE = '${page}'`)
    expect(read('README.md')).toContain(`(${page})`)
  })

  it('is on the About part of Settings, and the window never names the address', () => {
    const settings = read('src', 'renderer', 'src', 'Settings.tsx')
    expect(settings).toContain('window.studio.openSupport()')
    expect(settings).not.toContain('ko-fi.com')
  })
})
