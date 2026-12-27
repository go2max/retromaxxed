import { describe, expect, it } from 'vitest'
import { readDtb } from '../src/core/dtb'
import { makeDtb } from '../src/core/sample'

describe('readDtb', () => {
  it('reads the model and hardware names', () => {
    expect(readDtb(makeDtb('Test', ['a,b', 'rockchip,rk3326']))).toEqual({
      model: 'Test',
      compatible: ['a,b', 'rockchip,rk3326']
    })
  })

  it('rejects files that are not DTBs', () => {
    expect(readDtb(Buffer.from('hello'))).toBeNull()
    expect(readDtb(Buffer.alloc(100))).toBeNull()
  })

  it('never throws on a file cut short or damaged at any point', () => {
    const good = makeDtb('Test', ['rockchip,rk3326'])
    for (let i = 0; i < good.length; i++) {
      expect(readDtb(good.subarray(0, i))).toBeNull()
      const damaged = Buffer.from(good)
      damaged[i] = 0xff
      expect(() => readDtb(damaged)).not.toThrow()
    }
  })
})
