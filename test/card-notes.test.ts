import { describe, expect, it } from 'vitest'
import { scanCard } from '../src/core/scan'
import type { Drive, Partition } from '../src/core/types'
import { cardLabels, hasUnreadablePart, UNREADABLE_NOTE } from '../src/renderer/src/card-notes'

const part = (over: Partial<Partition> = {}): Partition => ({
  label: null, filesystem: null, size: 1e8, mountPath: null, device: null, ...over
})
const drive = (id: string, over: Partial<Drive> = {}): Drive => ({
  id, name: 'USB Reader', size: 64e9, bus: 'usb', removable: true, system: false, partitions: [], ...over
})

describe('unreadable parts', () => {
  it('treats a card with no partitions as unreadable, never as empty', () => {
    expect(hasUnreadablePart([])).toBe(true)
  })

  it('flags a card when any one part is not opened by this computer', () => {
    expect(hasUnreadablePart([part({ mountPath: '/media/BOOT' }), part()])).toBe(true)
  })

  it('does not flag a card whose parts are all opened', () => {
    expect(hasUnreadablePart([part({ mountPath: 'E:\\' }), part({ mountPath: '/media/EASYROMS' })])).toBe(false)
  })

  it('says what to press on each computer, and what formatting would do', () => {
    expect(UNREADABLE_NOTE).toMatch(/format the disk", choose Cancel\./)
    expect(UNREADABLE_NOTE).toMatch(/not readable", choose Ignore\./)
    expect(UNREADABLE_NOTE).toContain('Formatting would erase the card.')
  })
})

describe('telling cards apart', () => {
  it('shows name and size, so two cards with different sizes differ', () => {
    const labels = cardLabels([drive('/dev/sdb', { size: 32e9 }), drive('/dev/sdc', { size: 128e9 })])
    expect(labels.get('/dev/sdb')).toBe('USB Reader · 32 GB')
    expect(labels.get('/dev/sdc')).toBe('USB Reader · 128 GB')
  })

  it('numbers two cards that share a name and size, and keeps every id', () => {
    const labels = cardLabels([drive('/dev/sdb'), drive('/dev/sdc'), drive('/dev/sdd', { name: 'Other' })])
    expect(labels.get('/dev/sdb')).toBe('USB Reader · 64 GB (1)')
    expect(labels.get('/dev/sdc')).toBe('USB Reader · 64 GB (2)')
    expect(labels.get('/dev/sdd')).toBe('Other · 64 GB')
    expect(labels.size).toBe(3)
  })
})

describe('a card this computer cannot open', () => {
  it('scans without crashing and says it is not recognised', async () => {
    const report = await scanCard(
      drive('/dev/sdb', { partitions: [part({ label: 'BOOT' }), part({ label: 'EASYROMS' })] })
    )
    expect(report.system.family).toBe('unknown')
    expect(report.layout).toBe('unknown')
    expect(report.notes).toContain('No readable start-up (BOOT) partition was found.')
    expect(hasUnreadablePart(report.partitions)).toBe(true)
  })

  it('scans a card the computer shows no partitions for', async () => {
    const report = await scanCard(drive('/dev/sdb'))
    expect(report.system.family).toBe('unknown')
    expect(hasUnreadablePart(report.partitions)).toBe(true)
  })
})
