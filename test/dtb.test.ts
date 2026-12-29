import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { readDtb } from '../src/core/dtb'
import { cstring, encodeDtb, makeDtb, SAMPLE_PANEL_INIT, type DtbItem, type DtbNode } from '../src/core/sample'

const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
const panel = (text: string) => ({ prop: 'panel-init-sequence', value: cstring(text) })
const compatible = (...names: string[]) => ({ prop: 'compatible', value: Buffer.concat(names.map((n) => cstring(n))) })
const model = (name: string) => ({ prop: 'model', value: cstring(name) })

/** A top-level node with a model, hardware names and the given extra items. */
function tree(...extra: DtbItem[]): Buffer {
  return encodeDtb({ node: '', items: [model('Test'), compatible('rockchip,rk3326'), ...extra] })
}

/** Where the struct block starts and ends, and the offset of its last word before the closing tokens. */
function structLayout(bytes: Buffer) {
  const structStart = bytes.readUInt32BE(8)
  const stringsStart = bytes.readUInt32BE(12)
  return { structStart, stringsStart }
}

describe('readDtb', () => {
  it('reads the model and hardware names', () => {
    expect(readDtb(makeDtb('Test', ['a,b', 'rockchip,rk3326']))).toEqual({
      model: 'Test',
      compatible: ['a,b', 'rockchip,rk3326'],
      screenKey: null
    })
  })

  it('rejects files that are not DTBs', () => {
    expect(readDtb(Buffer.from('hello'))).toBeNull()
    expect(readDtb(Buffer.alloc(100))).toBeNull()
  })

  it('never throws on a file cut short or damaged at any point', () => {
    const good = makeDtb('Test', ['rockchip,rk3326'], { panelInit: SAMPLE_PANEL_INIT })
    for (let i = 0; i < good.length; i++) {
      expect(readDtb(good.subarray(0, i))).toBeNull()
      const damaged = Buffer.from(good)
      damaged[i] = 0xff
      expect(() => readDtb(damaged)).not.toThrow()
    }
  })

  it('reads the screen key as the SHA-256 of the raw panel-init-sequence value', () => {
    const info = readDtb(makeDtb('Test', ['rockchip,rk3326'], { panelInit: SAMPLE_PANEL_INIT }))
    expect(info?.screenKey).toBe(sha(SAMPLE_PANEL_INIT))
  })

  it('finds the panel sequence in a deeply nested node', () => {
    const bytes = encodeDtb({
      node: '',
      items: [
        model('Test'),
        compatible('rockchip,rk3326'),
        {
          node: 'display',
          items: [{ node: 'panel@0', items: [{ node: 'timing', items: [panel('deep')] }] }]
        }
      ]
    })
    expect(readDtb(bytes)).toEqual({ model: 'Test', compatible: ['rockchip,rk3326'], screenKey: sha(cstring('deep')) })
  })

  it('skips NOP placeholders in the root and in child nodes', () => {
    const bytes = encodeDtb({
      node: '',
      items: ['nop', model('Test'), 'nop', { node: 'child', items: ['nop', panel('x'), 'nop'] }, 'nop']
    })
    expect(readDtb(bytes)).toEqual({ model: 'Test', compatible: [], screenKey: sha(cstring('x')) })
  })

  it('accepts the same panel sequence twice', () => {
    const bytes = tree(panel('same'), { node: 'child', items: [panel('same')] })
    expect(readDtb(bytes)?.screenKey).toBe(sha(cstring('same')))
  })

  it('gives no screen key when two copies of the panel sequence disagree', () => {
    const bytes = tree(panel('one'), { node: 'child', items: [panel('two')] })
    expect(readDtb(bytes)).toEqual({ model: 'Test', compatible: ['rockchip,rk3326'], screenKey: null })
  })

  it('gives no screen key when a file has no panel sequence', () => {
    expect(readDtb(tree())?.screenKey).toBeNull()
  })

  it('keeps the top level and gives no screen key when a child node is damaged', () => {
    const bytes = tree({ node: 'child', items: [panel('hidden')] })
    const { stringsStart } = structLayout(bytes)
    // The closing token of the child node sits 12 bytes before the end of the struct block (END, END, FDT_END).
    bytes.writeUInt32BE(0x77, stringsStart - 12)
    expect(readDtb(bytes)).toEqual({ model: 'Test', compatible: ['rockchip,rk3326'], screenKey: null })
  })

  it('gives no answer at all when the top level is damaged', () => {
    const bytes = tree()
    const { structStart } = structLayout(bytes)
    // The first property token of the root node sits after its BEGIN token and its empty name.
    bytes.writeUInt32BE(0x55, structStart + 8)
    expect(readDtb(bytes)).toBeNull()
  })

  it('gives no screen key when a child property claims a length past the end of the file', () => {
    const bytes = tree({ node: 'child', items: [panel('x')] })
    const { structStart, stringsStart } = structLayout(bytes)
    // Find the panel property: its token is the only PROP word whose name offset points at "panel-init-sequence".
    const nameOffset = bytes.indexOf(Buffer.from('panel-init-sequence\0'), stringsStart) - stringsStart
    for (let at = structStart; at < stringsStart - 8; at += 4) {
      if (bytes.readUInt32BE(at) === 3 && bytes.readUInt32BE(at + 8) === nameOffset) {
        bytes.writeUInt32BE(0xffffffff, at + 4)
        break
      }
    }
    expect(readDtb(bytes)).toEqual({ model: 'Test', compatible: ['rockchip,rk3326'], screenKey: null })
  })

  it('does not follow a huge length in a top-level property', () => {
    const bytes = tree()
    const { structStart } = structLayout(bytes)
    bytes.writeUInt32BE(0xfffffff0, structStart + 12)
    expect(readDtb(bytes)).toBeNull()
  })

  it('does not throw when a name offset points past the strings block', () => {
    const bytes = tree(panel('x'))
    const { structStart, stringsStart } = structLayout(bytes)
    for (let at = structStart; at < stringsStart; at += 4) {
      if (bytes.readUInt32BE(at) === 3) bytes.writeUInt32BE(0x7fffffff, at + 8)
    }
    expect(() => readDtb(bytes)).not.toThrow()
  })

  it('stops at a depth of 64 and treats anything deeper as damage', () => {
    const nest = (levels: number, inner: DtbItem[]): DtbNode => {
      let node: DtbNode = { node: 'leaf', items: inner }
      for (let i = 1; i < levels; i++) node = { node: `n${i}`, items: [node] }
      return node
    }
    // Root plus 63 nested nodes: 64 levels, all read.
    const ok = encodeDtb({ node: '', items: [model('Test'), nest(63, [panel('deep')])] })
    expect(readDtb(ok)?.screenKey).toBe(sha(cstring('deep')))
    // Root plus 64 nested nodes: 65 levels, so the deepest is not followed.
    const tooDeep = encodeDtb({ node: '', items: [model('Test'), compatible('rockchip,rk3326'), nest(64, [panel('deep')])] })
    expect(readDtb(tooDeep)).toEqual({ model: 'Test', compatible: ['rockchip,rk3326'], screenKey: null })
  })

  it('never throws and never loops on any single damaged byte', () => {
    const good = makeDtb('Test', ['rockchip,rk3326'], { panelInit: SAMPLE_PANEL_INIT })
    for (let i = 0; i < good.length; i++) {
      for (const value of [0x00, 0x01, 0x7f, 0xff]) {
        const damaged = Buffer.from(good)
        damaged[i] = value
        expect(() => readDtb(damaged)).not.toThrow()
      }
    }
  })

  it('never throws on random damage', () => {
    let seed = 12345
    const random = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff
    const good = tree(panel('x'), { node: 'child', items: [panel('x'), { node: 'deeper', items: [compatible('a')] }] })
    for (let round = 0; round < 500; round++) {
      const damaged = Buffer.from(good)
      for (let k = 0; k < 1 + Math.floor(random() * 6); k++) {
        damaged[Math.floor(random() * damaged.length)] = Math.floor(random() * 256)
      }
      expect(() => readDtb(damaged)).not.toThrow()
    }
  })
})
