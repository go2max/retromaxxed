import { crc32 } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { applyPatch, describePatch, detectPatch, MAX_OUTPUT_BYTES, PatchError } from '../src/core/patch'

// Patches are built by hand here, from the format rules, so no game data is needed.

/** The variable-length number used by BPS and UPS. */
function varint(value: number): number[] {
  const out: number[] = []
  let x = value
  for (;;) {
    const low = x % 128
    x = Math.floor(x / 128)
    if (x === 0) {
      out.push(0x80 | low)
      return out
    }
    out.push(low)
    x -= 1
  }
}

/** A relative offset: the sign is the lowest bit. */
function signed(value: number): number[] {
  return varint(Math.abs(value) * 2 + (value < 0 ? 1 : 0))
}

function u32le(value: number): number[] {
  const b = Buffer.alloc(4)
  b.writeUInt32LE(value >>> 0)
  return [...b]
}

function crcOf(bytes: Uint8Array): number {
  return crc32(bytes) >>> 0
}

/** Replaces the last four bytes with a correct checksum of everything before them. BPS and UPS both need this. */
function withPatchCrc(bytes: number[]): Buffer {
  const body = Buffer.from(bytes)
  const out = Buffer.alloc(body.length + 4)
  body.copy(out)
  out.writeUInt32LE(crcOf(body), body.length)
  return out
}

function ascii(text: string): number[] {
  return [...Buffer.from(text, 'latin1')]
}

/** The problem code of the PatchError a call throws, or null when it does not throw. */
function problemOf(run: () => unknown): string | null {
  try {
    run()
    return null
  } catch (error) {
    return error instanceof PatchError ? error.problem : 'not-a-patch-error'
  }
}

// ---- IPS ----

function ipsRecord(offset: number, data: number[]): number[] {
  return [(offset >> 16) & 0xff, (offset >> 8) & 0xff, offset & 0xff, (data.length >> 8) & 0xff, data.length & 0xff, ...data]
}

function ipsRun(offset: number, count: number, value: number): number[] {
  return [(offset >> 16) & 0xff, (offset >> 8) & 0xff, offset & 0xff, 0, 0, (count >> 8) & 0xff, count & 0xff, value]
}

function ips(records: number[], truncate?: number): Buffer {
  const bytes = [...ascii('PATCH'), ...records, ...ascii('EOF')]
  if (truncate !== undefined) bytes.push((truncate >> 16) & 0xff, (truncate >> 8) & 0xff, truncate & 0xff)
  return Buffer.from(bytes)
}

// ---- BPS ----

function bpsAction(action: number, length: number): number[] {
  return varint((length - 1) * 4 + action)
}

/** Builds a BPS patch. `body` is the raw action bytes. The checksums are set from the real source and target. */
function bps(source: Buffer, target: Buffer, body: number[], options: { targetCrc?: number; sourceSize?: number; targetSize?: number } = {}): Buffer {
  const head = [
    ...ascii('BPS1'),
    ...varint(options.sourceSize ?? source.length),
    ...varint(options.targetSize ?? target.length),
    ...varint(0),
    ...body,
    ...u32le(crcOf(source)),
    ...u32le(options.targetCrc ?? crcOf(target))
  ]
  return withPatchCrc(head)
}

const SOURCE = Buffer.from('Hello, world!', 'latin1')
const TARGET = Buffer.from('Hello, brave world!!', 'latin1')

/** Uses all four BPS actions: SourceRead, TargetRead, SourceCopy (with an offset) and TargetCopy (with an offset). */
const BODY_ALL_ACTIONS = [
  ...bpsAction(0, 7), // "Hello, " from the source
  ...bpsAction(1, 6), ...ascii('brave '), // literal "brave "
  ...bpsAction(2, 5), ...signed(7), // "world" from source offset 7
  ...bpsAction(1, 1), ...ascii('!'), // literal "!"
  ...bpsAction(3, 1), ...signed(18) // one more "!" copied from the new file at offset 18
]

// ---- UPS ----

/** A UPS hunk: a relative offset, XOR bytes, and a zero that ends it. */
function upsHunk(relative: number, xor: number[]): number[] {
  return [...varint(relative), ...xor, 0]
}

function ups(source: Buffer, target: Buffer, hunks: number[], options: { inputCrc?: number; outputCrc?: number } = {}): Buffer {
  const head = [
    ...ascii('UPS1'),
    ...varint(source.length),
    ...varint(target.length),
    ...hunks,
    ...u32le(options.inputCrc ?? crcOf(source)),
    ...u32le(options.outputCrc ?? crcOf(target))
  ]
  return withPatchCrc(head)
}

/** Same as the BPS example: "Hello, world!" becomes "Hello, brave world!!" by XOR. */
const UPS_SOURCE = Buffer.from('ABCDEFGH', 'latin1')
const UPS_TARGET = Buffer.from('ABxDEFGHIJ', 'latin1')
const UPS_HUNKS = [
  ...upsHunk(2, [0x43 ^ 0x78]), // C -> x at position 2
  ...upsHunk(4, [0x49, 0x4a]) // I and J past the end of the source
]

describe('detectPatch', () => {
  it('knows each format by its first bytes, not its name', () => {
    expect(detectPatch(ips(ipsRecord(0, [1])))).toBe('ips')
    expect(detectPatch(bps(SOURCE, TARGET, BODY_ALL_ACTIONS))).toBe('bps')
    expect(detectPatch(ups(UPS_SOURCE, UPS_TARGET, UPS_HUNKS))).toBe('ups')
  })

  it('recognises xdelta and VCDIFF starts without reading them', () => {
    expect(detectPatch(Buffer.from([0xd6, 0xc3, 0xc4, 0x00, 0x00]))).toBe('xdelta')
    expect(detectPatch(Buffer.from('%XD1 and more', 'latin1'))).toBe('xdelta')
  })

  it('returns null for anything else, including short files', () => {
    expect(detectPatch(Buffer.from('not a patch at all', 'latin1'))).toBeNull()
    expect(detectPatch(Buffer.from('BP', 'latin1'))).toBeNull()
    expect(detectPatch(Buffer.alloc(0))).toBeNull()
  })

  it('refuses xdelta with a plain sentence', () => {
    expect(() => describePatch(Buffer.from([0xd6, 0xc3, 0xc4, 0x00, 0x00, 0x00, 0x00, 0x00]))).toThrow(
      'Xdelta patches are not supported yet.'
    )
  })
})

describe('IPS', () => {
  const source = Buffer.from('0123456789', 'latin1')

  it('writes records over the source and leaves the source alone', () => {
    const before = Buffer.from(source)
    const out = applyPatch(source, ips([...ipsRecord(2, ascii('ab')), ...ipsRecord(8, ascii('XYZ'))]))
    expect(out.toString('latin1')).toBe('01ab4567XYZ')
    expect(source.equals(before)).toBe(true)
  })

  it('repeats one byte with a run record', () => {
    const out = applyPatch(source, ips(ipsRun(1, 4, 0x2e)))
    expect(out.toString('latin1')).toBe('0....56789')
  })

  it('grows the file with zeros when a record writes past its end', () => {
    const out = applyPatch(source, ips(ipsRecord(12, ascii('Z'))))
    expect(out.length).toBe(13)
    expect(out[10]).toBe(0)
    expect(out[11]).toBe(0)
    expect(out[12]).toBe(0x5a)
  })

  it('cuts the file to the size given after EOF (the truncate extension)', () => {
    const out = applyPatch(source, ips(ipsRecord(0, ascii('AB')), 4))
    expect(out.toString('latin1')).toBe('AB23')
  })

  it('pads with zeros when the truncate size is bigger than the file', () => {
    const out = applyPatch(source, ips([], 12))
    expect(out.length).toBe(12)
    expect(out.subarray(10).equals(Buffer.alloc(2))).toBe(true)
  })

  it('drops writes that fall past a truncated end', () => {
    const out = applyPatch(source, ips(ipsRecord(8, ascii('WXYZ')), 10))
    expect(out.toString('latin1')).toBe('01234567WX')
  })

  it('reads an offset equal to the EOF marker as the end of the records', () => {
    const marker = Buffer.from([...ascii('PATCH'), ...ascii('EOF')])
    expect(applyPatch(source, marker).equals(source)).toBe(true)
  })

  it('says the match cannot be checked, because IPS has no checksum', () => {
    const info = describePatch(ips(ipsRecord(0, [1])))
    expect(info.label).toBe('IPS')
    expect(info.sourceCrc).toBeNull()
    expect(info.checkNote).toContain('cannot be checked')
  })

  it('refuses a patch that stops in the middle of a record', () => {
    const whole = ips(ipsRecord(0, ascii('abcdef')))
    expect(() => applyPatch(source, whole.subarray(0, whole.length - 8))).toThrow(PatchError)
  })

  it('refuses a patch with no EOF marker', () => {
    const noEof = Buffer.from([...ascii('PATCH'), ...ipsRecord(0, [1])])
    expect(() => applyPatch(source, noEof)).toThrow(PatchError)
  })

  it('refuses extra bytes after EOF that are not a truncate size', () => {
    expect(() => applyPatch(source, Buffer.from([...ips([]), 1, 2]))).toThrow('damaged')
  })

  it('refuses a result bigger than the limit before making it', () => {
    expect(() => applyPatch(source, ips(ipsRecord(20, [1])), 16)).toThrow(PatchError)
    expect(problemOf(() => applyPatch(source, ips([], 20), 16))).toBe('too-big')
  })
})

describe('BPS', () => {
  it('makes the target from the four kinds of action, with matching checksums', () => {
    const patch = bps(SOURCE, TARGET, BODY_ALL_ACTIONS)
    const info = describePatch(patch)
    expect(info.label).toBe('BPS')
    expect(info.sourceCrc).toBe(crcOf(SOURCE))
    expect(info.targetCrc).toBe(crcOf(TARGET))
    const out = applyPatch(SOURCE, patch)
    expect(out.toString('latin1')).toBe('Hello, brave world!!')
    expect(crcOf(out)).toBe(crcOf(TARGET))
    expect(SOURCE.toString('latin1')).toBe('Hello, world!')
  })

  it('refuses a game that is the wrong version, and says so plainly', () => {
    const patch = bps(SOURCE, TARGET, BODY_ALL_ACTIONS)
    const other = Buffer.from('Hello, World!', 'latin1')
    expect(() => applyPatch(other, patch)).toThrow('This patch is for a different version of this game, so no copy was made.')
    try {
      applyPatch(other, patch)
    } catch (error) {
      expect((error as PatchError).problem).toBe('mismatch')
    }
  })

  it('refuses a game of the wrong size even when the bytes start the same', () => {
    const patch = bps(SOURCE, TARGET, BODY_ALL_ACTIONS)
    expect(() => applyPatch(Buffer.from('Hello, world!!', 'latin1'), patch)).toThrow('different version')
  })

  it('refuses a patch whose own checksum is wrong, as damaged', () => {
    const patch = bps(SOURCE, TARGET, BODY_ALL_ACTIONS)
    patch.writeUInt8(patch.readUInt8(patch.length - 6) ^ 0x01, patch.length - 6)
    expect(() => describePatch(patch)).toThrow('damaged')
    expect(() => applyPatch(SOURCE, patch)).toThrow('damaged')
  })

  it('refuses a result that does not match the target checksum', () => {
    const patch = bps(SOURCE, TARGET, BODY_ALL_ACTIONS, { targetCrc: 0x12345678 })
    expect(() => applyPatch(SOURCE, patch)).toThrow('did not match its checksum')
  })

  it('refuses a target bigger than the limit before making it', () => {
    const patch = bps(SOURCE, TARGET, BODY_ALL_ACTIONS, { targetSize: MAX_OUTPUT_BYTES + 1 })
    expect(problemOf(() => describePatch(patch))).toBe('too-big')
    expect(problemOf(() => applyPatch(SOURCE, patch, 64))).toBe('too-big')
  })

  it('refuses a source copy that reads outside the source', () => {
    const body = [...bpsAction(2, 5), ...signed(9)] // would read source 9..14, but the source has 13 bytes
    const patch = bps(SOURCE, Buffer.alloc(5), body)
    expect(() => applyPatch(SOURCE, patch)).toThrow('damaged')
  })

  it('refuses a target copy that reads outside the new file', () => {
    const body = [...bpsAction(3, 3), ...signed(100)]
    const patch = bps(SOURCE, Buffer.alloc(3), body)
    expect(() => applyPatch(SOURCE, patch)).toThrow('damaged')
  })

  it('refuses a patch that makes fewer or more bytes than it declares', () => {
    const short = bps(SOURCE, TARGET, [...bpsAction(0, 7)])
    expect(() => applyPatch(SOURCE, short)).toThrow('damaged')
    const long = bps(SOURCE, Buffer.alloc(3), [...bpsAction(0, 7)], { targetSize: 3 })
    expect(() => applyPatch(SOURCE, long)).toThrow('damaged')
  })

  it('refuses a file too short to be a patch', () => {
    expect(() => describePatch(Buffer.from('BPS1', 'latin1'))).toThrow('damaged')
  })
})

describe('UPS', () => {
  it('applies XOR hunks, including bytes past the end of the source', () => {
    const patch = ups(UPS_SOURCE, UPS_TARGET, UPS_HUNKS)
    const info = describePatch(patch)
    expect(info.label).toBe('UPS')
    expect(info.targetSize).toBe(10)
    expect(applyPatch(UPS_SOURCE, patch).toString('latin1')).toBe('ABxDEFGHIJ')
  })

  it('refuses the wrong version', () => {
    const patch = ups(UPS_SOURCE, UPS_TARGET, UPS_HUNKS)
    expect(() => applyPatch(Buffer.from('ABCDEFGX', 'latin1'), patch)).toThrow('different version')
  })

  it('says so when the file already looks patched', () => {
    const patch = ups(UPS_SOURCE, UPS_TARGET, UPS_HUNKS)
    expect(() => applyPatch(UPS_TARGET, patch)).toThrow('already looks patched')
  })

  it('refuses a result that does not match its checksum', () => {
    const patch = ups(UPS_SOURCE, UPS_TARGET, UPS_HUNKS, { outputCrc: 0xdeadbeef })
    expect(() => applyPatch(UPS_SOURCE, patch)).toThrow('did not match its checksum')
  })

  it('refuses a hunk that writes past the new file with a non-zero byte', () => {
    const patch = ups(UPS_SOURCE, Buffer.alloc(8), [...upsHunk(9, [0x01])])
    expect(() => applyPatch(UPS_SOURCE, patch)).toThrow('damaged')
  })

  it('refuses a hunk that never ends', () => {
    // One hunk that runs into the footer with no zero byte to end it.
    const patch = withPatchCrc([...ascii('UPS1'), ...varint(8), ...varint(8), ...varint(0), 0x01, 0x01, ...u32le(crcOf(UPS_SOURCE.subarray(0, 8))), ...u32le(0)])
    expect(() => applyPatch(UPS_SOURCE, patch)).toThrow('damaged')
  })
})

describe('damaged input', () => {
  // Every byte of each valid patch is changed, one at a time, and in several ways. Each result must be either a
  // file of the right size or a PatchError. Nothing else may escape, and nothing may run on for ever.
  const cases: { name: string; source: Buffer; patch: Buffer }[] = [
    { name: 'IPS', source: SOURCE, patch: ips([...ipsRecord(1, ascii('ab')), ...ipsRun(9, 3, 0x7a)], 15) },
    { name: 'BPS', source: SOURCE, patch: bps(SOURCE, TARGET, BODY_ALL_ACTIONS) },
    { name: 'UPS', source: UPS_SOURCE, patch: ups(UPS_SOURCE, UPS_TARGET, UPS_HUNKS) }
  ]

  for (const { name, source, patch } of cases) {
    it(`never crashes or over-runs on a changed ${name} patch`, () => {
      let seed = 12345
      const random = () => {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff
        return seed
      }
      for (let i = 0; i < patch.length; i++) {
        for (const value of [0x00, 0xff, patch.readUInt8(i) ^ 0x5a, random() & 0xff]) {
          const changed = Buffer.from(patch)
          changed[i] = value
          // Patch checksums would stop most of these early, so also fix them up and try again.
          const fixed = name === 'IPS' ? changed : withPatchCrc([...changed.subarray(0, changed.length - 4)])
          for (const bytes of [changed, fixed]) {
            try {
              const out = applyPatch(source, bytes, 1024)
              expect(out.length).toBeLessThanOrEqual(1024)
            } catch (error) {
              expect(error).toBeInstanceOf(PatchError)
            }
          }
        }
      }
    })
  }

  it('never allocates or reads a file bigger than the limit', () => {
    // An RLE run at the very end of the 24-bit offset range: the result would be over 16 MB.
    const big = Buffer.from([...ascii('PATCH'), 0xff, 0xff, 0xff, 0, 0, 0xff, 0xff, 0x41, ...ascii('EOF')])
    expect(problemOf(() => applyPatch(SOURCE, big, 1024))).toBe('too-big')
  })
})

describe('sizes and damage', () => {
  const crc = (b: Uint8Array) => crc32(b) >>> 0
  const num = (value: number): number[] => {
    const out: number[] = []
    for (let n = value; ; ) {
      const x = n % 128
      n = Math.floor(n / 128)
      if (n === 0) return [...out, x | 0x80]
      out.push(x)
      n--
    }
  }
  const le = (n: number) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255]
  /** A UPS patch written the way the format describes it, over the longer of the two files. */
  function madeUps(from: Buffer, to: Buffer): Buffer {
    const body = [...Buffer.from('UPS1'), ...num(from.length), ...num(to.length)]
    const at = (b: Buffer, i: number) => (i < b.length ? b[i]! : 0)
    let last = 0
    for (let i = 0; i < Math.max(from.length, to.length); ) {
      if (at(from, i) === at(to, i)) {
        i++
        continue
      }
      body.push(...num(i - last))
      while (i < Math.max(from.length, to.length) && at(from, i) !== at(to, i)) body.push(at(from, i) ^ at(to, i++))
      body.push(0)
      last = ++i
    }
    const head = Buffer.from([...body, ...le(crc(from)), ...le(crc(to))])
    return Buffer.concat([head, Buffer.from(le(crc(head)))])
  }

  it('applies UPS patches that make a file shorter, longer, or leave its size alone', () => {
    const from = Buffer.from(Array.from({ length: 900 }, (_, i) => (i * 7 + 3) % 251))
    for (const size of [300, 899, 900, 1500]) {
      const to = Buffer.from(Array.from({ length: size }, (_, i) => (i % 5 === 0 ? 9 : (i * 7 + 3) % 251)))
      expect(applyPatch(from, madeUps(from, to)).equals(to)).toBe(true)
    }
  })

  it('only ever refuses plainly, whatever is wrong with a patch', () => {
    const from = Buffer.from(Array.from({ length: 400 }, (_, i) => i % 256))
    const before = Buffer.from(from)
    let seed = 12345
    const rand = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n
    for (let round = 0; round < 6000; round++) {
      const head = ['PATCH', 'BPS1', 'UPS1'][round % 3]!
      const body = Buffer.from(Array.from({ length: 1 + rand(60) }, () => rand(256)))
      let patch = Buffer.concat([Buffer.from(head), num(400).length && head !== 'PATCH' ? Buffer.from([...num(400), ...num(rand(900))]) : Buffer.alloc(0), body])
      // A valid checksum on the patch itself gets the damage past the first check and into the parser.
      if (head !== 'PATCH') {
        patch = Buffer.concat([patch, Buffer.from(le(crc(from))), Buffer.from(le(rand(2 ** 31)))])
        patch = Buffer.concat([patch, Buffer.from(le(crc(patch)))])
      }
      try {
        expect(applyPatch(from, patch, 1024 * 1024).length).toBeLessThanOrEqual(1024 * 1024)
      } catch (error) {
        expect(error).toBeInstanceOf(PatchError)
      }
    }
    expect(from.equals(before)).toBe(true)
  })
})
