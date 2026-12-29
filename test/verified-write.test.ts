import { createHash } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { appendVerified, hashFileStreamed, takeWrittenNotes, WriteNotProven, writeVerified } from '../src/core/verified-write'

// Issue #356: every write to a card is written, flushed, read back and compared. These tests damage the temporary
// file on purpose and check that the final name never appears.

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-verified-write-'))
  takeWrittenNotes()
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

/** Yields the bytes in pieces of `size`, the way a stream from an archive would. */
async function* pieces(bytes: Buffer, size: number, fail?: { after: number; code: string }) {
  let sent = 0
  for (let at = 0; at < bytes.length; at += size) {
    if (fail && sent >= fail.after) {
      throw Object.assign(new Error(`simulated ${fail.code}`), { code: fail.code })
    }
    const chunk = bytes.subarray(at, Math.min(at + size, bytes.length))
    sent += chunk.length
    yield chunk
  }
}

/** Every file in the folder, names only. Temporary files would show here. */
async function names(): Promise<string[]> {
  return (await readdir(root)).sort()
}

/** Damages the temporary file (the one named ".<name>...tmp") by applying `change` to its bytes. */
function damageTemp(change: (bytes: Buffer) => Buffer) {
  return async (temp: string) => {
    const bytes = await readFile(temp)
    await writeFile(temp, change(bytes))
  }
}

async function expectNotProven(promise: Promise<unknown>, reason: string) {
  const error = await promise.then(
    () => null,
    (e: unknown) => e
  )
  expect(error).toBeInstanceOf(WriteNotProven)
  expect((error as WriteNotProven).reason).toBe(reason)
}

describe('writeVerified: a good write', () => {
  it('writes small content and returns its size and SHA-256', async () => {
    const data = Buffer.from('hello card\n', 'utf8')
    const done = await writeVerified({ path: `${root}/a.txt`, data })
    expect(done.bytes).toBe(data.length)
    expect(done.sha256).toBe(sha(data))
    expect(await readFile(`${root}/a.txt`)).toEqual(data)
    expect(await names()).toEqual(['a.txt'])
  })

  it('streams a file in pieces and proves it (3 MB in 64 KB pieces)', async () => {
    const data = Buffer.alloc(3 * 1024 * 1024, 7)
    for (let i = 0; i < data.length; i += 4099) data[i] = i & 0xff
    const seen: number[] = []
    const done = await writeVerified({
      path: `${root}/big.bin`,
      source: pieces(data, 64 * 1024),
      expectBytes: data.length,
      onBytes: (n) => seen.push(n)
    })
    expect(done.sha256).toBe(sha(data))
    expect(seen.at(-1)).toBe(data.length)
    expect(await readFile(`${root}/big.bin`)).toEqual(data)
    expect(await names()).toEqual(['big.bin'])
  })

  it('refuses to replace an existing name unless overwrite is set, and leaves the old file alone', async () => {
    await writeFile(`${root}/keep.txt`, 'old')
    await expectNotProven(writeVerified({ path: `${root}/keep.txt`, data: Buffer.from('new') }), 'exists')
    expect(await readFile(`${root}/keep.txt`, 'utf8')).toBe('old')
    expect(await names()).toEqual(['keep.txt'])
    await writeVerified({ path: `${root}/keep.txt`, data: Buffer.from('new'), overwrite: true })
    expect(await readFile(`${root}/keep.txt`, 'utf8')).toBe('new')
  })

  it('records what it proved, for the written log', async () => {
    const data = Buffer.from('logged')
    await writeVerified({ path: `${root}/logged.txt`, data })
    expect(takeWrittenNotes()).toEqual([{ path: `${root}/logged.txt`, bytes: data.length, sha256: sha(data) }])
  })
})

describe('writeVerified: damaged input never gets the final name', () => {
  it('a wrong byte on the card is caught by the read-back', async () => {
    await expectNotProven(
      writeVerified({
        path: `${root}/wrong.bin`,
        data: Buffer.from('abcdefgh'),
        afterWrite: damageTemp((b) => {
          b[3]! ^= 0x01
          return b
        })
      }),
      'did-not-match'
    )
    expect(await names()).toEqual([])
  })

  it('zeros where the content should be are caught (same size, all zero)', async () => {
    await expectNotProven(
      writeVerified({
        path: `${root}/zeros.bin`,
        data: Buffer.from('not zeros at all'),
        afterWrite: damageTemp((b) => Buffer.alloc(b.length))
      }),
      'did-not-match'
    )
    expect(await names()).toEqual([])
  })

  it('a short file is caught by the size check, before the read-back', async () => {
    const data = Buffer.alloc(100 * 1024, 1)
    await expectNotProven(writeVerified({ path: `${root}/short.bin`, source: pieces(data, 8192), expectBytes: data.length + 1 }), 'short')
    expect(await names()).toEqual([])
  })

  it('a short file on the card (cut after the write) is caught by the read-back', async () => {
    await expectNotProven(
      writeVerified({
        path: `${root}/cut.bin`,
        data: Buffer.from('0123456789'),
        afterWrite: damageTemp((b) => b.subarray(0, 4))
      }),
      'short'
    )
    expect(await names()).toEqual([])
  })

  it('a stream that gives the wrong CRC-32 is refused', async () => {
    const data = Buffer.from('crc check content')
    await expectNotProven(
      writeVerified({ path: `${root}/crc.bin`, source: pieces(data, 4), expectBytes: data.length, expectCrc32: 12345 }),
      'did-not-match'
    )
    expect(await names()).toEqual([])
  })

  it('a stream whose SHA-256 is not the one expected is refused', async () => {
    const data = Buffer.from('sha check content')
    await expectNotProven(
      writeVerified({ path: `${root}/sha.bin`, source: pieces(data, 4), expectBytes: data.length, expectSha256: sha(Buffer.from('other')) }),
      'did-not-match'
    )
    expect(await names()).toEqual([])
  })

  it('a card that is full (ENOSPC while the source is read) gives "no-space" and no file', async () => {
    const data = Buffer.alloc(64 * 1024, 2)
    await expectNotProven(writeVerified({ path: `${root}/full.bin`, source: pieces(data, 8192, { after: 16384, code: 'ENOSPC' }) }), 'no-space')
    expect(await names()).toEqual([])
  })

  it('a card that is pulled (EIO during the write) gives "card-removed" and no file', async () => {
    const data = Buffer.alloc(64 * 1024, 3)
    await expectNotProven(writeVerified({ path: `${root}/pulled.bin`, source: pieces(data, 8192, { after: 8192, code: 'EIO' }) }), 'card-removed')
    expect(await names()).toEqual([])
  })

  it('a temporary file that disappears before it is put in place (card pulled) gives no file', async () => {
    await expectNotProven(
      writeVerified({
        path: `${root}/gone.bin`,
        data: Buffer.from('gone'),
        afterWrite: async (temp) => {
          await rm(temp)
        }
      }),
      'card-removed'
    )
    expect(await names()).toEqual([])
  })

  it('a cancelled write leaves nothing behind', async () => {
    const controller = new AbortController()
    controller.abort()
    await expectNotProven(
      writeVerified({ path: `${root}/cancel.bin`, source: pieces(Buffer.alloc(1024), 256), signal: controller.signal }),
      'cancelled'
    )
    expect(await names()).toEqual([])
  })
})

describe('hashFileStreamed', () => {
  it('matches the SHA-256 of the same bytes and reports a missing file as null', async () => {
    const data = Buffer.from('compare me')
    await writeFile(`${root}/h.txt`, data)
    expect((await hashFileStreamed(`${root}/h.txt`))?.sha256).toBe(sha(data))
    expect(await hashFileStreamed(`${root}/none.txt`)).toBeNull()
  })
})

describe('appendVerified', () => {
  it('adds the text to the end of the file and proves the new end', async () => {
    await appendVerified(`${root}/log.jsonl`, '{"a":1}\n')
    await appendVerified(`${root}/log.jsonl`, '{"b":2}\n')
    expect(await readFile(`${root}/log.jsonl`, 'utf8')).toBe('{"a":1}\n{"b":2}\n')
  })
})
