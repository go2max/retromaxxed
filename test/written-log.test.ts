import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { checkAgainLog, cardKeyOf, flushWrittenLog, partitionFor } from '../src/core/written-log'
import { takeWrittenNotes, writeVerified } from '../src/core/verified-write'
import { viewOf } from '../src/main/tools/check-again'
import type { Drive, Partition } from '../src/core/types'

// Issue #356: "What was written last" and "Check again". The card is a folder here; partitions are named by their
// sizes, and the log lives in its own folder, as it does on the computer.

let base: string
let card: string
let logFolder: string

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'studio-written-log-'))
  card = join(base, 'card')
  logFolder = join(base, 'logs')
  await mkdir(cardPath('gba'), { recursive: true })
  await mkdir(logFolder, { recursive: true })
  takeWrittenNotes()
})

afterEach(async () => {
  await rm(base, { recursive: true, force: true })
})

/** A path on the card, built with "/" (card paths never use path.join). */
function cardPath(rel: string): string {
  return `${card}/EASYROMS/${rel}`
}

function driveFor(mount: string, sizes = [1000, 2000]): Drive {
  const partitions: Partition[] = [
    { label: 'EASYROMS', filesystem: 'vfat', size: sizes[0]!, mountPath: mount },
    { label: 'BOOT', filesystem: 'vfat', size: sizes[1]!, mountPath: `${base}/boot` }
  ]
  return { id: 'disk-anything', name: 'Reader', size: 4000, bus: 'usb', removable: true, system: false, partitions }
}

describe('cardKeyOf', () => {
  it('is the same for the same partition sizes whatever the drive id is', () => {
    const a = { ...driveFor(`${card}/EASYROMS`), id: '/dev/sdb' }
    const b = { ...driveFor(`${card}/EASYROMS`), id: '\\\\.\\PHYSICALDRIVE2' }
    expect(cardKeyOf(a)).toBe(cardKeyOf(b))
    expect(cardKeyOf(driveFor(`${card}/EASYROMS`, [1000, 2001]))).not.toBe(cardKeyOf(a))
  })

  it('is null when a partition size is unknown', () => {
    const drive = driveFor(`${card}/EASYROMS`)
    drive.partitions[0]!.size = null
    expect(cardKeyOf(drive)).toBeNull()
  })
})

describe('partitionFor', () => {
  it('finds the partition by its folder and gives a "/" name, even for a Windows-style path', () => {
    const drive = driveFor('D:\\')
    expect(partitionFor(drive, 'D:\\EASYROMS\\gba\\x.gba')).toEqual({ partition: drive.partitions[0], name: 'EASYROMS/gba/x.gba' })
    expect(partitionFor(drive, 'E:\\nowhere.txt')).toBeNull()
  })
})

describe('flushWrittenLog and checkAgainLog', () => {
  it('logs what was written, and says it matches when the card is unchanged', async () => {
    const drive = driveFor(`${card}/EASYROMS`)
    await writeVerified({ path: cardPath('gba/' + 'Game A.gba'), data: Buffer.from('rom bytes') })
    await writeVerified({ path: cardPath('gba/' + 'Game A.txt'), data: Buffer.from('notes') })
    expect(await flushWrittenLog(drive, logFolder)).toBe(2)

    const result = await checkAgainLog(drive, logFolder)
    expect(result.logged).toBe(2)
    expect(result.same).toBe(2)
    expect(result.lines).toEqual([])
    expect(viewOf(result).sentences[1]).toBe('Every file matches what was written.')
  })

  it('keeps the log in a folder the app has not made yet, and the check then finds the copy', async () => {
    const drive = driveFor(`${card}/EASYROMS`)
    const fresh = join(base, 'written-logs-not-made-yet')
    await writeVerified({ path: cardPath('gba/' + 'Game A.gba'), data: Buffer.from('rom bytes') })
    expect(await flushWrittenLog(drive, fresh)).toBe(1)
    const result = await checkAgainLog(drive, fresh)
    expect(result.logged).toBe(1)
    expect(result.same).toBe(1)
  })

  it('names a changed file, a missing file and a file that cannot be read in plain words', async () => {
    const drive = driveFor(`${card}/EASYROMS`)
    const a = cardPath('gba/' + 'a.txt')
    const b = cardPath('gba/' + 'b.txt')
    await writeVerified({ path: a, data: Buffer.from('first') })
    await writeVerified({ path: b, data: Buffer.from('second') })
    await flushWrittenLog(drive, logFolder)

    await writeFile(a, 'FIRST')
    await rm(b)
    const result = await checkAgainLog(drive, logFolder)
    const byName = Object.fromEntries(result.lines.map((line) => [line.name, line.status]))
    expect(byName).toEqual({ 'gba/a.txt': 'different', 'gba/b.txt': 'missing' })
    const view = viewOf(result)
    expect(view.sentences[1]).toContain('2 files do not match')
    expect(view.lines.map((l) => l.name)).toEqual(['EASYROMS/gba/a.txt', 'EASYROMS/gba/b.txt'])
  })

  it('says a damaged log is damaged and says nothing about the card', async () => {
    const drive = driveFor(`${card}/EASYROMS`)
    await writeVerified({ path: cardPath('gba/' + 'x.txt'), data: Buffer.from('x') })
    await flushWrittenLog(drive, logFolder)
    const key = cardKeyOf(drive)!
    await writeFile(join(logFolder, `written-${key}.json`), '{ not json')
    const result = await checkAgainLog(drive, logFolder)
    expect(result.logDamaged).toBe(true)
    expect(viewOf(result).sentences[0]).toContain('damaged')
    expect(viewOf(result).lines).toEqual([])
  })

  it('says nothing has been written yet when there is no log', async () => {
    const result = await checkAgainLog(driveFor(`${card}/EASYROMS`), logFolder)
    expect(viewOf(result).sentences[0]).toContain('Nothing has been written')
  })

  it('keeps the newest entry for a file that was written twice', async () => {
    const drive = driveFor(`${card}/EASYROMS`)
    const path = cardPath('gba/' + 'twice.txt')
    await writeVerified({ path, data: Buffer.from('one') })
    await flushWrittenLog(drive, logFolder)
    await writeVerified({ path, data: Buffer.from('two two'), overwrite: true })
    await flushWrittenLog(drive, logFolder)
    const result = await checkAgainLog(drive, logFolder)
    expect(result.logged).toBe(1)
    expect(result.same).toBe(1)
  })

  it('a card of another size does not share a list with this one', async () => {
    const drive = driveFor(`${card}/EASYROMS`)
    await writeVerified({ path: cardPath('gba/' + 'only.txt'), data: Buffer.from('only') })
    await flushWrittenLog(drive, logFolder)
    const other = driveFor(`${card}/EASYROMS`, [9000, 2000])
    expect((await checkAgainLog(other, logFolder)).logged).toBe(0)
  })

  it('reads the log file it writes back through the same proof (the log is a file on the computer)', async () => {
    const drive = driveFor(`${card}/EASYROMS`)
    await writeVerified({ path: cardPath('gba/' + 'p.txt'), data: Buffer.from('p') })
    await flushWrittenLog(drive, logFolder)
    const text = await readFile(join(logFolder, `written-${cardKeyOf(drive)}.json`), 'utf8')
    expect(JSON.parse(text).files[0].name).toBe('gba/p.txt')
  })
})
