import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { open, chown } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { afterAll, describe, expect, it } from 'vitest'
import { runComposedHelper } from '../src/core/flash/compose-helper'
import { prepareComposedFields, writeComposedJob } from '../src/core/flash/compose'
import { createJobFolder as makeFolder, jobPaths } from '../src/core/flash/job'
import type { HelperDeps } from '../src/core/flash/helper-run'
import type { DeviceHandle } from '../src/core/flash/write'
import type { Drive } from '../src/core/types'
import { makeSparse } from './sparse-file'

const MB = 1024 * 1024
const GAMES_START = 51200
const OLD_BYTES = (GAMES_START + 65536) * 512
const SYSTEM_BYTES = GAMES_START * 512
const NEW_BYTES = 1200 * MB
const WORK = mkdtempSync(join(tmpdir(), 'compose-helper-'))
// Every test has its own card files: a slow job that is still finishing can never touch the next test's card.
let turn = 0
let OLD = join(WORK, 'old.img')
let NEW = join(WORK, 'new.img')
afterAll(() => rmSync(WORK, { recursive: true, force: true }))

function oldCard(): Buffer {
  const b = Buffer.alloc(OLD_BYTES, 0x5c)
  for (let i = 0; i < 440; i++) b[i] = (i * 37 + 11) & 0xff
  b.fill(0, 446, 510)
  b[446 + 4] = 0x0c
  b[446 + 8] = 0x00; b[446 + 9] = 0x08 // start 2048
  b[446 + 12] = 0x00; b[446 + 13] = 0x40 // 16384 sectors
  b[446 + 0] = 0x80
  b[462 + 4] = 0x83
  b[462 + 8] = 0x00; b[462 + 9] = 0x48 // 18432
  b[462 + 12] = 0x00; b[462 + 13] = 0x80 // 32768
  b[478 + 4] = 0x07
  b[478 + 8] = GAMES_START & 0xff; b[478 + 9] = (GAMES_START >> 8) & 0xff; b[478 + 10] = GAMES_START >> 16
  b[478 + 12] = 0x00; b[478 + 13] = 0x00; b[478 + 14] = 0x01 // 65536 sectors
  for (let i = 512; i < SYSTEM_BYTES; i++) b[i] = (i * 131) & 0xff
  b[510] = 0x55
  b[511] = 0xaa
  return b
}

const drive = (over: Partial<Drive> = {}): Drive => ({ id: '/dev/sdb', name: 'Reader', size: NEW_BYTES, bus: 'usb', removable: true, system: false, partitions: [], ...over })

async function jobFor(over: Record<string, unknown> = {}) {
  writeFileSync(OLD, oldCard())
  writeFileSync(`${OLD}.json`, JSON.stringify({ format: 'rk3326-card-copy', version: 1, gaps: [] }))
  const fields = await prepareComposedFields({
    copyPath: OLD,
    copySize: OLD_BYTES,
    targetId: '/dev/sdb',
    targetName: 'Reader',
    expectedSize: NEW_BYTES,
    partitions: [],
    sourceCard: { id: '/dev/sdc', size: OLD_BYTES, partitions: [] },
    minCardBytes: 0,
    verify: true,
    serial: 0x0bad0001,
    token: 'd'.repeat(64),
    ...over
  })
  const folder = await makeFolder(WORK)
  if (typeof process.getuid === 'function' && process.getuid() === 0) await chown(folder, 65534, 65534)
  const path = await writeComposedJob(folder, fields, 'linux')
  return { path, folder, fields }
}

function freshNew(): void {
  turn++
  OLD = join(WORK, `old-${turn}.img`)
  NEW = join(WORK, `new-${turn}.img`)
  makeSparse(NEW, NEW_BYTES)
}

function deps(over: Partial<HelperDeps> = {}): Partial<HelperDeps> {
  const card = NEW
  return {
    platform: 'linux',
    flashingEnabled: true,
    listDrives: async () => [drive()],
    runner: async () => ({ stdout: '', stderr: '' }),
    openDevice: async (_id: string, purpose: 'write' | 'read'): Promise<DeviceHandle> =>
      (await open(card, purpose === 'write' ? 'r+' : 'r')) as unknown as DeviceHandle,
    pollMs: 5,
    ...over
  }
}

const resultOf = async (folder: string) => JSON.parse(readFileSync(jobPaths(folder).result, 'utf8')) as Record<string, unknown>

describe('the composed helper', () => {
  it('a good job: done, the first MB and the system part are on the card, and the result says what was left alone', async () => {
    freshNew()
    const { path, folder, fields } = await jobFor()
    expect(await runComposedHelper([path], deps())).toBe(0)
    const result = await resultOf(folder)
    expect(result).toMatchObject({ status: 'done', checked: true, token: fields.token })
    expect(result.leftAloneBytes as number).toBeGreaterThan(0)
    const card = readFileSync(NEW)
    expect(createHash('sha256').update(card.subarray(0, SYSTEM_BYTES)).digest('hex')).not.toBe(createHash('sha256').update(readFileSync(OLD).subarray(0, SYSTEM_BYTES)).digest('hex'))
    expect(card.subarray(MB, SYSTEM_BYTES).equals(readFileSync(OLD).subarray(MB, SYSTEM_BYTES))).toBe(true)
  }, 180_000)

  it('the card is the old card: refused before any change', async () => {
    freshNew()
    const before = createHash('sha256').update(readFileSync(NEW)).digest('hex')
    const { path, folder } = await jobFor({ sourceCard: { id: '/dev/sdc', size: NEW_BYTES, partitions: [] } })
    expect(await runComposedHelper([path], deps())).toBe(3)
    expect(await resultOf(folder)).toEqual({ token: 'd'.repeat(64), status: 'refused', reason: 'is-source-card' })
    expect(createHash('sha256').update(readFileSync(NEW)).digest('hex')).toBe(before)
  })

  it('the drive changed size since the person confirmed it: refused as changed', async () => {
    freshNew()
    const { path, folder } = await jobFor()
    expect(await runComposedHelper([path], deps({ listDrives: async () => [drive({ size: NEW_BYTES + MB })] }))).toBe(3)
    expect(await resultOf(folder)).toMatchObject({ status: 'refused', reason: 'changed' })
  })

  it('a job whose copy changed after the job was made: refused before the card is touched', async () => {
    freshNew()
    const { path, folder } = await jobFor()
    const h = await open(OLD, 'r+')
    await h.write(Buffer.from([0x42]), 0, 1, 3 * MB + 9)
    await h.close()
    expect(await runComposedHelper([path], deps())).toBe(4)
    expect(await resultOf(folder)).toMatchObject({ status: 'failed', outcome: { status: 'failed', reason: 'other', cardTouched: false } })
  })

  it('the flashing switch off: refused with not-allowed', async () => {
    freshNew()
    const { path } = await jobFor()
    expect(await runComposedHelper([path], deps({ flashingEnabled: false }))).toBe(3)
  })
})
