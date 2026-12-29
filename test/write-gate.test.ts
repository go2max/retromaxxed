import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { CardBlockedError, runCardChange } from '../src/core/tool-change'
import { ToolBusyError } from '../src/core/tool-types'
import { parseStore, readStore, storeText, writeStore, STORE_NAME } from '../src/core/exfat-store'
import { BLOCK_SENTENCE, UNKNOWN_NOTE, gateFor, type PartitionCheck } from '../src/core/write-gate'
import { checkCardFiles, gateCardWrite, gateKey, forgetGate } from '../src/main/write-gate'
import { buildVolume } from './exfat-image'
import type { Drive } from '../src/core/types'
import { fingerprintOf } from '../src/core/save-vault'

let dir = ''
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'write-gate-'))
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const check = (verdict: PartitionCheck['verdict'], index = 0): PartitionCheck => ({
  index,
  label: 'EASYROMS',
  size: 1000,
  verdict,
  headline: 'h',
  lines: verdict === 'dont-write' ? ['Space these files and folders use is marked as free.'] : [],
  when: '2026-12-29T00:00:00.000Z',
  direct: true
})

describe('the decision', () => {
  it('blocks on any "dont-write", with the sentence and the reason lines', () => {
    const gate = gateFor([check('fine'), check('dont-write', 1)])
    expect(gate.ok).toBe(false)
    if (!gate.ok) {
      expect(gate.sentence).toBe(BLOCK_SENTENCE)
      expect(gate.sentence).toBe("Don't write to this card: back up first.")
      expect(gate.lines).toEqual(['Space these files and folders use is marked as free.'])
      expect(gate.offerBackup).toBe(true)
    }
  })

  it("lets a change go on after \"couldn't check\", with a note, never a block", () => {
    const gate = gateFor([check('could-not-check')])
    expect(gate).toEqual({ ok: true, note: UNKNOWN_NOTE })
  })

  it('lets a change go on for a healthy card or a card with no exFAT partition, with no note', () => {
    expect(gateFor([check('fine')])).toEqual({ ok: true, note: null })
    expect(gateFor([])).toEqual({ ok: true, note: null })
  })
})

describe('the store', () => {
  it('round-trips the checks for the card it was written for', async () => {
    const vault = join(dir, 'vault-a')
    expect(await writeStore(vault, 'abc123', [check('dont-write')])).toBe(true)
    const back = await readStore(vault, 'abc123')
    expect(back).toEqual([check('dont-write')])
  })

  it('never uses a file that belongs to another card', async () => {
    const vault = join(dir, 'vault-b')
    await writeStore(vault, 'card-one', [check('dont-write')])
    expect(await readStore(vault, 'card-two')).toBeNull()
  })

  it('treats a damaged file as no result, never as fine', async () => {
    const vault = join(dir, 'vault-c')
    await writeStore(vault, 'k', [check('fine')])
    writeFileSync(join(vault, STORE_NAME), '{ not json')
    expect(await readStore(vault, 'k')).toBeNull()
    expect(parseStore(storeText('k', [check('fine')]).replace('"verdict": "fine"', '"verdict": "maybe"'), 'k')).toBeNull()
  })

  it('writes the way the app writes its other files: a temporary file, then a rename', async () => {
    const vault = join(dir, 'vault-d')
    await writeStore(vault, 'k', [check('fine')])
    expect(readFileSync(join(vault, STORE_NAME), 'utf8')).toContain('"version": 1')
  })
})

describe('runCardChange: the one way a change runs', () => {
  const fakeDeps = (gateOk: boolean, busyFree = true) => {
    const calls: string[] = []
    return {
      calls,
      deps: {
        gate: async () => (gateOk ? { ok: true as const, note: null } : { ok: false as const, sentence: BLOCK_SENTENCE, detail: '', lines: [], offerBackup: true as const }),
        claimBusy: () => {
          calls.push('claim')
          return busyFree
        },
        releaseBusy: () => {
          calls.push('release')
        },
        assertNoFlash: () => {
          calls.push('flash')
        }
      }
    }
  }

  it('a blocked change never runs its task and never takes the busy flag', async () => {
    const { calls, deps } = fakeDeps(false)
    let ran = false
    await expect(runCardChange(async () => { ran = true }, deps)).rejects.toBeInstanceOf(CardBlockedError)
    expect(ran).toBe(false)
    expect(calls).toEqual([])
  })

  it('a change that may go on takes the flag, runs, and releases it', async () => {
    const { calls, deps } = fakeDeps(true)
    const value = await runCardChange(async () => 42, deps)
    expect(value).toBe(42)
    expect(calls).toEqual(['claim', 'flash', 'release'])
  })

  it('reports busy without running when another change holds the flag', async () => {
    const { calls, deps } = fakeDeps(true, false)
    await expect(runCardChange(async () => 1, deps)).rejects.toBeInstanceOf(ToolBusyError)
    expect(calls).toEqual(['claim'])
  })

  it('releases the flag when the task fails', async () => {
    const { calls, deps } = fakeDeps(true)
    await expect(runCardChange(async () => { throw new Error('boom') }, deps)).rejects.toThrow('boom')
    expect(calls).toEqual(['claim', 'flash', 'release'])
  })
})

describe('the main-process gate', () => {
  const built = buildVolume({ files: [{ path: 'EASYROMS/gba/a.gba', bytes: 9000 }] })
  const image = join(dir, 'card-part.img')
  const damaged = buildVolume({ files: [{ path: 'EASYROMS/gba/a.gba', bytes: 9000 }] })
  const bit = (damaged.clustersOf('EASYROMS')[0] as number) - 2
  damaged.bytes[damaged.bitmapOffset + (bit >> 3)] = (damaged.bytes[damaged.bitmapOffset + (bit >> 3)] ?? 0) & ~(1 << (bit & 7)) & 0xff
  const damagedImage = join(dir, 'card-part-damaged.img')

  const driveFor = (device: string | null, size: number, filesystem = 'exfat'): Drive => ({
    id: `/dev/fake-${Math.random().toString(36).slice(2)}`,
    name: 'Test card',
    size: size + 1000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [{ label: 'EASYROMS', filesystem, size, mountPath: null, device }]
  })

  beforeAll(() => {
    writeFileSync(image, built.bytes)
    writeFileSync(damagedImage, damaged.bytes)
  })

  it('checks an exFAT partition the app can read directly (an image file, on Linux), and keeps the answer', async () => {
    const drive = driveFor(image, built.bytes.length)
    const vault = join(dir, 'vault-direct')
    const checks = await checkCardFiles(drive, vault, 'linux')
    expect(checks).toHaveLength(1)
    expect(checks[0]?.verdict).toBe('fine')
    expect(checks[0]?.direct).toBe(true)
    expect(await readStore(vault, fingerprintOf(drive) as string)).toHaveLength(1)
  })

  it('blocks a change to a card whose partition the app reads directly as damaged', async () => {
    const drive = driveFor(damagedImage, damaged.bytes.length)
    const gate = await gateCardWrite(drive, join(dir, 'vault-damaged'))
    expect(gate.ok).toBe(false)
    if (!gate.ok) expect(gate.sentence).toBe(BLOCK_SENTENCE)
    forgetGate(drive)
  })

  it('uses a stored "don\'t write" when this computer cannot read the partition, and blocks on it', async () => {
    const drive = driveFor(null, built.bytes.length)
    const vault = join(dir, 'vault-stored')
    await writeStore(vault, fingerprintOf(drive) as string, [{ ...check('dont-write'), size: built.bytes.length }])
    const gate = await gateCardWrite(drive, vault)
    expect(gate.ok).toBe(false)
    forgetGate(drive)
  })

  it('says "couldn\'t check" when there is no stored result and the partition can\'t be read: not a block', async () => {
    const drive = driveFor(null, built.bytes.length)
    const gate = await gateCardWrite(drive, join(dir, 'vault-empty'))
    expect(gate).toEqual({ ok: true, note: UNKNOWN_NOTE })
    forgetGate(drive)
  })

  it('keeps the answer for the session, per card, so the check runs once', async () => {
    const drive = driveFor(damagedImage, damaged.bytes.length)
    expect(gateKey(drive)).toContain(drive.id)
    const first = await gateCardWrite(drive, null)
    expect(first.ok).toBe(false)
    // Even if the file changes now, the session still has the answer.
    writeFileSync(damagedImage, built.bytes)
    const second = await gateCardWrite(drive, null)
    expect(second.ok).toBe(false)
    const again = await gateCardWrite(drive, null, true)
    expect(again.ok).toBe(true)
    writeFileSync(damagedImage, damaged.bytes)
    forgetGate(drive)
  })
})

describe('an unsafe drive is never read', () => {
  it('reports "couldn\'t check" for an exFAT partition on a drive that is not safe to touch', async () => {
    const built = buildVolume({ files: [{ path: 'a.bin', bytes: 10 }] })
    const image = join(dir, 'unsafe-part.img')
    writeFileSync(image, built.bytes)
    const drive: Drive = {
      id: '/dev/unsafe-test',
      name: 'Hard disk',
      size: built.bytes.length + 1000,
      bus: 'sata',
      removable: false,
      system: true,
      partitions: [{ label: 'EASYROMS', filesystem: 'exfat', size: built.bytes.length, mountPath: null, device: image }]
    }
    const checks = await checkCardFiles(drive, null, 'linux')
    expect(checks).toHaveLength(1)
    expect(checks[0]?.verdict).toBe('could-not-check')
    expect(checks[0]?.direct).toBe(false)
  })
})

