import { describe, expect, it } from 'vitest'
import { roomCheck, roomWords } from '../src/core/backup-room'

describe('roomCheck', () => {
  it('is ok when the free space covers the whole card', () => {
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
