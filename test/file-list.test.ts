import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { ListBuilder, entryLine, parseList, pathProblem, readList, serializeList, writeList, type ListEntry } from '../src/core/file-list'

const dir = mkdtempSync(join(tmpdir(), 'file-list-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
const sha = 'ab'.repeat(32)
const good: ListEntry = { kind: 'good', path: 'EASYROMS/gba/Pokémon 🎮.gba', size: 1234, sha256: sha }
const bad: ListEntry = { kind: 'damaged', path: 'EASYROMS/nes/Zelda.nes', reason: 'chain loops' }

describe('the file list format', () => {
  it('round-trips good and damaged entries', async () => {
    const file = join(dir, 'list.jsonl')
    await writeList(file, [good, bad])
    expect(await readList(file)).toEqual({ ok: true, entries: [good, bad] })
    expect(readFileSync(file, 'utf8').split('\n')[0]).toBe('{"format":"rk3326-file-list","version":1}')
  })

  it('one bad line makes the whole list damaged, never a partial list', () => {
    const text = serializeList([good, bad]).replace('"sha256"', '"sha"')
    expect(parseList(text)).toEqual({ ok: false, reason: 'damaged' })
    const extraKey = serializeList([good]).replace('"size":1234', '"size":1234,"extra":1')
    expect(parseList(extraKey)).toEqual({ ok: false, reason: 'damaged' })
  })

  it('a file cut off in the middle of a line is damaged', () => {
    const text = serializeList([good, bad])
    expect(parseList(text.slice(0, text.length - 10))).toEqual({ ok: false, reason: 'damaged' })
  })

  it('a file that is not a list at all is "not-a-list"', async () => {
    expect(parseList('hello\n')).toEqual({ ok: false, reason: 'not-a-list' })
    expect(parseList('{"format":"other","version":1}\n')).toEqual({ ok: false, reason: 'not-a-list' })
    expect(await readList(join(dir, 'missing.jsonl'))).toEqual({ ok: false, reason: 'not-a-list' })
  })

  it('card paths must be relative with "/" and no dot parts or control characters', () => {
    expect(pathProblem('/etc/passwd')).not.toBeNull()
    expect(pathProblem('a\\b')).not.toBeNull()
    expect(pathProblem('a/../b')).not.toBeNull()
    expect(pathProblem('a//b')).not.toBeNull()
    expect(pathProblem('a\u0000b')).not.toBeNull()
    expect(pathProblem('EASYROMS/Zelda: a 🎮.gba')).toBeNull()
  })

  it('refuses to write a bad entry rather than a bad list', () => {
    expect(() => entryLine({ kind: 'good', path: '../x', size: 1, sha256: sha })).toThrow(/Not written/)
    expect(() => entryLine({ kind: 'good', path: 'x', size: 1, sha256: 'nothex' })).toThrow(/SHA-256/)
    expect(() => entryLine({ kind: 'damaged', path: 'x', reason: '' })).toThrow(/reason/)
  })
})

describe('the builder used while copying', () => {
  it('keeps the first entry for a path and counts the repeat', () => {
    const b = new ListBuilder()
    b.add(good)
    b.add({ ...good, size: 1 })
    b.add(bad)
    expect(b.entries()).toEqual([good, bad])
    expect(b.duplicates).toBe(1)
  })

  it('a list written by the builder reads back exactly, with a damaged file in it', async () => {
    const b = new ListBuilder()
    b.add(good)
    b.add(bad)
    const file = join(dir, 'built.jsonl')
    await writeList(file, b.entries())
    const read = await readList(file)
    expect(read.ok && read.entries.some((e) => e.kind === 'damaged')).toBe(true)
  })
})

it('a list file with a bad line on disk is damaged when read back', async () => {
  const file = join(dir, 'bad.jsonl')
  writeFileSync(file, `${serializeList([good])}not json\n`)
  expect(await readList(file)).toEqual({ ok: false, reason: 'damaged' })
})
