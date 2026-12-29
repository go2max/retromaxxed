import { describe, expect, it } from 'vitest'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as fsp from 'node:fs/promises'
import { checkCardHealth, HEALTH_MAX_FILES, judgeFile, nodeHealthSource, type HealthEntry, type HealthSource } from '../src/core/card-scan'

/** A made-up card with every fault the check knows, plus healthy files of each kind. Names are Windows-safe. */
async function madeCard(): Promise<string> {
  const root = await mkdtemp(`${tmpdir()}/card-health-`)
  await mkdir(`${root}/PortMaster/libs`, { recursive: true })
  await mkdir(`${root}/ports`, { recursive: true })
  await mkdir(`${root}/roms/psx`, { recursive: true })
  await mkdir(`${root}/roms/ports`, { recursive: true })
  const squash = Buffer.alloc(200)
  Buffer.from('hsqs').copy(squash, 0)
  squash.writeBigUInt64LE(200n, 40)
  await writeFile(`${root}/PortMaster/libs/good.squashfs`, squash)
  const cut = Buffer.from(squash)
  cut.writeBigUInt64LE(9000n, 40)
  await writeFile(`${root}/PortMaster/libs/cut.squashfs`, cut)
  await writeFile(`${root}/PortMaster/libs/nohead.squashfs`, Buffer.alloc(200, 0x37))
  await writeFile(`${root}/ports/zeros.sh`, Buffer.alloc(120, 0))
  await writeFile(`${root}/ports/good.sh`, '#!/bin/sh\necho hello\n')
  await writeFile(`${root}/ports/empty.sh`, '')
  const zip = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(20), Buffer.from([0x50, 0x4b, 0x05, 0x06]), Buffer.alloc(18)])
  await writeFile(`${root}/roms/psx/fine.zip`, zip)
  await writeFile(`${root}/roms/psx/noend.zip`, Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(300, 0x11)]))
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(30), Buffer.from('IEND'), Buffer.from([0xae, 0x42, 0x60, 0x82])])
  await writeFile(`${root}/roms/psx/box.png`, png)
  await writeFile(`${root}/roms/psx/early.png`, Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 0x22)]))
  await writeFile(`${root}/roms/psx/fine.jpg`, Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(40), Buffer.from([0xff, 0xd9])]))
  await writeFile(`${root}/roms/psx/wrong.jpg`, Buffer.alloc(40, 0x41))
  await writeFile(`${root}/roms/psx/odd.chd`, Buffer.from('not a chd file at all'))
  await writeFile(`${root}/roms/psx/game.bin`, Buffer.alloc(64, 0x5a))
  return root
}

describe('card scan (real files)', () => {
  it('lists each damaged file, cut-off ones first, and says nothing about healthy ones', async () => {
    const root = await madeCard()
    try {
      const result = await checkCardHealth(nodeHealthSource(fsp), root)
      const damaged = result.findings.filter((f) => f.severity === 'damaged').map((f) => f.path)
      expect(damaged).toEqual([
        'PortMaster/libs/cut.squashfs',
        'roms/psx/early.png',
        'roms/psx/noend.zip',
        'PortMaster/libs/nohead.squashfs',
        'ports/zeros.sh',
        'roms/psx/odd.chd',
        'roms/psx/wrong.jpg'
      ])
      expect(result.findings.find((f) => f.path === 'ports/empty.sh')?.severity).toBe('worth-a-look')
      expect(result.findings.some((f) => /good|fine|box|game/.test(f.path))).toBe(false)
      expect(result.findings.every((f) => f.path.indexOf('\\') < 0)).toBe(true)
      expect(result.couldNotRead).toEqual([])
      expect(result.checked).toBe(14)
      expect(result.many).toBe(true)
      expect(result.stopped).toBe(false)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('marks a file it could not read as couldn\'t read, never as fine', async () => {
    const root = await madeCard()
    try {
      const real = nodeHealthSource(fsp)
      const source: HealthSource = {
        list: real.list,
        read: async (path, offset, length) => {
          if (path.endsWith('fine.zip')) throw new Error('I/O error')
          return real.read(path, offset, length)
        }
      }
      const result = await checkCardHealth(source, root)
      expect(result.couldNotRead).toEqual(['roms/psx/fine.zip'])
      expect(result.findings.some((f) => f.path === 'roms/psx/fine.zip')).toBe(false)
      expect(result.checked).toBe(14)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

/** An in-memory card: a folder tree with files of a given size and a healthy header. */
function memoryCard(count: number): HealthSource {
  const folders = new Map<string, HealthEntry[]>()
  const header = Buffer.alloc(16, 0x30)
  folders.set('/card', [{ name: 'games', kind: 'dir', size: 0 }])
  for (let i = 0; i < count; i += 1) {
    const dir = `/card/games/g${Math.floor(i / 500)}`
    if (!folders.has('/card/games')) folders.set('/card/games', [])
    if (!folders.has(dir)) {
      folders.set(dir, [])
      folders.get('/card/games')!.push({ name: `g${Math.floor(i / 500)}`, kind: 'dir', size: 0 })
    }
    folders.get(dir)!.push({ name: `file${i}.txt`, kind: 'file', size: header.length })
  }
  return {
    async list(dir) {
      const entries = folders.get(dir)
      if (!entries) throw new Error('not found')
      return entries
    },
    async read(_path, _offset, length) {
      return header.subarray(0, Math.min(length, header.length))
    }
  }
}

describe('card scan (40,000 files, made-up)', () => {
  it('gives no alarm on a healthy card with the file limit, and reports the limit it reached', async () => {
    const source = memoryCard(HEALTH_MAX_FILES + 50)
    const started = Date.now()
    const result = await checkCardHealth(source, '/card')
    const took = Date.now() - started
    expect(result.findings).toEqual([])
    expect(result.couldNotRead).toEqual([])
    expect(result.checked).toBe(HEALTH_MAX_FILES)
    expect(result.stopped).toBe(true)
    expect(result.stoppedBecause).toBe('file-limit')
    expect(result.many).toBe(false)
    // Written down for the work log: time taken for 40,000 made-up files is printed, not asserted.
    console.log(`card-health: ${result.checked} files in ${took} ms (in-memory source)`)
  }, 60_000)

  it('can be stopped, and says so', async () => {
    const source = memoryCard(5_000)
    const controller = new AbortController()
    controller.abort()
    const result = await checkCardHealth(source, '/card', { signal: controller.signal })
    expect(result.stopped).toBe(true)
    expect(result.stoppedBecause).toBe('cancelled')
    expect(result.checked).toBe(0)
  })

  it('reports progress in groups', async () => {
    const seen: number[] = []
    await checkCardHealth(memoryCard(450), '/card', { progress: (n) => seen.push(n), group: 200 })
    expect(seen).toEqual([200, 400, 450])
  })
})

describe('judgeFile', () => {
  it('leaves unknown kinds alone', async () => {
    const found = await judgeFile('notes.txt', 3, '/x/notes.txt', async () => Buffer.from('abc'))
    expect(found).toBeNull()
  })

  it('a short zip is damaged and says it was cut off', async () => {
    const found = await judgeFile('tiny.zip', 5, 'tiny.zip', async () => Buffer.alloc(5))
    expect(found?.severity).toBe('damaged')
    expect(found?.cutOff).toBe(true)
  })
})
