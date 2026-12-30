import { describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readRecords, setCopyOff, UNREADABLE_TEXT } from '../src/core/save-keep-choice'

const FP = 'abcdef012345'
const OTHER = 'ffffffffffff'

describe('keep-a-copy choices written by a newer app', () => {
  it('are not moved aside or overwritten by an older app', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'keep-newer-'))
    try {
      const file = join(dir, 'save-keep-choices.json')
      const newer = JSON.stringify({ format: 3, cards: { [FP]: { off: true, told: true } } }, null, 2)
      await writeFile(file, newer, 'utf8')

      // Reading gives no choices, but the file stays where it is.
      expect((await readRecords(file)).size).toBe(0)
      expect(await readFile(file, 'utf8')).toBe(newer)

      // A change is refused and nothing is written.
      await expect(setCopyOff(file, OTHER, true)).rejects.toThrow(/newer version/)
      expect(await readFile(file, 'utf8')).toBe(newer)
      expect((await readdir(dir)).some((n) => n.includes('damaged'))).toBe(false)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('a damaged file (not from a newer app) is still set aside', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'keep-newer-'))
    try {
      const file = join(dir, 'save-keep-choices.json')
      await writeFile(file, '{ not json', 'utf8')
      expect((await readRecords(file)).size).toBe(0)
      expect((await readdir(dir)).some((n) => n.includes('damaged'))).toBe(true)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('a choices file that cannot be read is never taken as "none" and never written over', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'keep-newer-'))
    try {
      // A directory where the file should be: reading it fails with an error that is not "no file".
      const file = join(dir, 'save-keep-choices.json')
      await mkdir(file)
      await expect(readRecords(file)).rejects.toThrow(UNREADABLE_TEXT)
      await expect(setCopyOff(file, FP, true)).rejects.toThrow(UNREADABLE_TEXT)
      expect((await readdir(dir))).toEqual(['save-keep-choices.json'])
      expect((await readdir(file))).toEqual([])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
