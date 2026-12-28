import { mkdtemp, rm, stat, truncate, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { collect, createBackup, listBackups, readBackupIdentity } from '../src/core/backup'
import {
  compareWithBackup,
  lastCheckOutput,
  readRecord,
  repairGate,
  repairSteps,
  RECORD_NAME,
  saveCheck,
  sizeText,
  type Compare,
  type Gate
} from '../src/core/card-repair'
import { fingerprintOf } from '../src/core/save-vault'
import { makeSampleCard } from '../src/core/sample'
import type { Drive } from '../src/core/types'

// The timeline: a backup made at minute m is stamped T0 + m; errors found at minute m likewise.
const T0 = new Date(2026, 0, 2, 10, 0, 0)
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000)

let root: string
let cardFolder: string
let vault: string
let record: string
let card: Drive
const signal = () => new AbortController().signal

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-repair-'))
  cardFolder = join(root, 'card')
  vault = join(root, 'vault')
  record = join(vault, RECORD_NAME)
  card = await makeSampleCard(cardFolder)
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(T0)
})

afterEach(async () => {
  vi.useRealTimers()
  await rm(root, { recursive: true, force: true })
})

const fp = () => fingerprintOf(card)!

async function errorsAt(minutes: number) {
  const saved = await saveCheck(record, fp(), { answer: 'errors-found', output: 'checker output', when: at(minutes) })
  expect(saved).toBe(true)
}

/** Makes a backup at minute m. `drive` lets a test make another card's backup. */
async function backupAt(minutes: number, drive: Drive = card): Promise<string> {
  vi.setSystemTime(at(minutes))
  const outcome = await createBackup(drive, vault)
  expect(outcome.status === 'complete' || outcome.status === 'incomplete').toBe(true)
  return (outcome as { name: string }).name
}

/** Errors at minute 60, then a good backup at minute 120. The gate is open after this. */
async function openGate(): Promise<string> {
  await errorsAt(60)
  return backupAt(120)
}

function expectOpen(gate: Gate): asserts gate is Extract<Gate, { open: true }> {
  if (!gate.open) throw new Error(`gate should be open: ${gate.reason}`)
}

describe('record of errors', () => {
  it('reads a missing file as an empty record', async () => {
    expect(await readRecord(record)).toEqual({ ok: true, cards: {} })
  })

  it('treats a broken file as unreadable, not as empty', async () => {
    await writeFile(join(root, 'bad.json'), '{"version": 1, "cards": ', 'utf8')
    expect(await readRecord(join(root, 'bad.json'))).toEqual({ ok: false })
  })

  it('keeps the time errors were found when a later check is clean', async () => {
    await errorsAt(60)
    await saveCheck(record, fp(), { answer: 'no-errors', output: '', when: at(90) })
    const read = await readRecord(record)
    expect(read.ok && read.cards[fp()]?.foundAt).toBe(at(60).toISOString())
  })

  it('moves the time on when errors come back', async () => {
    await errorsAt(60)
    await errorsAt(180)
    const read = await readRecord(record)
    expect(read.ok && read.cards[fp()]?.foundAt).toBe(at(180).toISOString())
  })

  it('reports a save that could not be written, instead of pretending', async () => {
    // A file where the folder should be: the record can't be created inside it.
    await writeFile(join(root, 'not-a-folder'), 'x', 'utf8')
    const saved = await saveCheck(join(root, 'not-a-folder', 'record.json'), fp(), { answer: 'errors-found', output: '', when: at(1) })
    expect(saved).toBe(false)
  })

  it('keeps the last check output for the help bundle, for this card only', async () => {
    await saveCheck(record, fp(), { answer: 'errors-found', output: 'Errors found in FAT.', when: at(1) })
    expect(await lastCheckOutput(card, vault)).toBe('Errors found in FAT.')
    expect(await lastCheckOutput({ ...card, size: (card.size ?? 0) + 1 }, vault)).toBeNull()
  })

  it('keeps the record out of the backup list, which only counts zip files', async () => {
    await errorsAt(60)
    expect(await listBackups(vault)).toEqual([])
  })
})

describe('backup gate', () => {
  it('is closed while no errors are recorded', async () => {
    await backupAt(0)
    const gate = await repairGate(card, vault, record)
    expect(gate).toMatchObject({ open: false, reason: expect.stringContaining('No errors are recorded') })
  })

  it('stays closed after a healthy check, with no repair to do', async () => {
    await saveCheck(record, fp(), { answer: 'no-errors', output: '', when: at(60) })
    await backupAt(120)
    const gate = await repairGate(card, vault, record)
    expect(gate.open).toBe(false)
  })

  it('is closed by a backup made before the errors were found (an older backup)', async () => {
    await backupAt(0)
    await errorsAt(60)
    const gate = await repairGate(card, vault, record)
    expect(gate).toMatchObject({ open: false, reason: expect.stringContaining('No backup of this card was made after') })
  })

  it('opens for a good backup of this card made after the errors were found', async () => {
    await backupAt(0)
    const name = await openGate()
    const gate = await repairGate(card, vault, record)
    expectOpen(gate)
    expect(gate.backup.name).toBe(name)
    expect(gate.foundAt).toBe(at(60).toISOString())
  })

  it('closes again when errors come back after a repair, until a newer backup exists', async () => {
    await openGate()
    await errorsAt(180)
    expect((await repairGate(card, vault, record)).open).toBe(false)
    const name = await backupAt(240)
    const gate = await repairGate(card, vault, record)
    expectOpen(gate)
    expect(gate.backup.name).toBe(name)
  })

  it("does not count another card's backup, even one made after the errors", async () => {
    await errorsAt(60)
    const other: Drive = { ...card, size: (card.size ?? 0) + 1 }
    await backupAt(120, other)
    const gate = await repairGate(card, vault, record)
    expect(gate).toMatchObject({ open: false, reason: expect.stringContaining('No backup of this card') })
  })

  it('does not open for a backup that fails its check', async () => {
    await errorsAt(60)
    const name = await backupAt(120)
    await truncate(join(vault, name), 200)
    const gate = await repairGate(card, vault, record)
    expect(gate.open).toBe(false)
  })

  it('stays closed, and says so, when the record cannot be read', async () => {
    await openGate()
    await writeFile(record, '{"version": 1, "cards": ', 'utf8')
    const gate = await repairGate(card, vault, record)
    expect(gate).toMatchObject({ open: false, reason: expect.stringContaining("couldn't be read") })
  })

  it('closes when the card has no sizes to match a backup against', async () => {
    await openGate()
    const gate = await repairGate({ ...card, size: null }, vault, record)
    expect(gate.open).toBe(false)
  })
})

describe('compare with the backup', () => {
  it('reports nothing missing, changed or new for an unchanged card, and only reads it', async () => {
    await openGate()
    const before = await collect(card)
    const result = await comparison()
    expect(result.status).toBe('done')
    if (result.status !== 'done') throw new Error(`expected a comparison: ${JSON.stringify(result)}`)
    expect(result.missing.count + result.changed.count + result.added.count + result.unreadable.count).toBe(0)
    expect(result.matched).toBeGreaterThan(0)
    // Reading changed nothing on the card.
    const after = await collect(card)
    expect(after.items.map((i) => i.zipPath)).toEqual(before.items.map((i) => i.zipPath))
  })

  it('tells missing, changed and new files apart by content', async () => {
    await openGate()
    const items = (await collect(card)).items.filter((i) => i.kind === 'boot')
    expect(items.length).toBeGreaterThanOrEqual(2)
    const [changed, missing] = items as [(typeof items)[number], (typeof items)[number]]
    // Same size, different bytes: only the hash can tell.
    await writeFile(changed.abs, Buffer.alloc(changed.size, 'Z'))
    await unlink(missing.abs)
    await writeFile(join(cardFolder, 'BOOT', 'new-note.txt'), 'added after the backup')

    const result = await comparison()
    expect(result.status).toBe('done')
    if (result.status !== 'done') throw new Error(`expected a comparison: ${JSON.stringify(result)}`)
    expect(result.changed.paths).toEqual([changed.zipPath])
    expect(result.missing.paths).toEqual([missing.zipPath])
    expect(result.added.paths).toEqual(['boot/new-note.txt'])
    const backupFiles = (await readBackupIdentity(vault, await gateName()))!.files.length
    expect(result.matched).toBe(backupFiles - 2)
  })

  it('uses "/" in every path, never a backslash', async () => {
    await openGate()
    await writeFile(join(cardFolder, 'BOOT', 'extra.txt'), 'x')
    const result = await comparison()
    expect(result.status).toBe('done')
    if (result.status !== 'done') throw new Error(`expected a comparison: ${JSON.stringify(result)}`)
    const all = [...result.missing.paths, ...result.changed.paths, ...result.added.paths, ...result.unreadable.paths]
    expect(all).toContain('boot/extra.txt')
    for (const path of all) expect(path).not.toMatch(/\\/)
  })

  it('refuses when a card partition the backup needs is not on this computer, rather than calling its files missing', async () => {
    await openGate()
    const gate = await repairGate(card, vault, record)
    expectOpen(gate)
    const noBoot: Drive = {
      ...card,
      partitions: card.partitions.map((p) => (p.label === 'BOOT' ? { ...p, mountPath: null } : p))
    }
    const result = await compareWithBackup(noBoot, vault, gate.backup.name, signal())
    expect(result).toMatchObject({ status: 'refused', reason: expect.stringContaining('start-up partition') })
  })

  it('refuses when the card is gone, as a failure, never as a result with nothing wrong', async () => {
    await openGate()
    const gate = await repairGate(card, vault, record)
    expectOpen(gate)
    await rm(cardFolder, { recursive: true, force: true })
    const result = await compareWithBackup(card, vault, gate.backup.name, signal())
    expect(result).toMatchObject({ status: 'refused', reason: expect.stringContaining("couldn't be read") })
  })

  it('refuses a backup of another card', async () => {
    await openGate()
    const gate = await repairGate(card, vault, record)
    expectOpen(gate)
    const other: Drive = { ...card, size: (card.size ?? 0) + 1 }
    const result = await compareWithBackup(other, vault, gate.backup.name, signal())
    expect(result).toMatchObject({ status: 'refused', reason: expect.stringContaining('another card') })
  })

  it('says when games are not part of the comparison', async () => {
    await openGate()
    const result = await comparison()
    if (result.status !== 'done') throw new Error('expected a comparison')
    expect(result.notes.join(' ')).toContain('Games')
  })

  it('stops with a refusal when the person stops it', async () => {
    await openGate()
    const gate = await repairGate(card, vault, record)
    expectOpen(gate)
    const stopped = new AbortController()
    stopped.abort()
    const result = await compareWithBackup(card, vault, gate.backup.name, stopped.signal)
    expect(result).toMatchObject({ status: 'refused' })
  })
})

describe('steps for this computer', () => {
  it('names the partition by its label and size, and never guesses a device', () => {
    const steps = repairSteps('linux', { label: 'EASYROMS', filesystem: 'exFAT', size: 55_000_000_000 })
    const text = steps.map((s) => s.text).join(' ')
    expect(text).toContain('labelled "EASYROMS", 55.0 GB')
    const commands = steps.map((s) => s.command ?? '').join(' ')
    expect(commands).toContain('fsck.exfat -r /dev/<NAME>')
    expect(commands).not.toMatch(/\/dev\/(sd|mmc|nvme|vd)/)
    expect(commands).not.toMatch(/-[ayp]\b/)
  })

  it('uses fsck.fat for FAT32 on Linux', () => {
    const steps = repairSteps('linux', { label: 'BOOT', filesystem: 'FAT32', size: 117_000_000 })
    expect(steps.some((s) => s.command === 'sudo fsck.fat -r /dev/<NAME>')).toBe(true)
  })

  it('says to unmount the card before repairing it on Linux', () => {
    const text = repairSteps('linux', { label: 'BOOT', filesystem: 'FAT32', size: 117_000_000 })[0]!.text
    expect(text).toMatch(/Eject|unmount|Don't repair a card that is mounted/)
  })

  it('gives Windows steps through the drive\'s own Tools tab, with a warning about Format', () => {
    const steps = repairSteps('win32', { label: 'EASYROMS', filesystem: 'exFAT', size: 55_000_000_000 })
    const text = steps.map((s) => s.text).join(' ')
    expect(text).toContain('Tools tab')
    expect(text).toContain('Never choose Format')
    expect(steps.some((s) => s.command)).toBe(false)
  })

  it('gives a Mac its Disk Utility steps', () => {
    const text = repairSteps('darwin', { label: 'EASYROMS', filesystem: 'exFAT', size: 55_000_000_000 })
      .map((s) => s.text)
      .join(' ')
    expect(text).toContain('Disk Utility')
    expect(text).toContain('First Aid')
  })

  it('names a partition with no label as having no name', () => {
    const text = repairSteps('win32', { label: null, filesystem: 'FAT32', size: 117_000_000 }).map((s) => s.text).join(' ')
    expect(text).toContain('with no name')
  })

  it('gives no steps for a system it does not know', () => {
    expect(repairSteps('freebsd' as NodeJS.Platform, { label: 'BOOT', filesystem: 'FAT32', size: 1 })).toEqual([])
  })

  it('writes sizes in plain words', () => {
    expect(sizeText(null)).toBe('size unknown')
    expect(sizeText(55_000_000_000)).toBe('55.0 GB')
    expect(sizeText(117_000_000)).toBe('117 MB')
  })
})

it('does not change the card folder it has only read', async () => {
  await openGate()
  const boot = join(cardFolder, 'BOOT')
  const before = await stat(boot)
  await comparison()
  expect((await stat(boot)).mtimeMs).toBe(before.mtimeMs)
})

async function comparison(): Promise<Compare> {
  const gate = await repairGate(card, vault, record)
  expectOpen(gate)
  return compareWithBackup(card, vault, gate.backup.name, signal())
}

/** The name of the open gate's backup. */
async function gateName(): Promise<string> {
  const gate = await repairGate(card, vault, record)
  expectOpen(gate)
  return gate.backup.name
}
