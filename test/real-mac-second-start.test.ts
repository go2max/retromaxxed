import { describe, expect, it } from 'vitest'
import { secondStartSteps } from '../src/main/second-start'

const win = (over: Partial<{ destroyed: boolean; minimized: boolean; visible: boolean }> = {}) => ({
  destroyed: false,
  minimized: false,
  visible: true,
  ...over
})

describe('a second start brings the first window forward', () => {
  it('a visible window is focused', () => {
    expect(secondStartSteps([win()], 'linux', true)).toEqual(['focus'])
  })

  it('a minimised window is restored and focused', () => {
    expect(secondStartSteps([win({ minimized: true })], 'win32', true)).toEqual(['restore', 'focus'])
  })

  it('a hidden window is shown, then focused', () => {
    expect(secondStartSteps([win({ visible: false })], 'linux', true)).toEqual(['show', 'focus'])
  })

  it('on macOS, with the app still running and no window, a window is made again', () => {
    expect(secondStartSteps([], 'darwin', true)).toEqual(['create-window'])
    expect(secondStartSteps([win({ destroyed: true })], 'darwin', true)).toEqual(['create-window'])
  })

  it('on macOS the app also takes the focus', () => {
    expect(secondStartSteps([win()], 'darwin', true)).toEqual(['focus', 'steal-focus'])
  })

  it('before the app is ready, nothing is done here: the window is made later', () => {
    expect(secondStartSteps([], 'darwin', false)).toEqual([])
  })
})
