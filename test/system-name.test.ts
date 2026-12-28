import { describe, expect, it } from 'vitest'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { scanBoot } from '../src/core/scan'
import {
  KNOWN_SYSTEMS,
  identifyKnownSystem,
  readKnownSystems,
  systemNameLine,
  type CardSignals,
  type KnownSystem
} from '../src/core/system-name'

const BLANK: CardSignals = { labels: [], startUpFiles: [], hasStartUpPartition: false }

const TABLE: KnownSystem[] = [
  { id: 'a', name: 'Alpha', markers: [{ kind: 'label', value: 'ALPHA', source: 'https://example.com/a' }] },
  { id: 'b', name: 'Beta', markers: [{ kind: 'file', value: 'beta.bin', source: 'https://example.com/b' }] },
  {
    id: 'c',
    name: 'Gamma',
    markers: [
      { kind: 'label', value: 'GAMMA', source: 'https://example.com/c' },
      { kind: 'file', value: 'gamma.ini', source: 'https://example.com/c' }
    ]
  }
]

describe('marker table', () => {
  it('has a public https source for every marker', () => {
    expect(KNOWN_SYSTEMS.length).toBeGreaterThan(0)
    for (const system of KNOWN_SYSTEMS) {
      for (const marker of system.markers) expect(marker.source).toMatch(/^https:\/\/github\.com\//)
    }
  })

  it('skips systems and markers with no source, a bad link or a bad kind', () => {
    const systems = readKnownSystems({
      systems: [
        { id: 'x', name: 'No source', markers: [{ kind: 'label', value: 'X' }] },
        { id: 'y', name: 'Plain http', markers: [{ kind: 'label', value: 'Y', source: 'http://example.com' }] },
        { id: 'z', name: 'Bad kind', markers: [{ kind: 'folder', value: 'Z', source: 'https://example.com' }] },
        { id: 'w', name: 'Kept', markers: [{ kind: 'label', value: 'W', source: 'https://example.com' }] },
        { name: 'No id', markers: [] }
      ]
    })
    expect(systems.map((s) => s.id)).toEqual(['w'])
  })

  it('reads nothing from a damaged file', () => {
    expect(readKnownSystems(null)).toEqual([])
    expect(readKnownSystems({ systems: 'nope' })).toEqual([])
  })
})

describe('identifyKnownSystem', () => {
  it('names a system from one label: most likely, never certain', () => {
    const result = identifyKnownSystem({ labels: ['alpha'], startUpFiles: [], hasStartUpPartition: true }, TABLE)
    expect(result.status).toBe('most-likely')
    expect(result.system).toBe('Alpha')
    expect(systemNameLine(result)).toBe('Most likely Alpha')
  })

  it('matches file names whatever their case', () => {
    const result = identifyKnownSystem({ labels: [], startUpFiles: ['BETA.BIN'], hasStartUpPartition: true }, TABLE)
    expect(result.system).toBe('Beta')
  })

  it('is certain only when every marker for a system is on the card', () => {
    const result = identifyKnownSystem(
      { labels: ['GAMMA'], startUpFiles: ['gamma.ini'], hasStartUpPartition: true },
      TABLE
    )
    expect(result.status).toBe('certain')
    expect(systemNameLine(result)).toBe('Certain: Gamma')
  })

  it("says can't tell between two systems", () => {
    const result = identifyKnownSystem(
      { labels: ['ALPHA'], startUpFiles: ['beta.bin'], hasStartUpPartition: true },
      TABLE
    )
    expect(result.status).toBe('cant-tell')
    expect(result.candidates).toEqual(['Alpha', 'Beta'])
    expect(systemNameLine(result)).toBe("Can't tell between Alpha and Beta")
  })

  it("says couldn't tell when the start-up partition exists but can't be read and nothing else matches", () => {
    const result = identifyKnownSystem({ labels: [null], startUpFiles: null, hasStartUpPartition: true }, TABLE)
    expect(result.status).toBe('couldnt-tell')
    expect(result.system).toBeNull()
  })

  it("still names a system from a label when the start-up partition can't be read", () => {
    const result = identifyKnownSystem({ labels: ['ALPHA'], startUpFiles: null, hasStartUpPartition: true }, TABLE)
    expect(result.status).toBe('most-likely')
  })

  it('says unknown on a blank card with no start-up partition', () => {
    const result = identifyKnownSystem({ ...BLANK, labels: ['DATA'] }, TABLE)
    expect(result.status).toBe('unknown')
    expect(systemNameLine(result)).toBe('Unknown')
  })

  it('says unknown, not couldn\'t tell, when there is no start-up partition to check', () => {
    const result = identifyKnownSystem({ labels: ['EASYROMS'], startUpFiles: null, hasStartUpPartition: false }, TABLE)
    expect(result.status).toBe('unknown')
  })

  it('uses only our own marker names in its reasons', () => {
    const result = identifyKnownSystem(
      { labels: ['ALPHA'], startUpFiles: ['<script>.ini'], hasStartUpPartition: true },
      TABLE
    )
    expect(result.evidence.join(' ')).not.toContain('<script>')
  })

  it('uses the real table without errors on a blank card', () => {
    expect(identifyKnownSystem(BLANK).status).toBe('unknown')
  })
})

describe('looking at a card', () => {
  it('reads the start-up files and changes nothing on the card', async () => {
    const root = await mkdtemp(join(tmpdir(), 'sysname-'))
    try {
      const boot = join(root, 'boot')
      await mkdir(boot)
      await writeFile(join(boot, 'SELECT MODEL.bat'), 'echo hi')
      await writeFile(join(boot, 'boot.ini'), 'setenv x 1')
      const before = await snapshot(root)
      const { files } = await scanBoot(boot)
      const result = identifyKnownSystem({ labels: ['BOOT'], startUpFiles: files, hasStartUpPartition: true }, KNOWN_SYSTEMS)
      expect(result.system).toBe('dArkOSRE')
      expect(await snapshot(root)).toEqual(before)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

async function snapshot(dir: string): Promise<string[]> {
  const out: string[] = []
  for (const name of (await readdir(dir)).sort()) {
    const path = join(dir, name)
    const info = await readFile(path).then(
      (bytes) => createHash('sha256').update(bytes).digest('hex'),
      () => 'dir'
    )
    out.push(`${name}:${info}`)
    if (info === 'dir') out.push(...(await snapshot(path)).map((s) => `${name}/${s}`))
  }
  return out
}
