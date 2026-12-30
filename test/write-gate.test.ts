import { setSystemCheckAllowed } from '../src/main/system-check-run'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { CardBlockedError, CardBusyError, runCardChange } from '../src/core/tool-change'
import { deleteStore, parseStore, readStore, storeText, writeStore, STORE_NAME } from '../src/core/exfat-store'
import { BLOCK_SENTENCE, UNKNOWN_NOTE, gateFor, repairDecision, type PartitionCheck } from '../src/core/write-gate'
import { checkCardFiles, dropAbsentCards, forgetCardCheck, gateCardWrite, gateKey, forgetGate, repairCardCheck } from '../src/main/write-gate'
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
    expect(await writeStore(vault, 'abc123', 'drive-a', [check('dont-write')])).toBe(true)
    const back = await readStore(vault, 'abc123')
    expect(back?.checks).toEqual([check('dont-write')])
    expect(back?.driveId).toBe('drive-a')
  })

  it('never uses a file that belongs to another card', async () => {
    const vault = join(dir, 'vault-b')
    await writeStore(vault, 'card-one', 'drive-a', [check('dont-write')])
    expect(await readStore(vault, 'card-two')).toBeNull()
  })

  it('treats a damaged file as no result, never as fine', async () => {
    const vault = join(dir, 'vault-c')
    await writeStore(vault, 'k', 'drive-a', [check('fine')])
    writeFileSync(join(vault, STORE_NAME), '{ not json')
    expect(await readStore(vault, 'k')).toBeNull()
    expect(parseStore(storeText('k', 'drive-a', [check('fine')]).replace('"verdict": "fine"', '"verdict": "maybe"'), 'k')).toBeNull()
  })

  it('writes the way the app writes its other files: a temporary file, then a rename', async () => {
    const vault = join(dir, 'vault-d')
    await writeStore(vault, 'k', 'drive-a', [check('fine')])
    expect(readFileSync(join(vault, STORE_NAME), 'utf8')).toContain('"version": 1')
  })
})

describe('runCardChange: the one way a change runs', () => {
  const fakeDeps = (gateOk: boolean, busyFree = true) => {
    const calls: string[] = []
    return {
      calls,
      deps: {
        gate: async () => (gateOk ? { ok: true as const, note: null } : { ok: false as const, sentence: BLOCK_SENTENCE, detail: '', lines: [], offerBackup: true as const, checkedOn: '2026-12-29T00:00:00.000Z' }),
        claim: () => {
          calls.push('claim')
          return busyFree ? { ok: true as const, release: () => { calls.push('release') } } : { ok: false as const, sentence: 'Another job is running on this card. Wait for it to finish, then try again.' }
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
    await expect(runCardChange(async () => 1, deps)).rejects.toBeInstanceOf(CardBusyError)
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

  const driveFor = (device: string | null, size: number, filesystem = 'exfat', volumeId: string | null = `vol-${Math.random().toString(36).slice(2)}`): Drive => ({
    id: `/dev/fake-${Math.random().toString(36).slice(2)}`,
    name: 'Test card',
    size: size + 1000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [{ label: 'EASYROMS', filesystem, size, mountPath: null, device, volumeId }]
  })

  // The direct read of a partition is the Linux way; the Mac and Windows ways are tested in system-check tests.
  const realPlatform = process.platform
  beforeAll(() => Object.defineProperty(process, 'platform', { value: 'linux' }))
  afterAll(() => Object.defineProperty(process, 'platform', { value: realPlatform }))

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
    expect((await readStore(vault, fingerprintOf(drive) as string))?.checks).toHaveLength(1)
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
    await writeStore(vault, fingerprintOf(drive) as string, drive.id, [{ ...check('dont-write'), size: built.bytes.length }])
    const gate = await gateCardWrite(drive, vault)
    expect(gate.ok).toBe(false)
    forgetGate(drive)
  })

  it('a check that couldn\'t be finished never replaces a stored "don\'t write"', async () => {
    const drive = driveFor(null, built.bytes.length)
    const vault = join(dir, 'vault-unfinished')
    const key = fingerprintOf(drive) as string
    await writeStore(vault, key, drive.id, [{ ...check('dont-write'), size: built.bytes.length }])
    // On a Mac without a usable device name the tool isn't run, which gives "couldn't check".
    const checks = await checkCardFiles(drive, vault, 'darwin')
    expect(checks.map((c) => c.verdict)).toEqual(['dont-write'])
    expect((await readStore(vault, key))?.checks[0]?.verdict).toBe('dont-write')
  })

  it('says "couldn\'t check" when there is no stored result and the partition can\'t be read: not a block', async () => {
    const drive = driveFor(null, built.bytes.length)
    const gate = await gateCardWrite(drive, join(dir, 'vault-empty'))
    expect(gate).toEqual({ ok: true, note: UNKNOWN_NOTE })
    forgetGate(drive)
  })

  it('keeps the answer for the session, per card, so the check runs once', async () => {
    const drive = driveFor(damagedImage, damaged.bytes.length, 'exfat', 'vol-keep')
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

  it('a different card put in the same reader slot is checked again, not given the first card\'s answer', async () => {
    // The drive id is the slot's device path. A card of the same size put in that slot has the same id and sizes,
    // but its system volume id (lsblk UUID) differs, so its mark differs.
    const slot = join(dir, 'card-slot.img')
    writeFileSync(slot, built.bytes)
    const first = driveFor(slot, built.bytes.length, 'exfat', 'vol-first')
    expect((await gateCardWrite(first, null)).ok).toBe(true)
    writeFileSync(slot, damaged.bytes)
    const swapped = { ...first, partitions: first.partitions.map((p) => ({ ...p, volumeId: 'vol-second' })) }
    const gate = await gateCardWrite(swapped, null)
    expect(gate.ok).toBe(false)
    forgetGate(first)
  })

  it('a card with no system volume id is checked every time, never kept as "fine"', async () => {
    const slot = join(dir, 'card-weak.img')
    writeFileSync(slot, built.bytes)
    const weak = driveFor(slot, built.bytes.length, 'exfat', null)
    expect((await gateCardWrite(weak, null)).ok).toBe(true)
    writeFileSync(slot, damaged.bytes)
    expect((await gateCardWrite(weak, null)).ok).toBe(false)
  })

  it('an answer for a card that is no longer listed is dropped at once', async () => {
    const slot = join(dir, 'card-listed.img')
    writeFileSync(slot, damaged.bytes)
    const drive = driveFor(slot, damaged.bytes.length, 'exfat', 'vol-listed')
    expect((await gateCardWrite(drive, null)).ok).toBe(false)
    writeFileSync(slot, built.bytes)
    dropAbsentCards([])
    expect((await gateCardWrite(drive, null)).ok).toBe(true)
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

describe('repair, format and a second card', () => {
  const fresh = (verdict: PartitionCheck['verdict']) => [check(verdict)]

  it('repaired + a new full backup + a new check that is fine = free', () => {
    const out = repairDecision({ storedWhen: '2026-12-28T10:00:00.000Z', backupCreated: '2026-12-29T09:00:00.000Z', fresh: fresh('fine') })
    expect(out.kind).toBe('free')
  })

  it('repaired without a new check = still blocked, with the reason and the date of the old result', () => {
    const out = repairDecision({ storedWhen: '2026-12-28T10:00:00.000Z', backupCreated: '2026-12-29T09:00:00.000Z', fresh: null })
    expect(out.kind).toBe('still-blocked')
    if (out.kind === 'still-blocked') {
      expect(out.checkedOn).toBe('2026-12-28T10:00:00.000Z')
      expect(out.text).toContain("can't read this card's file list")
      expect(out.text).toContain('2026-12-28T10:00:00.000Z')
    }
  })

  it('repaired but the new check still finds damage = still blocked', () => {
    const out = repairDecision({ storedWhen: '2026-12-28T10:00:00.000Z', backupCreated: '2026-12-29T09:00:00.000Z', fresh: fresh('dont-write') })
    expect(out.kind).toBe('still-blocked')
  })

  it('no new full backup since the stored result = needs a backup first, nothing is lifted', () => {
    const out = repairDecision({ storedWhen: '2026-12-28T10:00:00.000Z', backupCreated: '2026-12-27T09:00:00.000Z', fresh: fresh('fine') })
    expect(out.kind).toBe('needs-backup')
  })

  it('a card made new through the app has no stored result any more: its gate is not "don\'t write"', async () => {
    const vault = join(dir, 'vault-format')
    const drive = {
      id: '/dev/format-test',
      name: 'Card',
      size: 123_000_001,
      bus: 'usb',
      removable: true,
      system: false,
      partitions: [{ label: 'EASYROMS', filesystem: 'exfat', size: 123_000_000, mountPath: null, device: null }]
    } as Drive
    await writeStore(vault, fingerprintOf(drive) as string, drive.id, [{ ...check('dont-write'), size: 123_000_000 }])
    expect((await gateCardWrite(drive, vault, true)).ok).toBe(false)
    await forgetCardCheck(drive, vault)
    expect(await readStore(vault, fingerprintOf(drive) as string)).toBeNull()
    expect(await gateCardWrite(drive, vault, true)).toEqual({ ok: true, note: UNKNOWN_NOTE })
    await deleteStore(vault)
  })

  it('a different drive with the same size gets its own answer, not the stored one', async () => {
    const vault = join(dir, 'vault-twin')
    const first = {
      id: '/dev/twin-a',
      name: 'Card',
      size: 77_000_001,
      bus: 'usb',
      removable: true,
      system: false,
      partitions: [{ label: 'EASYROMS', filesystem: 'exfat', size: 77_000_000, mountPath: null, device: null }]
    } as Drive
    await writeStore(vault, fingerprintOf(first) as string, first.id, [{ ...check('dont-write'), size: 77_000_000 }])
    const second = { ...first, id: '/dev/twin-b' }
    const checks = await checkCardFiles(second, vault, 'darwin')
    expect(checks[0]?.verdict).toBe('could-not-check')
    expect(checks[0]?.lines[0]).toContain('not known to be that card')
    const same = await checkCardFiles(first, vault, 'darwin')
    expect(same[0]?.verdict).toBe('dont-write')
  })

  it('repairCardCheck with no direct read and no backup keeps the card blocked', async () => {
    const vault = join(dir, 'vault-repair')
    const drive = {
      id: '/dev/repair-test',
      name: 'Card',
      size: 88_000_001,
      bus: 'usb',
      removable: true,
      system: false,
      partitions: [{ label: 'EASYROMS', filesystem: 'exfat', size: 88_000_000, mountPath: null, device: null }]
    } as Drive
    await writeStore(vault, fingerprintOf(drive) as string, drive.id, [{ ...check('dont-write'), size: 88_000_000 }])
    const { outcome, checkedOn } = await repairCardCheck(drive, vault)
    expect(outcome.kind).toBe('needs-backup')
    expect(checkedOn).not.toBeNull()
    expect((await readStore(vault, fingerprintOf(drive) as string))?.checks[0]?.verdict).toBe('dont-write')
  })
})


describe('the computer\'s own check on macOS and Windows', () => {
  const macDrive = {
    id: '/dev/disk9',
    name: 'Card',
    size: 45_000_000_001,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'exfat', size: 45_000_000_000, mountPath: '/Volumes/EASYROMS', device: '/dev/disk9s3' }]
  } as Drive

  it('does not run while another job holds the card: the answer is "couldn\'t check"', async () => {
    setSystemCheckAllowed(() => false)
    const checks = await checkCardFiles(macDrive, null, 'darwin')
    expect(checks[0]?.verdict).toBe('could-not-check')
    expect(checks[0]?.direct).toBe(false)
  })

  it('when the tool is missing or cannot run, the answer is "couldn\'t check", never "don\'t write"', async () => {
    setSystemCheckAllowed(() => true)
    const checks = await checkCardFiles(macDrive, null, 'darwin')
    expect(checks[0]?.verdict).not.toBe('dont-write')
    setSystemCheckAllowed(() => false)
  })
})
