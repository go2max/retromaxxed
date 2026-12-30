import { describe, expect, it } from 'vitest'
import { isAllowedHelpLink } from '../src/core/help'

describe('help links opened in the browser', () => {
  it('accepts an address under the project', () => {
    expect(isAllowedHelpLink('https://github.com/go2max/rk3326-studio/blob/main/docs/x.md')).toBe(true)
  })

  it('refuses a path that climbs out of the project after parsing', () => {
    expect(isAllowedHelpLink('https://github.com/go2max/rk3326-studio/../../someone/else')).toBe(false)
  })

  it('refuses a repository whose name only starts with the project name', () => {
    expect(isAllowedHelpLink('https://github.com/go2max/rk3326-studio-fork/x')).toBe(false)
  })

  it('refuses another host that carries the project path, and a user name in the address', () => {
    expect(isAllowedHelpLink('https://github.com.evil.example/go2max/rk3326-studio/x')).toBe(false)
    expect(isAllowedHelpLink('https://user@github.com/go2max/rk3326-studio/x')).toBe(false)
    expect(isAllowedHelpLink('https://github.com:8443/go2max/rk3326-studio/x')).toBe(false)
  })

  it('refuses text that is not a plain address', () => {
    expect(isAllowedHelpLink('https://github.com/go2max/rk3326-studio/x y')).toBe(false)
    expect(isAllowedHelpLink('http://github.com/go2max/rk3326-studio/x')).toBe(false)
    expect(isAllowedHelpLink(42)).toBe(false)
  })
})
