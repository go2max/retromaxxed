import { describe, expect, it } from 'vitest'
import { cardMark, checkSameCard, isStrongMark, NOT_THIS_CARD, CARD_GONE } from '../src/core/card-mark'
import { parseLsblk, parseMac, parseWindows } from '../src/core/drives'
import { cardFolderName } from '../src/core/save-vault'
import type { Drive } from '../src/core/types'

const card = (id: string, volumeId: string | null, size = 16_000_000_000): Drive => ({
  id,
  name: 'SanDisk',
  size: size + 1000,
  bus: 'usb',
  removable: true,
  system: false,
  partitions: [{ label: 'EASYROMS', filesystem: 'exfat', size, mountPath: '/media/x', device: `${id}1`, volumeId }]
})

describe('the card mark', () => {
  it('is strong when every partition has a system volume id, and weak when one is missing', () => {
    expect(isStrongMark(card('/dev/sdb', 'AAAA-1111'))).toBe(true)
    expect(isStrongMark(card('/dev/sdb', null))).toBe(false)
  })

  it('differs for two cards of the same size in the same slot when their volume ids differ', () => {
    expect(cardMark(card('/dev/sdb', 'AAAA-1111'))).not.toBe(cardMark(card('/dev/sdb', 'BBBB-2222')))
    expect(cardMark(card('/dev/sdb', 'AAAA-1111'))).toBe(cardMark(card('/dev/sdb', 'AAAA-1111')))
  })

  it('refuses a change when the card in the slot is not the one that was looked at, and says so', () => {
    expect(checkSameCard(card('/dev/sdb', 'AAAA-1111'), card('/dev/sdb', 'BBBB-2222'))).toEqual({ ok: false, sentence: NOT_THIS_CARD })
    expect(checkSameCard(card('/dev/sdb', 'AAAA-1111'), card('/dev/sdb', 'AAAA-1111'))).toEqual({ ok: true })
  })

  it('says the card is gone when nothing is in the slot any more', () => {
    expect(checkSameCard(card('/dev/sdb', 'AAAA-1111'), null)).toEqual({ ok: false, sentence: CARD_GONE })
  })

  it('reads the lsblk UUID of each partition into the volume id', () => {
    const json = JSON.stringify({
      blockdevices: [
        { name: 'sdb', path: '/dev/sdb', size: 16000000000, type: 'disk', rm: true, hotplug: true, tran: 'usb', model: 'SD', label: null, fstype: null, mountpoints: [null],
          children: [{ name: 'sdb1', path: '/dev/sdb1', size: 16000000000, type: 'part', rm: true, hotplug: true, tran: null, model: null, label: 'EASYROMS', fstype: 'exfat', uuid: '1A2B-3C4D', mountpoints: ['/media/x'] }] }
      ]
    })
    const [drive] = parseLsblk(json)
    expect(drive?.partitions[0]?.volumeId).toBe('1A2B-3C4D')
    expect(isStrongMark(drive as Drive)).toBe(true)
  })
})

describe('two cards of the same size and label', () => {
  // KNOWN FAULT (not fixed yet): saves and the card's folder are found by sizes, so two identical cards share one folder
  // and their kept saves, names and history can mix. Written with it.fails; when the separation is built, make it a plain it().
  it.fails('get separate folders for their kept saves', () => {
    const a = card('/dev/sdb', 'AAAA-1111')
    const b = card('/dev/sdc', 'BBBB-2222')
    expect(cardFolderName(a)).not.toBe(cardFolderName(b))
  })
})

describe('the platform ids come from the listings already made', () => {
  it('reads a Mac volume id from the diskutil info of the partition, and leaves it out when there is none', () => {
    const list = { AllDisksAndPartitions: [{ DeviceIdentifier: 'disk4', Size: 16000000000, Partitions: [
      { DeviceIdentifier: 'disk4s1', VolumeName: 'EASYROMS', MountPoint: '/Volumes/EASYROMS', Content: 'Microsoft Basic Data', Size: 16000000000 },
      { DeviceIdentifier: 'disk4s2', VolumeName: 'OTHER', Content: 'Microsoft Basic Data', Size: 1000 }
    ] }] }
    const infos = [
      { DeviceIdentifier: 'disk4s1', FilesystemType: 'exfat', VolumeUUID: '1A2B-3C4D' },
      { DeviceIdentifier: 'disk4s2', FilesystemType: 'exfat' }
    ]
    const [drive] = parseMac(list as never, infos as never)
    expect(drive?.partitions[0]?.volumeId).toBe('1A2B-3C4D')
    expect(drive?.partitions[1]?.volumeId).toBeUndefined()
    expect(isStrongMark(drive as Drive)).toBe(false)
  })

  it('reads the file system serial of each drive letter from the one listing, and leaves it out when it is not there', () => {
    const json = JSON.stringify([
      { number: 2, name: 'SD', bus: 'USB', size: 16000000000, system: false, partitions: [
        { letter: 'E', label: 'EASYROMS', filesystem: 'exFAT', size: 16000000000, serial: '1A2B3C4D' },
        { letter: 'F', label: 'OTHER', filesystem: 'exFAT', size: 1000, serial: null },
        { letter: null, label: null, filesystem: null, size: 1000 }
      ] }
    ])
    const [drive] = parseWindows(json)
    expect(drive?.partitions[0]?.volumeId).toBe('serial:1A2B3C4D')
    expect(drive?.partitions[1]?.volumeId).toBeUndefined()
    expect(drive?.partitions[2]?.volumeId).toBeUndefined()
    expect(isStrongMark(drive as Drive)).toBe(false)
  })

  it('a volume GUID that stays with the reader is not an id: the same GUID with another serial is another card', () => {
    const listing = (serial: string) =>
      JSON.stringify([{ number: 2, name: 'SD', bus: 'USB', size: 16000000000, system: false, partitions: [
        { letter: 'E', label: 'EASYROMS', filesystem: 'exFAT', size: 16000000000, serial, uniqueId: '\\\\?\\Volume{1111-2222}\\' }
      ] }])
    const [first] = parseWindows(listing('1A2B3C4D'))
    const [second] = parseWindows(listing('5E6F7A8B'))
    expect(cardMark(first as Drive)).not.toBe(cardMark(second as Drive))
  })

  it('a failed serial query gives weak cards, never an error', () => {
    const json = JSON.stringify([{ number: 2, name: 'SD', bus: 'USB', size: 16000000000, system: false, partitions: [
      { letter: 'E', label: 'EASYROMS', filesystem: 'exFAT', size: 16000000000, serial: null }
    ] }])
    const [drive] = parseWindows(json)
    expect(drive?.partitions[0]?.volumeId).toBeUndefined()
    expect(isStrongMark(drive as Drive)).toBe(false)
  })
})
