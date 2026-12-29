import { describe, expect, it } from 'vitest'
import { neededForFilesBackup, roomCheck, roomWords, RESERVE_MIN_BYTES } from '../src/core/backup-room'

describe('roomCheck', () => {
  it('is ok when the free space covers what is needed', () => {
    expect(roomCheck(64e9, 64e9)).toEqual({ status: 'ok', neededBytes: 64e9, freeBytes: 64e9 })
    expect(roomCheck(32e9, 100e9).status).toBe('ok')
  })

  it('says how much is missing when there is not enough', () => {
    expect(roomCheck(64e9, 40e9)).toEqual({ status: 'short', neededBytes: 64e9, freeBytes: 40e9, missingBytes: 24e9 })
  })

  it('is unknown, never "enough", when a size is not known', () => {
    expect(roomCheck(null, 100e9)).toEqual({ status: 'unknown' })
    expect(roomCheck(64e9, null)).toEqual({ status: 'unknown' })
    expect(roomCheck(0, 100e9)).toEqual({ status: 'unknown' })
    expect(roomCheck(Number.NaN, 100e9)).toEqual({ status: 'unknown' })
    expect(roomCheck(64e9, -1)).toEqual({ status: 'unknown' })
  })

  it('words a size rounded up', () => {
    expect(roomWords(24e9)).toBe('24 GB')
    expect(roomWords(23.2e9)).toBe('24 GB')
    expect(roomWords(900e6)).toBe('900 MB')
  })
})

describe('neededForFilesBackup', () => {
  const plan = (bytes: number) => ({ boot: { bytes: 0 }, bios: { bytes: 0 }, settings: { bytes: 0 }, saves: { bytes: bytes } })

  it('is what the backup holds plus the reserve, not the card size', () => {
    expect(neededForFilesBackup(plan(1e9))).toBe(1e9 + 200e6)
    expect(neededForFilesBackup(plan(10e9))).toBe(10e9 + 0.5e9)
  })

  it('adds up the four parts', () => {
    const all = { boot: { bytes: 1e9 }, bios: { bytes: 2e9 }, settings: { bytes: 3e9 }, saves: { bytes: 4e9 } }
    expect(neededForFilesBackup(all)).toBe(10e9 + 0.5e9)
  })

  it('is not a number, so the answer is unknown, when a part is damaged', () => {
    expect(Number.isNaN(neededForFilesBackup({ boot: { bytes: -1 }, bios: { bytes: 0 }, settings: { bytes: 0 }, saves: { bytes: 0 } }))).toBe(true)
    expect(roomCheck(neededForFilesBackup({ boot: { bytes: -1 }, bios: { bytes: 0 }, settings: { bytes: 0 }, saves: { bytes: 0 } }), 5e9)).toEqual({ status: 'unknown' })
  })

  it('a small backup still keeps the minimum reserve', () => {
    expect(neededForFilesBackup(plan(0))).toBe(RESERVE_MIN_BYTES)
  })
})
