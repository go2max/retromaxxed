import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { undoChange } from '../src/core/changes'
import { planToolsFromCopy, applyToolCopyPlan, type ToolCopyReport } from '../src/core/tools-from-copy'
import type { Drive } from '../src/core/types'
import { buildVolume } from './exfat-image'
import { put } from './saves-helpers'

/* Tools put back from a whole-card copy (issue #386). The copy is a made-up exFAT partition (test/exfat-image.ts). */

const HELPER = 'RK3326 Studio.sh'
const HELPER_GOOD = Buffer.from('#!/bin/sh\n# the helper\necho "studio"\n'.repeat(40))
const CARD_BYTES = 32_000_000_000
const BOOT_BYTES = 64 * 1024 * 1024
const sha = (data: Uint8Array | Buffer) => createHash('sha256').update(data).digest('hex')

let root: string
let games: string
let boot: string
let copyFile: string
let gamesBytes: number

/** The card as the app sees it: a games part (EASYROMS, the copy's size) and a BOOT part. */
function cardNow(): Drive {
  return {
    id: 'test-card',
    name: 'Tools test card',
    size: CARD_BYTES,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [
      { label: 'EASYROMS', filesystem: 'exFAT', size: gamesBytes, mountPath: games },
      { label: 'BOOT', filesystem: 'FAT32', size: BOOT_BYTES, mountPath: boot }
    ]
  }
}

/** A copy record the way the copy tool writes one (the card's layout, the file's size and checksum, its gaps). */
async function writeRecord(file: string, over: Record<string, unknown> = {}): Promise<void> {
  const bytes = (await readFile(file)).length
  const record = {
    format: 'rk3326-card-copy',
    version: 1,
    file: file.slice(file.lastIndexOf('/') + 1),
    bytes,
    sha256: sha(await readFile(file)),
    date: '2026-12-01',
    card: {
      bytes: CARD_BYTES,
      partitions: [
        { filesystem: 'exFAT', size: gamesBytes },
        { filesystem: 'FAT32', size: BOOT_BYTES }
      ]
    },
    status: 'complete',
    gaps: [],
    note: 'test',
    ...over
  }
  await writeFile(`${file}.json`, JSON.stringify(record))
}

/** Builds a games copy whose tools folder holds the given helper (or none). */
async function makeCopy(helper: Buffer | null, name = 'card-copy.img'): Promise<string> {
  const files = [{ path: 'gba/Zelda.gba', bytes: 1000 }]
  const built = buildVolume({ files: helper === null ? files : [...files, { path: `tools/${HELPER}`, bytes: helper.length }] })
  const file = join(root, name)
  // buildVolume fills files with a pattern; the helper's real bytes are written over its first cluster.
  await writeFile(file, helper === null ? built.bytes : withHelper(built, helper))
  gamesBytes = (await readFile(file)).length
  await writeRecord(file)
  return file
}

/** The copy's helper: the bytes of the helper file, put where buildVolume placed them. */
function withHelper(built: ReturnType<typeof buildVolume>, helper: Buffer): Uint8Array {
  const bytes = new Uint8Array(built.bytes)
  const cluster = built.clustersOf(`tools/${HELPER}`)[0]!
  bytes.set(helper, built.offsetOfCluster(cluster))
  return bytes
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-tools-copy-'))
  games = join(root, 'EASYROMS')
  boot = join(root, 'BOOT')
  await mkdir(join(games, 'gba'), { recursive: true })
  await mkdir(join(games, 'tools'), { recursive: true })
  await mkdir(join(games, 'rk3326-studio'), { recursive: true })
  await mkdir(boot, { recursive: true })
  await put(games, 'gba/Zelda.gba', 'rom')
  await put(boot, 'screen-a.dtb', 'dtb')
  await put(boot, 'boot.ini', 'setenv x 1\n')
  gamesBytes = 0
  copyFile = await makeCopy(HELPER_GOOD)
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

async function reportOf(file = copyFile, drive: Drive = cardNow()): Promise<ToolCopyReport> {
  const outcome = await planToolsFromCopy(drive, file)
  if (outcome.status !== 'report') throw new Error(`expected a report, got: ${outcome.reason}`)
  return outcome.report
}

describe('tools from a whole-card copy: what is offered', () => {
  it('offers to put back a missing tool from the copy, applies it, and Undo removes it again', async () => {
    const report = await reportOf()
    expect(report.offers.map((o) => [o.name, o.action])).toEqual([[HELPER, 'add']])
    expect(report.planId).not.toBeNull()
    const outcome = await applyToolCopyPlan(cardNow(), report.planId!)
    expect(outcome.status).toBe('done')
    expect(await readFile(join(games, 'tools', HELPER))).toEqual(HELPER_GOOD)
    const changeId = (outcome as { changeId: string }).changeId
    expect((await undoChange(cardNow(), changeId)).status).toBe('done')
    await expect(readFile(join(games, 'tools', HELPER))).rejects.toThrow()
  })

  it('offers to replace an empty (cut-off) tool, and Undo gives back the same empty file', async () => {
    await put(games, `tools/${HELPER}`, '')
    const report = await reportOf()
    expect(report.offers.map((o) => [o.name, o.action])).toEqual([[HELPER, 'replace']])
    const outcome = await applyToolCopyPlan(cardNow(), report.planId!)
    expect(outcome.status).toBe('done')
    expect(await readFile(join(games, 'tools', HELPER))).toEqual(HELPER_GOOD)
    await undoChange(cardNow(), (outcome as { changeId: string }).changeId)
    expect((await readFile(join(games, 'tools', HELPER))).length).toBe(0)
  })

  it('offers to replace a tool that is shorter than the copy and starts the same way', async () => {
    await put(games, `tools/${HELPER}`, HELPER_GOOD.subarray(0, 100))
    const report = await reportOf()
    expect(report.offers.map((o) => [o.name, o.action])).toEqual([[HELPER, 'replace']])
  })

  it('names a changed tool and never offers it: it may be the person\'s own change', async () => {
    await put(games, `tools/${HELPER}`, '#!/bin/sh\necho my own version\n')
    const past = new Date(Date.now() + 60_000)
    await utimes(join(games, 'tools', HELPER), past, past)
    const report = await reportOf()
    expect(report.offers).toEqual([])
    expect(report.planId).toBeNull()
    expect(report.changed.map((c) => c.name)).toEqual([HELPER])
    expect(report.changed[0]!.why).toContain('may be your own change')
    expect(await readFile(join(games, 'tools', HELPER), 'utf8')).toBe('#!/bin/sh\necho my own version\n')
  })

  it('gives no offer when the card already has the tool the same as the copy', async () => {
    await put(games, `tools/${HELPER}`, HELPER_GOOD)
    const report = await reportOf()
    expect(report.offers).toEqual([])
    expect(report.changed).toEqual([])
  })

  it('never offers a file when the copy is an unfinished copy (no record, or a size that does not match)', async () => {
    const noRecord = join(root, 'no-record.img')
    await writeFile(noRecord, (await readFile(copyFile)))
    const outcome = await planToolsFromCopy(cardNow(), noRecord)
    expect(outcome.status).toBe('refused')
    await writeRecord(copyFile, { bytes: 12 })
    const second = await planToolsFromCopy(cardNow(), copyFile)
    expect(second.status).toBe('refused')
  })

  it('never offers from a copy made from another card (its record holds another layout)', async () => {
    await writeRecord(copyFile, { card: { bytes: 16_000_000_000, partitions: [{ filesystem: 'exFAT', size: gamesBytes }, { filesystem: 'FAT32', size: BOOT_BYTES }] } })
    const outcome = await planToolsFromCopy(cardNow(), copyFile)
    expect(outcome.status).toBe('refused')
    if (outcome.status === 'refused') expect(outcome.reason).toContain('volume ids')
  })

  it('never offers a file from a copy with a gap in it (the gap may hold the tool)', async () => {
    await writeRecord(copyFile, { status: 'with gaps', gaps: [{ offset: gamesBytes - 4096, length: 512 }] })
    const report = await reportOf()
    expect(report.offers).toEqual([])
    expect(report.planId).toBeNull()
    expect(report.notes.join(' ')).toContain('unreadable spot')
    expect(report.named.map((n) => n.name)).toEqual([HELPER])
  })

  it('names a tool whose copy has no tools folder entry, and offers nothing', async () => {
    const other = await makeCopy(null, 'no-tools.img')
    const report = await reportOf(other)
    expect(report.offers).toEqual([])
    expect(report.named.map((n) => n.name)).toEqual([HELPER])
  })

  it('refuses to put back when the card changed after the preview', async () => {
    await rm(join(games, 'tools', HELPER), { force: true })
    const report = await reportOf()
    const changed: Drive = { ...cardNow(), partitions: cardNow().partitions.map((p) => ({ ...p, size: (p.size ?? 0) + 4096 })) }
    const outcome = await applyToolCopyPlan(changed, report.planId!)
    expect(outcome.status).toBe('refused')
    await expect(readFile(join(games, 'tools', HELPER))).rejects.toThrow()
  })

  it('refuses when the card file changed after the preview (never over a newer file)', async () => {
    await put(games, `tools/${HELPER}`, '')
    const report = await reportOf()
    await writeFile(join(games, 'tools', HELPER), '#!/bin/sh\nnewer\n')
    const outcome = await applyToolCopyPlan(cardNow(), report.planId!)
    expect(outcome.status).toBe('failed')
    expect(await readFile(join(games, 'tools', HELPER), 'utf8')).toBe('#!/bin/sh\nnewer\n')
  })
})
