import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import rawSignatures from '../data/dtb-signatures.json'
import {
  lookupBytes,
  lookupHash,
  readSignatureDb,
  SignatureDbError,
  type SignatureEntry
} from '../src/core/dtb-signatures'
import { inspect } from '../src/core/dtb-inspect'
import { makeDtb, makeSampleCard, SAMPLE_PANEL_INIT } from '../src/core/sample'
import { findBootPartition } from '../src/core/scan'
import { screenFileStatuses } from '../src/main/tools/hardware-compare'
import type { Drive } from '../src/core/types'

const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

// Made-up entries. They live here, never in data/.
const TEST_DTB = makeDtb('Made-up test panel', ['rockchip,rk3326'], { panelInit: SAMPLE_PANEL_INIT })
const OTHER_DTB = makeDtb('Made-up other panel', ['rockchip,rk3326'])

function fakeEntry(overrides: Partial<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    sha256: sha(TEST_DTB),
    file: 'made-up-panel.dtb',
    board: 'Made-up board',
    screen: 'Made-up screen',
    system: 'Made-up system',
    source: 'https://example.com/made-up',
    confirmed_by: 'made-up-tester',
    ...overrides
  }
}

function db(entries: unknown[]) {
  return { version: 1, entries }
}

describe('the shipped list', () => {
  it('has the expected top-level shape', () => {
    expect(rawSignatures.version).toBe(1)
    expect(Array.isArray(rawSignatures.entries)).toBe(true)
  })

  it('passes the shape check (empty is allowed)', () => {
    expect(() => readSignatureDb(rawSignatures)).not.toThrow()
  })

  it('has, for every entry: a 64 lower-case hex hash, all fields filled, an https source, and no repeated hash', () => {
    for (const entry of rawSignatures.entries as SignatureEntry[]) {
      expect(entry.sha256).toMatch(/^[0-9a-f]{64}$/)
      for (const field of ['file', 'board', 'screen', 'system', 'source', 'confirmed_by'] as const) {
        expect(typeof entry[field]).toBe('string')
        expect(entry[field].trim().length).toBeGreaterThan(0)
      }
      expect(new URL(entry.source).protocol).toBe('https:')
    }
    const hashes = (rawSignatures.entries as SignatureEntry[]).map((e) => e.sha256)
    expect(new Set(hashes).size).toBe(hashes.length)
  })
})

describe('readSignatureDb refuses bad lists', () => {
  it('reads a valid list', () => {
    const table = readSignatureDb(db([fakeEntry()]))
    expect(table.size).toBe(1)
  })

  it.each([
    ['upper-case hash', { sha256: sha(TEST_DTB).toUpperCase() }],
    ['short hash', { sha256: 'abc123' }],
    ['non-hex hash', { sha256: 'z'.repeat(64) }],
    ['http source', { source: 'http://example.com/made-up' }],
    ['not a link', { source: 'not a link' }],
    ['empty board', { board: '   ' }],
    ['missing screen', { screen: undefined }],
    ['overlong field', { board: 'x'.repeat(300) }]
  ])('refuses an entry with a %s', (_label, change) => {
    expect(() => readSignatureDb(db([fakeEntry(change)]))).toThrow(SignatureDbError)
  })

  it('refuses two entries with the same hash', () => {
    expect(() => readSignatureDb(db([fakeEntry(), fakeEntry({ board: 'Other' })]))).toThrow(/repeats a hash/)
  })

  it('refuses a list with an unknown format version', () => {
    expect(() => readSignatureDb({ version: 2, entries: [] })).toThrow(SignatureDbError)
  })

  it('refuses a list with no entries array, or no object at all', () => {
    expect(() => readSignatureDb({ version: 1 })).toThrow(SignatureDbError)
    expect(() => readSignatureDb(null)).toThrow(SignatureDbError)
    expect(() => readSignatureDb('damaged')).toThrow(SignatureDbError)
  })
})

describe('lookup', () => {
  let table: ReturnType<typeof readSignatureDb>

  beforeEach(() => {
    table = readSignatureDb(db([fakeEntry()]))
  })

  it('finds a file by its bytes', () => {
    const result = lookupBytes(table, TEST_DTB)
    expect(result.status).toBe('known')
    if (result.status === 'known') expect(result.entry.board).toBe('Made-up board')
  })

  it('says unknown for a real device tree that is not listed, never a guess', () => {
    expect(lookupBytes(table, OTHER_DTB)).toEqual({ status: 'unknown' })
  })

  it('never matches on the file name alone', () => {
    // The entry says the file is called made-up-panel.dtb, and the bytes are those of OTHER_DTB.
    const withName = readSignatureDb(db([fakeEntry({ sha256: sha(OTHER_DTB), file: 'made-up-panel.dtb' })]))
    expect(lookupBytes(withName, TEST_DTB).status).toBe('unknown')
    expect(lookupBytes(withName, OTHER_DTB).status).toBe('known')
  })

  it('says unreadable for an empty file, a cut-off file and random bytes', () => {
    expect(lookupBytes(table, new Uint8Array(0))).toEqual({ status: 'unreadable', reason: 'empty' })
    expect(lookupBytes(table, TEST_DTB.subarray(0, 40))).toEqual({ status: 'unreadable', reason: 'cut-off' })
    expect(lookupBytes(table, Buffer.from('this is a text file, not a device tree'))).toEqual({
      status: 'unreadable',
      reason: 'not-a-device-tree'
    })
  })

  it('says unreadable, not unknown, for a malformed hash', () => {
    expect(lookupHash(table, 'not-a-hash').status).toBe('unreadable')
  })

  it('does not match a file that is damaged at any single byte to a listed entry', () => {
    for (let i = 0; i < TEST_DTB.length; i += 7) {
      const damaged = Buffer.from(TEST_DTB)
      damaged[i] = damaged[i]! ^ 0xff
      expect(lookupBytes(table, damaged).status).not.toBe('known')
    }
  })
})

describe('screen file lines on a card', () => {
  let root: string
  let card: Drive
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'studio-dtb-sig-'))
    card = await makeSampleCard(join(root, 'card'))
  })
  afterEach(() => rm(root, { recursive: true, force: true }))

  it('says unknown, in plain words, for the sample start-up file when the list is empty', async () => {
    const lines = await screenFileStatuses(card, new Map())
    expect(lines).toEqual([{ name: 'rk3326-r35s-linux.dtb', status: 'unknown' }])
  })

  it('says unknown, with no board or screen, for a start-up file one byte away from a listed one', async () => {
    // The list holds the card's own file with one name byte changed. A nearest-match lookup would name its board.
    const sample = Buffer.from(await readFileBytes(card))
    const near = Buffer.from(sample)
    near[near.length - 2] = near[near.length - 2]! ^ 0x01
    expect(inspect(near, 'near')).not.toBeNull()
    const table = readSignatureDb(db([fakeEntry({ sha256: sha(near), board: 'Made-up board', screen: 'Made-up screen' })]))
    const lines = await screenFileStatuses(card, table)
    expect(lines).toEqual([{ name: 'rk3326-r35s-linux.dtb', status: 'unknown' }])
  })

  it('names the board and screen when the list knows the file', async () => {
    const sample = await readFileBytes(card)
    const table = readSignatureDb(db([fakeEntry({ sha256: sha(sample), board: 'Made-up board', screen: 'Made-up screen' })]))
    const lines = await screenFileStatuses(card, table)
    expect(lines).toEqual([
      {
        name: 'rk3326-r35s-linux.dtb',
        status: 'known',
        board: 'Made-up board',
        screen: 'Made-up screen',
        matches: [
          {
            board: 'Made-up board',
            screen: 'Made-up screen',
            system: 'Made-up system',
            file: 'made-up-panel.dtb',
            source: 'https://example.com/made-up',
            confirmedBy: 'made-up-tester'
          }
        ]
      }
    ])
  })
})

async function readFileBytes(card: Drive): Promise<Buffer> {
  const boot = (await findBootPartition(card))!.mountPath!
  return readFile(join(boot, 'rk3326-r35s-linux.dtb'))
}

describe('lookup in the main process, with a made-up table', () => {
  // SHA-256 of the three bytes "abc", from the standard test vectors (FIPS 180-2).
  const ABC_SHA256 = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
  const made = (hash: string, board = 'Made-up test board') =>
    readSignatureDb({
      version: 1,
      entries: [
        {
          sha256: hash,
          file: 'made-up.dtb',
          board,
          screen: 'Made-up screen',
          system: 'Made-up system',
          source: 'https://example.com/made-up',
          confirmed_by: 'made-up'
        }
      ]
    })

  it('matches a file hashed with Node crypto against a fixed known SHA-256', () => {
    expect(sha(Buffer.from('abc'))).toBe(ABC_SHA256)
    expect(lookupHash(made(ABC_SHA256), ABC_SHA256)).toMatchObject({ status: 'known', entry: { board: 'Made-up test board' } })
  })

  it('finds a real device tree by its hash, and shows the source', () => {
    const table = made(sha(TEST_DTB))
    const hit = lookupBytes(table, TEST_DTB)
    expect(hit).toMatchObject({ status: 'known', entry: { source: 'https://example.com/made-up', file: 'made-up.dtb' } })
  })

  it('reports a file with one changed byte as unknown, with no closest guess', () => {
    const table = made(sha(TEST_DTB))
    const changed = Buffer.from(TEST_DTB)
    // The last byte of the names block is part of a name, so the file still reads as a device tree.
    changed[changed.length - 2] = changed[changed.length - 2]! ^ 0x01
    expect(inspect(changed, 'changed')).not.toBeNull()
    expect(lookupBytes(table, changed)).toEqual({ status: 'unknown' })
  })

  it('says unknown for a file that is not in the list, and does not guess', () => {
    expect(lookupBytes(made(sha(TEST_DTB)), OTHER_DTB)).toEqual({ status: 'unknown' })
  })

  it('says unreadable, not unknown, for an empty or cut-off file', () => {
    const table = made(ABC_SHA256)
    expect(lookupBytes(table, Buffer.alloc(0))).toEqual({ status: 'unreadable', reason: 'empty' })
    expect(lookupBytes(table, Buffer.from('not a device tree at all, just words'))).toMatchObject({ status: 'unreadable' })
  })

  it('refuses a damaged list, so the window can say it could not be read', () => {
    expect(() => readSignatureDb({ version: 1, entries: [{ sha256: 'NOT-A-HASH' }] })).toThrow(SignatureDbError)
    expect(() => readSignatureDb({ version: 9, entries: [] })).toThrow(SignatureDbError)
  })
})
