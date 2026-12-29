import { describe, expect, it } from 'vitest'
import { wifiActions } from '../src/main/tools/wifi-file'
import type { ToolContext } from '../src/core/tool-types'
import type { Drive } from '../src/core/types'

// Obviously fake words. Never a real password or network. The context below must never be touched by a refused write.
const FAKE_PASS = 'FakeWordsOnly9'
const drive = { id: 'test-card', name: 'Test card', size: 1, bus: 'usb', removable: true, system: false, partitions: [] } as unknown as Drive

function untouchedContext(): ToolContext {
  const fail = () => {
    throw new Error('the card must not be touched by a refused write')
  }
  return { drive, change: fail, record: fail } as unknown as ToolContext
}

const noStore = async () => {
  throw new Error('no kept list in this test')
}

describe('the main process refuses wrong Wi-Fi values, whatever the window sends', () => {
  const actions = wifiActions(noStore)

  it('refuses a name with a double quote, a backslash, a control character or an overlong name', async () => {
    const bad = ['Fake "Quoted"', 'Fake\\Back', 'Fake\u0001Ctl', 'x'.repeat(65)]
    for (const ssid of bad) {
      const result = (await actions.write!(untouchedContext(), { ssid, pass: FAKE_PASS, keep: false })) as { status: string }
      expect(result.status).toBe('refused')
    }
  })

  it('refuses a non-text name and a non-text password', async () => {
    const r1 = (await actions.write!(untouchedContext(), { ssid: 42, pass: FAKE_PASS })) as { status: string }
    const r2 = (await actions.write!(untouchedContext(), { ssid: 'Fake Net', pass: null })) as { status: string }
    expect(r1.status).toBe('refused')
    expect(r2.status).toBe('refused')
  })
})
