import { describe, expect, it } from 'vitest'
import { checkExfat, decodeUpcase, type ExfatCheck, type FindingKind } from '../src/core/exfat-check'
import { buildVolume, bytesSource, refreshBootChecksum, refreshSetChecksum } from './exfat-image'

const files = [
  { path: 'EASYROMS/gba/Game A.gba', bytes: 9000 },
  { path: 'EASYROMS/gba/Game B.gba', bytes: 4096 },
  { path: 'EASYROMS/nes/Mario.nes', bytes: 40_000 },
  { path: 'readme.txt', bytes: 10 }
]

const kinds = (r: ExfatCheck): FindingKind[] => r.findings.map((f) => f.kind)
const finding = (r: ExfatCheck, kind: FindingKind) => r.findings.find((f) => f.kind === kind)

describe('healthy volumes', () => {
  it('reports no problems for a volume built correctly', async () => {
    const built = buildVolume({ files, folders: ['EASYROMS/empty'] })
    const r = await checkExfat(bytesSource(built.bytes))
    expect(r.stop).toBeNull()
    expect(r.verdict).toBe('fine')
    expect(r.headline).toBe('No problems found in how this card keeps its files.')
    expect(r.findings).toEqual([])
    expect(r.files).toBe(4)
    expect(r.folders).toBe(4)
  })

  it('decodes a compressed up-case table', () => {
    const raw = new Uint8Array([0x61, 0x00, 0xff, 0xff, 0x00, 0x00])
    const map = decodeUpcase(raw)
    expect(map[0x61]).toBe(0x61) // the first value is a plain mapping, not an identity run
    expect(map[0x1234]).toBe(0x1234)
  })

  it('reads the up-case table for capitals: a name equal apart from case is a duplicate', async () => {
    const built = buildVolume({ files: [{ path: 'roms/Mario.nes', bytes: 10 }, { path: 'roms/MARIO.nes', bytes: 10 }] })
    const r = await checkExfat(bytesSource(built.bytes))
    expect(kinds(r)).toContain('duplicate-name')
    expect(r.verdict).toBe('dont-write')
  })

  it('shows nothing for an untouched volume after a copy of its bytes', async () => {
    const built = buildVolume({ files })
    const copy = built.bytes.slice()
    const r = await checkExfat(bytesSource(copy))
    expect(r.verdict).toBe('fine')
  })
})

describe('damage', () => {
  it('finds a folder whose used clusters are marked free: the most serious case', async () => {
    const built = buildVolume({ files })
    const folderCluster = built.clustersOf('EASYROMS')[0] as number
    const bit = folderCluster - 2
    built.bytes[built.bitmapOffset + (bit >> 3)] = (built.bytes[built.bitmapOffset + (bit >> 3)] ?? 0) & ~(1 << (bit & 7)) & 0xff
    const r = await checkExfat(bytesSource(built.bytes))
    expect(r.verdict).toBe("dont-write")
    expect(r.headline).toBe("Don't write to this card: back up first.")
    const f = finding(r, 'free-but-used')
    expect(f).toBeDefined()
    expect(f?.paths).toContain('EASYROMS')
    expect(r.lines.join(' ')).toContain('Your handheld may refuse to save on this card.')
  })

  it('finds two files that share a cluster', async () => {
    const built = buildVolume({ files })
    const a = built.clustersOf('EASYROMS/gba/Game A.gba')[0] as number
    const entryB = built.entryOf('EASYROMS/gba/Game B.gba')
    // Point B's first cluster at A's, then fix the checksum so only the sharing is wrong.
    new DataView(built.bytes.buffer).setUint32(entryB + 32 + 20, a, true)
    refreshSetChecksum(built.bytes, entryB)
    const r = await checkExfat(bytesSource(built.bytes))
    expect(kinds(r)).toContain('cross-linked')
    expect(r.verdict).toBe('dont-write')
    expect(finding(r, 'cross-linked')?.paths).toEqual(expect.arrayContaining(['EASYROMS/gba/Game A.gba', 'EASYROMS/gba/Game B.gba']))
  })

  it('finds a wrong entry checksum', async () => {
    const built = buildVolume({ files })
    const entry = built.entryOf('readme.txt')
    built.bytes[entry + 32 + 8] = (built.bytes[entry + 32 + 8] ?? 0) ^ 0x01 // a valid length byte changed
    const r = await checkExfat(bytesSource(built.bytes))
    expect(kinds(r)).toContain('entry-checksum')
    expect(r.verdict).toBe('dont-write')
  })

  it('finds a chain that loops', async () => {
    const built = buildVolume({ files: [{ path: 'big.bin', bytes: 3 * 4096 }] })
    const clusters = built.clustersOf('big.bin')
    const last = clusters[clusters.length - 1] as number
    new DataView(built.bytes.buffer, built.fatOffset).setUint32(last * 4, clusters[0] as number, true)
    const r = await checkExfat(bytesSource(built.bytes))
    expect(kinds(r)).toContain('loop')
    expect(r.verdict).toBe('dont-write')
  })

  it('finds a chain that ends early', async () => {
    const built = buildVolume({ files: [{ path: 'big.bin', bytes: 3 * 4096 }] })
    const clusters = built.clustersOf('big.bin')
    new DataView(built.bytes.buffer, built.fatOffset).setUint32((clusters[0] as number) * 4, 0xffffffff, true)
    const r = await checkExfat(bytesSource(built.bytes))
    expect(kinds(r)).toContain('chain-short')
    expect(r.verdict).toBe('dont-write')
  })

  it('finds a chain that leaves the partition', async () => {
    const built = buildVolume({ files: [{ path: 'big.bin', bytes: 2 * 4096 }] })
    const clusters = built.clustersOf('big.bin')
    new DataView(built.bytes.buffer, built.fatOffset).setUint32((clusters[0] as number) * 4, 0x0fffff00, true)
    const r = await checkExfat(bytesSource(built.bytes))
    expect(kinds(r)).toContain('leaves-partition')
    expect(r.verdict).toBe('dont-write')
  })

  it('finds two names that are the same apart from capitals in one folder', async () => {
    const built = buildVolume({ files: [{ path: 'd/Zelda.gba', bytes: 1 }, { path: 'd/zelda.gba', bytes: 1 }] })
    const r = await checkExfat(bytesSource(built.bytes))
    expect(finding(r, 'duplicate-name')?.paths).toContain('d/zelda.gba')
  })

  it('finds the dirty flag, which alone is a note and not a reason to stop writing', async () => {
    const built = buildVolume({ files })
    new DataView(built.bytes.buffer).setUint16(106, 0x0002, true)
    refreshBootChecksum(built.bytes)
    const r = await checkExfat(bytesSource(built.bytes))
    expect(r.dirty).toBe(true)
    expect(kinds(r)).toContain('dirty')
    expect(r.verdict).toBe('fine')
  })

  it('notes used clusters that nobody owns, without blocking', async () => {
    const built = buildVolume({ files })
    const free = (built.clustersOf('readme.txt')[0] as number) + 40
    const bit = free - 2
    built.bytes[built.bitmapOffset + (bit >> 3)] = (built.bytes[built.bitmapOffset + (bit >> 3)] ?? 0) | (1 << (bit & 7))
    const r = await checkExfat(bytesSource(built.bytes))
    expect(kinds(r)).toContain('unowned-used')
    expect(r.verdict).toBe('fine')
  })
})

describe('what it will not say', () => {
  it('says "not exFAT" for a FAT32 or empty partition', async () => {
    const bytes = new Uint8Array(1024 * 1024)
    const r = await checkExfat(bytesSource(bytes))
    expect(r.stop).toBe('not-exfat')
    expect(r.verdict).toBe('could-not-check')
  })

  it('says could-not-check, never fine, when the read fails in the middle', async () => {
    const built = buildVolume({ files })
    const bad = bytesSource(built.bytes)
    const failing = {
      size: bad.size,
      async read(offset: number, length: number) {
        if (offset >= built.heapOffset) throw new Error('disk error')
        return bad.read(offset, length)
      }
    }
    const r = await checkExfat(failing)
    expect(r.verdict).toBe('could-not-check')
    expect(r.stop).toBe('unreadable')
  })

  it('stops when asked, and says so', async () => {
    const built = buildVolume({ files })
    const controller = new AbortController()
    controller.abort()
    const r = await checkExfat(bytesSource(built.bytes), { signal: controller.signal })
    expect(r.verdict).toBe('could-not-check')
    expect(r.stop).toBe('cancelled')
  })
})

describe('NoFatChain files', () => {
  it('is fine when the run is intact, and is checked by its length', async () => {
    const built = buildVolume({ files: [{ path: 'run.bin', bytes: 3 * 4096, noFatChain: true }] })
    const r = await checkExfat(bytesSource(built.bytes))
    expect(r.verdict).toBe('fine')
  })

  it('finds a run that leaves the partition', async () => {
    const built = buildVolume({ files: [{ path: 'run.bin', bytes: 3 * 4096, noFatChain: true }] })
    const entry = built.entryOf('run.bin')
    // Stream extension: FirstCluster is at 20 bytes in, DataLength at 24. Push the start past the card.
    new DataView(built.bytes.buffer).setUint32(entry + 32 + 20, 0x0fffff00, true)
    refreshSetChecksum(built.bytes, entry)
    const r = await checkExfat(bytesSource(built.bytes))
    expect(kinds(r)).toContain('leaves-partition')
    expect(r.verdict).toBe('dont-write')
  })
})

describe('limits and progress', () => {
  it('handles a folder of 40,000 files: no alarm, and the time is printed', async () => {
    const many: { path: string; bytes: number }[] = []
    for (let i = 0; i < 40_000; i++) many.push({ path: `EASYROMS/gba/Game ${i}.gba`, bytes: 0 })
    const built = buildVolume({ files: many })
    const started = Date.now()
    const r = await checkExfat(bytesSource(built.bytes))
    const ms = Date.now() - started
    console.log(`40,000 files: ${ms} ms, verdict ${r.verdict}, files ${r.files}`)
    expect(r.verdict).toBe('fine')
    expect(r.files).toBe(40_000)
  }, 120_000)

  it('stops after 100,000 files and says it could not check everything', async () => {
    const many: { path: string; bytes: number }[] = []
    for (let i = 0; i < 100_001; i++) many.push({ path: `f/${i}`, bytes: 0 })
    const built = buildVolume({ files: many })
    const r = await checkExfat(bytesSource(built.bytes))
    expect(r.stop).toBe('limit')
    expect(r.verdict).toBe('could-not-check')
    expect(r.headline).toBe("Couldn't check this card.")
  }, 120_000)

  it('reports progress, and a throwing progress callback does not stop the check', async () => {
    const built = buildVolume({ files: [{ path: 'a.bin', bytes: 4096 * 40 }] })
    const seen: number[] = []
    const r = await checkExfat(bytesSource(built.bytes), {
      progress: (done) => {
        seen.push(done)
        throw new Error('broken callback')
      }
    })
    expect(r.verdict).toBe('fine')
    expect(seen.length).toBeGreaterThan(0)
  })
})

describe('looking does not change the card', () => {
  it('leaves every byte the same after a check of a damaged card', async () => {
    const built = buildVolume({ files })
    const bit = (built.clustersOf('EASYROMS')[0] ?? 2) - 2
    built.bytes[built.bitmapOffset + (bit >> 3)] = 0
    const before = built.bytes.slice()
    const r = await checkExfat(bytesSource(built.bytes))
    expect(r.verdict).toBe('dont-write')
    expect(built.bytes).toEqual(before)
  })
})
