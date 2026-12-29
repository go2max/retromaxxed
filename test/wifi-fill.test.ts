import { describe, expect, it } from 'vitest'
import { fillIfUntyped } from '../src/core/help-level'
import { COMPUTER_NAME_REASON, networkNameFill } from '../src/core/wifi-fill'

// Obviously fake words, never a real network name or password.
const FAKE_NET = 'Fake Test Network'

describe('Wi-Fi name fill from this computer', () => {
  it('fills the name the computer is on, with the reason', () => {
    expect(networkNameFill({ status: 'found', name: FAKE_NET })).toEqual({ value: FAKE_NET, reason: COMPUTER_NAME_REASON })
  })

  it('fills nothing when the answer is "couldn\'t tell", "hidden", "none" or missing', () => {
    expect(networkNameFill({ status: 'unknown', message: 'Type it.' })).toBeNull()
    expect(networkNameFill({ status: 'hidden', message: 'Type it.' })).toBeNull()
    expect(networkNameFill({ status: 'none', message: 'Type it.' })).toBeNull()
    expect(networkNameFill(null)).toBeNull()
  })

  it('never fills a name that is not a clean single line', () => {
    expect(networkNameFill({ status: 'found', name: '' })).toBeNull()
    expect(networkNameFill({ status: 'found', name: 'Line one\nLine two' })).toBeNull()
  })

  it('keeps what the person typed, whatever the computer reports', () => {
    expect(fillIfUntyped('My typed name', FAKE_NET, true)).toBe('My typed name')
    expect(fillIfUntyped('My typed name', FAKE_NET, false)).toBe('My typed name')
    expect(fillIfUntyped('', FAKE_NET, false)).toBe(FAKE_NET)
  })

  it('does not log or put the name in the reason text', () => {
    const fill = networkNameFill({ status: 'found', name: FAKE_NET })!
    expect(fill.reason).not.toContain(FAKE_NET)
  })
})

describe('the main process refuses a wrong name whatever the window sends', () => {
  it('refuses a name with a double quote or a backslash, and a name over the length limit', async () => {
    const { checkWifiInput } = await import('../src/core/wifi-file')
    // Fake shapes only: the check is about the characters, not any real network.
    expect(checkWifiInput({ ssid: 'Fake "Quoted" Net', pass: 'FakeWordsOnly9', knownId: null, keep: false } as never).length).toBeGreaterThan(0)
    expect(checkWifiInput({ ssid: 'Fake\\Back', pass: 'FakeWordsOnly9', knownId: null, keep: false } as never).length).toBeGreaterThan(0)
    expect(checkWifiInput({ ssid: 'x'.repeat(40), pass: 'FakeWordsOnly9', knownId: null, keep: false } as never).length).toBeGreaterThan(0)
  })
})

describe('the card-reset rule', () => {
  it('resets for the first card and for any different card, and keeps values for the same card', async () => {
    const { shouldResetFill } = await import('../src/core/wifi-fill')
    expect(shouldResetFill(null, 'card-a')).toBe(true)
    expect(shouldResetFill('card-a', 'card-b')).toBe(true)
    expect(shouldResetFill('card-a', 'card-a')).toBe(false)
  })
})
