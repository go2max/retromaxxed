import { describe, expect, it } from 'vitest'
import { macFormat, parseLsblk, parseMac, parseWindows } from '../src/core/drives'
import { checkDrive } from '../src/core/safety'
import type { Drive } from '../src/core/types'

const usable = (drives: Drive[]) => drives.filter((d) => checkDrive(d).ok).map((d) => d.id)

describe('Linux', () => {
  const base = { rm: false, hotplug: false, tran: null, model: null, label: null, fstype: null, mountpoints: [null] }
  it('finds the card and skips the system drive', () => {
    const drives = parseLsblk(JSON.stringify({
      blockdevices: [
        { ...base, name: 'nvme0n1', path: '/dev/nvme0n1', size: 1e12, type: 'disk', tran: 'nvme', children: [
          { ...base, name: 'nvme0n1p1', path: '/dev/nvme0n1p1', size: 1e12, type: 'part', mountpoints: ['/'] }] },
        { ...base, name: 'sdb', path: '/dev/sdb', size: 64e9, type: 'disk', rm: true, hotplug: true, tran: 'usb', model: 'Reader ', children: [
          { ...base, name: 'sdb1', path: '/dev/sdb1', size: 1e8, type: 'part', label: 'BOOT', fstype: 'vfat', mountpoints: ['/media/BOOT'] }] }
      ]
    }))
    expect(usable(drives)).toEqual(['/dev/sdb'])
    expect(drives[1]).toMatchObject({ name: 'Reader', partitions: [{ label: 'BOOT', mountPath: '/media/BOOT' }] })
  })

  it('refuses a USB drive the computer runs from, even inside encryption', () => {
    const drives = parseLsblk(JSON.stringify({
      blockdevices: [{ ...base, name: 'sda', path: '/dev/sda', size: 64e9, type: 'disk', rm: true, hotplug: true, tran: 'usb', children: [
        { ...base, name: 'sda1', path: '/dev/sda1', size: 64e9, type: 'part', children: [
          { ...base, name: 'luks', path: '/dev/mapper/luks', size: 64e9, type: 'crypt', mountpoints: ['/'] }] }] }]
    }))
    expect(usable(drives)).toEqual([])
  })
})

describe('Windows', () => {
  it('finds the card and skips the system drive', () => {
    const drives = parseWindows(JSON.stringify([
      { number: 0, name: 'SSD', bus: 'NVMe', size: 1e12, system: true, partitions: [{ letter: 'C', label: null, filesystem: 'NTFS', size: 1e12 }] },
      { number: 1, name: 'Windows To Go', bus: 'USB', size: 64e9, system: false, partitions: [{ letter: 'C', label: null, filesystem: 'NTFS', size: 64e9 }] },
      { number: 2, name: 'Card Reader', bus: 'USB', size: 64e9, system: false, partitions: [
        { letter: 'E', label: 'BOOT', filesystem: 'FAT32', size: 1e8 }, { letter: null, label: null, filesystem: null, size: 8e9 }] }
    ]))
    expect(usable(drives)).toEqual(['\\\\.\\PHYSICALDRIVE2'])
    expect(drives[2]!.partitions.map((p) => p.mountPath)).toEqual(['E:\\', null])
  })
})

describe('macOS', () => {
  const list = { AllDisksAndPartitions: [
    { DeviceIdentifier: 'disk0', Size: 1e12, Partitions: [{ Content: 'Apple_APFS', Size: 1e12 }] },
    { DeviceIdentifier: 'disk4', Size: 64e9, Partitions: [{ VolumeName: 'BOOT', MountPoint: '/Volumes/BOOT', Content: 'Windows_FAT_32', Size: 1e8 }] },
    { DeviceIdentifier: 'disk5', Size: 64e9, Partitions: [] }
  ] }
  it('finds a card in a built-in slot and refuses drives it knows nothing about', () => {
    const drives = parseMac(list, [
      { DeviceIdentifier: 'disk0', Internal: true, RemovableMedia: false, BusProtocol: 'Apple Fabric' },
      { DeviceIdentifier: 'disk4', Internal: true, RemovableMedia: true, BusProtocol: 'Secure Digital', MediaName: 'SD Card' }
    ])
    expect(usable(drives)).toEqual(['/dev/disk4'])
  })

  it('names the format of an exFAT card, which the list only calls "Windows_NTFS"', () => {
    const [drive] = parseMac(
      { AllDisksAndPartitions: [{ DeviceIdentifier: 'disk4', Size: 64e9, Partitions: [
        { DeviceIdentifier: 'disk4s1', VolumeName: 'BOOT', MountPoint: '/Volumes/BOOT', Content: 'Windows_FAT_32', Size: 1e8 },
        { DeviceIdentifier: 'disk4s2', Content: 'Linux', Size: 8e9 },
        { DeviceIdentifier: 'disk4s3', VolumeName: 'EASYROMS', MountPoint: '/Volumes/EASYROMS', Content: 'Windows_NTFS', Size: 55e9 }
      ] }] },
      [
        { DeviceIdentifier: 'disk4', RemovableMedia: true },
        { DeviceIdentifier: 'disk4s1', FilesystemType: 'msdos', FilesystemName: 'MS-DOS FAT32' },
        { DeviceIdentifier: 'disk4s2' },
        { DeviceIdentifier: 'disk4s3', FilesystemType: 'exfat', FilesystemName: 'ExFAT' }
      ]
    )
    expect(drive!.partitions.map((p) => p.filesystem)).toEqual(['FAT32', 'Linux', 'exFAT'])
  })

  it('says "can\'t tell" instead of guessing when only the shared type is known', () => {
    expect(macFormat('Windows_NTFS', undefined)).toBeNull()
    expect(macFormat('Windows_NTFS', { DeviceIdentifier: 'disk4s1', FilesystemType: 'ntfs', FilesystemName: 'NTFS' })).toBe('NTFS')
    expect(macFormat('DOS_FAT_32', undefined)).toBe('FAT32')
    expect(macFormat(undefined, undefined)).toBeNull()
  })
})

describe('partition device names', () => {
  it('keeps the computer name of each Linux partition, for the checkers', () => {
    const [drive] = parseLsblk(JSON.stringify({
      blockdevices: [{
        name: 'sdb', path: '/dev/sdb', size: 64e9, type: 'disk', rm: true, hotplug: true, tran: 'usb', model: 'Reader',
        label: null, fstype: null, mountpoints: [null],
        children: [{ name: 'sdb1', path: '/dev/sdb1', size: 256e6, type: 'part', rm: true, hotplug: true, tran: null, model: null, label: 'BOOT', fstype: 'vfat', mountpoints: [null] }]
      }]
    }))
    expect(drive!.partitions[0]).toMatchObject({ device: '/dev/sdb1', filesystem: 'vfat' })
  })
})
