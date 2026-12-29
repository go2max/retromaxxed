import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { ejectDrive, MAC_IN_USE_HINT, type CommandResult, type CommandRunner } from '../src/core/eject'
import { isNeverIndexName, markNeverIndex, NEVER_INDEX_NAME } from '../src/core/never-index'
import type { Drive } from '../src/core/types'

const dir = mkdtempSync(join(tmpdir(), 'never-index-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('the Spotlight marker', () => {
  it('on macOS writes an empty marker once, and says it is already there the second time', async () => {
    const root = join(dir, 'card-mac')
    mkdirSync(root)
    expect(await markNeverIndex(root, 'darwin')).toBe('written')
    expect(readFileSync(join(root, NEVER_INDEX_NAME), 'utf8')).toBe('')
    expect(await markNeverIndex(root, 'darwin')).toBe('already-there')
  })

  it('does nothing on other systems', async () => {
    const root = join(dir, 'card-linux')
    mkdirSync(root)
    expect(await markNeverIndex(root, 'linux')).toBe('not-mac')
    expect(await markNeverIndex(root, 'win32')).toBe('not-mac')
    expect(() => readFileSync(join(root, NEVER_INDEX_NAME))).toThrow()
  })

  it('never overwrites a file that has that name and is not empty', async () => {
    const root = join(dir, 'card-busy')
    mkdirSync(root)
    writeFileSync(join(root, NEVER_INDEX_NAME), 'someone else wrote this')
    expect(await markNeverIndex(root, 'darwin')).toBe('refused')
    expect(readFileSync(join(root, NEVER_INDEX_NAME), 'utf8')).toBe('someone else wrote this')
  })

  it('refuses a missing folder', async () => {
    expect(await markNeverIndex(join(dir, 'missing'), 'darwin')).toBe('refused')
  })

  it.skipIf(process.platform === 'win32')('refuses a link at the top of the card', async () => {
    const real = join(dir, 'real-target')
    mkdirSync(real)
    const link = join(dir, 'card-link')
    symlinkSync(real, link)
    expect(await markNeverIndex(link, 'darwin')).toBe('refused')
    expect(() => readFileSync(join(real, NEVER_INDEX_NAME))).toThrow()
  })

  it('the name counts as a computer leftover in any letter case', () => {
    expect(isNeverIndexName('.metadata_never_index')).toBe(true)
    expect(isNeverIndexName('.Metadata_Never_Index')).toBe(true)
    expect(isNeverIndexName('.metadata_never_index.bak')).toBe(false)
  })
})

describe('ejecting a Mac card that is in use', () => {
  const card: Drive = { id: '/dev/disk4', name: 'SD card', size: 32_000_000_000, bus: 'usb', removable: true, system: false, partitions: [] }
  const busy = Object.assign(new Error('failed'), { stdout: '', stderr: "Couldn't unmount disk4: the volume is in use by another process", killed: false })

  it('waits 5 seconds, tries once more, and ejects when the second try works', async () => {
    const calls: string[][] = []
    const pauses: number[] = []
    let attempts = 0
    const runner: CommandRunner = async (file, args) => {
      calls.push([file, ...args])
      if (file === '/usr/sbin/diskutil') {
        attempts++
        if (attempts === 1) throw busy
        return { stdout: '', stderr: '' } as CommandResult
      }
      return { stdout: '', stderr: '' } as CommandResult // /sbin/mount: nothing still mounted
    }
    const outcome = await ejectDrive(card, 'darwin', runner, undefined, async (ms) => {
      pauses.push(ms)
    })
    expect(outcome).toEqual({ status: 'done' })
    expect(pauses).toEqual([5000])
    expect(calls.filter((c) => c[0] === '/usr/sbin/diskutil')).toHaveLength(2)
  })

  it('if it is still in use after the retry, says in-use and never forces the unmount', async () => {
    const calls: string[][] = []
    const pauses: number[] = []
    const runner: CommandRunner = async (file, args) => {
      calls.push([file, ...args])
      throw busy
    }
    const outcome = await ejectDrive(card, 'darwin', runner, undefined, async (ms) => {
      pauses.push(ms)
    })
    expect(outcome).toEqual({ status: 'in-use' })
    expect(pauses).toEqual([5000])
    expect(calls.flat().some((a) => a === 'force')).toBe(false)
    expect(MAC_IN_USE_HINT).toMatch(/Finder window/)
  })
})
