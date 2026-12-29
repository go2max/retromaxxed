import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { isReadyForGames } from '../src/core/bring-over'
import { allConsoles } from '../src/core/consoles'
import { listMac } from '../src/core/drives'
import { checkDrive } from '../src/core/safety'
import { checkFormattedCard } from '../src/core/flash/format'
import { macStep } from '../src/core/flash/format-plan'

/*
 * Runs only on a Mac that asks for it (.github/workflows/mac-disk.yml): it makes a pretend card, a disk image file with
 * the partitions of a real handheld card, and reads it with the app's own code and macOS' own diskutil.
 * It never touches a real drive: every command names the disk number that the image has just been given.
 */
const ON = process.platform === 'darwin' && process.env['RK3326_MAC_DISK'] === '1'

describe.runIf(ON)('a card on a real Mac', () => {
  let folder = ''
  let disk = ''

  function attach(sizeMb: number): string {
    folder = mkdtempSync(join(tmpdir(), 'mac-card-'))
    const image = join(folder, 'card.dmg')
    execFileSync('hdiutil', ['create', '-size', `${sizeMb}m`, '-type', 'SPARSE', '-layout', 'NONE', join(folder, 'card')])
    const out = execFileSync('hdiutil', ['attach', '-nomount', image.replace(/\.dmg$/, '.sparseimage')], { encoding: 'utf8' })
    const found = /^\/dev\/(disk\d+)\b/m.exec(out)
    if (!found || found[1] === 'disk0') throw new Error(`no image disk: ${out}`)
    disk = found[1]!
    return disk
  }

  afterEach(() => {
    if (disk) execFileSync('hdiutil', ['detach', `/dev/${disk}`, '-force'])
    disk = ''
    if (folder) rmSync(folder, { recursive: true, force: true })
    folder = ''
  })

  it('names the formats of a handheld card and knows it is ready for games', { timeout: 180_000 }, async () => {
    attach(9000)
    execFileSync('diskutil', ['partitionDisk', disk, '2', 'MBRFormat', 'MS-DOS FAT32', 'BOOT', '200M', 'ExFAT', 'EASYROMS', 'R'])
    console.log(execFileSync('diskutil', ['list', disk], { encoding: 'utf8' }))
    const [card] = await listMac(disk)
    expect(card!.partitions.map((p) => [p.label, p.filesystem, p.mountPath])).toEqual([
      ['BOOT', 'FAT32', '/Volumes/BOOT'],
      ['EASYROMS', 'exFAT', '/Volumes/EASYROMS']
    ])
    // The app refuses disk images, as it should. For the rest of this check the same card is said to be in a USB reader.
    expect(checkDrive(card!).ok).toBe(false)
    const inReader = { ...card!, bus: 'USB' }
    expect(checkDrive(inReader).ok).toBe(true)
    writeFileSync('/Volumes/BOOT/boot.ini', 'odroidgoa-uboot-config\n')
    writeFileSync('/Volumes/BOOT/Image', 'x')
    writeFileSync('/Volumes/BOOT/rk3326-r35s-linux.dtb', 'x')
    expect(await isReadyForGames(inReader)).toBe('not-started-yet')
    for (const c of allConsoles()) mkdirSync(join('/Volumes/EASYROMS', c.folder), { recursive: true })
    expect(await isReadyForGames(inReader)).toBe('ready')
  })

  it('makes a games card with the exact command the app uses, and the app calls it ready', { timeout: 180_000 }, async () => {
    attach(3000)
    // Something is on it first, as on a used card.
    execFileSync('diskutil', ['partitionDisk', disk, '1', 'MBRFormat', 'MS-DOS FAT32', 'OLD', 'R'])
    writeFileSync('/Volumes/OLD/old.txt', 'old')
    const [before] = await listMac(disk)
    const step = macStep({ id: `/dev/${disk}`, label: 'ROMS2', size: before!.size! })
    console.log(execFileSync(step.file, step.args, { encoding: 'utf8', timeout: step.timeout }))
    const [after] = await listMac(disk)
    expect(after!.partitions.map((p) => [p.label, p.filesystem, p.mountPath])).toEqual([['ROMS2', 'exFAT', '/Volumes/ROMS2']])
    // MBR, not GPT: some handhelds can't read a games card with a GPT table.
    expect(execFileSync('diskutil', ['list', disk], { encoding: 'utf8' })).toContain('FDisk_partition_scheme')
    const ready = await checkFormattedCard(before!.id, before!.size!, 'ROMS2', ['gba', 'snes'], 'darwin', () => listMac(disk))
    expect(ready).toEqual({ ok: true, text: 'The card is ready to be the games card.' })
  })
})
