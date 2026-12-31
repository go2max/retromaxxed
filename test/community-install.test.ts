import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateRawSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { listChanges, undoChange } from '../src/core/changes'
import { checkCommunityList, type CommunityTool } from '../src/core/community-tools'
import {
  checkDownload,
  readInstallState,
  readZipEntries,
  rowsFor,
  STATE_NAME,
  systemNote
} from '../src/core/community-install'
import type { ToolContext } from '../src/core/tool-types'
import type { Drive } from '../src/core/types'

vi.mock('electron', () => ({
  app: { getPath: () => '/unused' },
  net: { fetch: async () => new Response('', { status: 404 }) }
}))

import { setCommunityFetchForTests, setCommunityListForTests, tool } from '../src/main/tools/community-tools'

// Test folders are real folders in the system temp folder. Nothing here touches a real card.
const SAMPLE_BODY = Buffer.from('#!/bin/bash\necho "made-up sample tool"\n')
const COMMIT = '0123456789abcdef0123456789abcdef01234567'
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex')

function entryFor(body: Buffer, overrides: Partial<CommunityTool> = {}): CommunityTool {
  return {
    id: 'sample-tool',
    name: 'Sample tool (test only)',
    what: 'A made-up file for tests.',
    author: 'Test author',
    licence: 'MIT',
    source: 'https://example.com/sample',
    version: '1.0.0',
    download: `https://raw.githubusercontent.com/example/sample/${COMMIT}/sample.sh`,
    bytes: body.length,
    sha256: sha(body),
    systems: ['arkos'],
    files: ['sample.sh'],
    changes: 'Nothing beyond the file.',
    removal: 'Remove it in this tool.',
    checks: [{ by: 'test', when: '2026-12-31', what: 'made up for a test' }],
    realHandheld: 'not-tried',
    ...overrides
  }
}

function listOf(...tools: CommunityTool[]) {
  return { format: 1, tools }
}

let card = ''
let vault = ''
let other = ''

function driveFor(root: string): Drive {
  return {
    id: '/dev/test-card',
    name: 'Test card',
    size: 32 * 1024 * 1024 * 1024,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'exfat', size: null, mountPath: root }]
  }
}

async function makeCard(): Promise<Drive> {
  card = await mkdtemp(join(tmpdir(), 'ct-card-'))
  await mkdir(join(card, 'tools'), { recursive: true })
  await writeFile(join(card, 'tools', 'PortMaster.sh'), 'other tool\n')
  vault = await mkdtemp(join(tmpdir(), 'ct-vault-'))
  return driveFor(card)
}

/** Every file under the card, as relative path and bytes. Shows nothing changed. */
async function snapshot(folder: string, prefix = ''): Promise<string[]> {
  const out: string[] = []
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    if (prefix === '' && entry.name === '.rk3326-studio') continue
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) out.push(...(await snapshot(join(folder, entry.name), rel)))
    else out.push(`${rel}:${(await readFile(join(folder, entry.name))).toString('hex')}`)
  }
  return out.sort()
}

function fakeFetch(body: Buffer) {
  return async () => new Response(new Uint8Array(body), { status: 200, headers: { 'content-length': String(body.length) } })
}

function contextFor(drive: Drive, recorded: unknown[] = []): ToolContext {
  return {
    drive,
    vault,
    signal: new AbortController().signal,
    progress: () => {},
    change: async (fn: () => Promise<unknown>) => fn(),
    record: async (entry: unknown) => void recorded.push(entry),
    askSave: async () => null,
    askOpen: async () => []
  } as unknown as ToolContext
}

beforeEach(() => {
  card = ''
  vault = ''
  other = ''
})

afterEach(async () => {
  setCommunityListForTests(null)
  setCommunityFetchForTests(null)
  for (const folder of [card, vault, other]) if (folder) await rm(folder, { recursive: true, force: true })
})

describe('the list entry check', () => {
  it('accepts a pinned raw address and refuses a branch name', () => {
    const good = checkCommunityList(listOf(entryFor(SAMPLE_BODY)))
    expect(good.ok).toBe(true)
    const branch = checkCommunityList(listOf(entryFor(SAMPLE_BODY, { download: 'https://raw.githubusercontent.com/example/sample/main/sample.sh' })))
    expect(branch.ok).toBe(false)
  })
})

describe('the download check', () => {
  it('refuses a wrong size and a wrong checksum, and accepts the listed file', () => {
    const tool = entryFor(SAMPLE_BODY)
    expect(checkDownload(tool, SAMPLE_BODY)).toBeNull()
    expect(checkDownload(tool, Buffer.concat([SAMPLE_BODY, Buffer.from('x')]))).toMatch(/bytes, but the list says/)
    const changed = Buffer.from(SAMPLE_BODY)
    changed[0] = 0x3a
    expect(checkDownload(tool, changed)).toMatch(/checksum doesn't match/)
  })
})

describe('the system warning', () => {
  it('says so when the system is not known, and when the card is another system', () => {
    const tool = entryFor(SAMPLE_BODY)
    expect(systemNote(tool, null)).toMatch(/can't tell which system/)
    expect(systemNote(tool, 'darkos')).toMatch(/does not look like/)
    expect(systemNote(tool, 'arkos')).toBeNull()
  })
})

describe('the saved record', () => {
  it('refuses a damaged record as a whole', () => {
    expect(readInstallState({ format: 1, installed: [] }).ok).toBe(true)
    expect(readInstallState({ format: 1, installed: [{ id: 'x', version: '1.0.0' }] }).ok).toBe(false)
    expect(readInstallState({ format: 1, installed: [{ id: 'sample-tool', version: '1.0.0', file: '../evil.sh', sha256: 'a'.repeat(64), bytes: 1 }] }).ok).toBe(false)
    expect(readInstallState('nope').ok).toBe(false)
  })
})

/** A small zip with the given entries, built by hand: stored or deflated. */
function makeZip(entries: { name: string; body: Buffer; deflate?: boolean }[]): Buffer {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const e of entries) {
    const data = e.deflate ? deflateRawSync(e.body) : e.body
    const method = e.deflate ? 8 : 0
    const name = Buffer.from(e.name)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(method, 8)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(e.body.length, 22)
    local.writeUInt16LE(name.length, 26)
    locals.push(local, name, data)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(method, 10)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(e.body.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt32LE(offset, 42)
    centrals.push(central, name)
    offset += 30 + name.length + data.length
  }
  const centralBuf = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(centralBuf.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, centralBuf, end])
}

describe('reading a zip before copying', () => {
  it('lists stored and deflated entries and shows their text', () => {
    const zip = makeZip([
      { name: 'Tool/install.sh', body: Buffer.from('echo hi\n'), deflate: true },
      { name: 'Tool/bin.arm64', body: Buffer.from([0, 1, 2, 0, 255]) }
    ])
    const read = readZipEntries(zip)
    expect(read.ok).toBe(true)
    if (!read.ok) return
    expect(read.entries.map((e) => [e.name, e.text])).toEqual([
      ['Tool/install.sh', 'echo hi\n'],
      ['Tool/bin.arm64', null]
    ])
  })

  it('refuses a name that climbs out of the folder, and damaged bytes', () => {
    const bad = readZipEntries(makeZip([{ name: '../outside.sh', body: Buffer.from('x') }]))
    expect(bad.ok).toBe(false)
    expect(readZipEntries(Buffer.from('not a zip at all, just text')).ok).toBe(false)
    const cut = makeZip([{ name: 'a.sh', body: Buffer.from('echo') }]).subarray(0, 60)
    expect(readZipEntries(cut).ok).toBe(false)
  })
})

describe('the card, read without changing it', () => {
  it('says not installed on a clean card, and other-file when a same-named file is there', async () => {
    const drive = await makeCard()
    const tool = entryFor(SAMPLE_BODY)
    expect((await rowsFor(drive, vault, [tool])).rows[0]!.state).toBe('not-installed')
    await writeFile(join(card, 'tools', 'sample.sh'), 'someone else')
    expect((await rowsFor(drive, vault, [tool])).rows[0]!.state).toBe('other-file')
  })

  it("says can't be read, never not installed, when the record is damaged", async () => {
    const drive = await makeCard()
    await writeFile(join(vault, STATE_NAME), '{ broken')
    const result = await rowsFor(drive, vault, [entryFor(SAMPLE_BODY)])
    expect(result.rows[0]!.state).toBe('unreadable')
    expect(result.rows[0]!.state).not.toBe('not-installed')
  })
})

describe('the tool, from check to undo', () => {
  it('shows the list and leaves the card as it was', async () => {
    const drive = await makeCard()
    setCommunityListForTests(listOf(entryFor(SAMPLE_BODY)))
    const before = await snapshot(card)
    const result = (await tool.actions.list!(contextFor(drive), undefined)) as { status: string; tools: { id: string; state: string }[] }
    expect(result.status).toBe('ok')
    expect(result.tools.map((t) => [t.id, t.state])).toEqual([['sample-tool', 'not-installed']])
    expect(await snapshot(card)).toEqual(before)
  })

  it('checks the download, then copies it, records it and undoes it byte for byte', async () => {
    const drive = await makeCard()
    setCommunityListForTests(listOf(entryFor(SAMPLE_BODY)))
    setCommunityFetchForTests(fakeFetch(SAMPLE_BODY))
    const recorded: unknown[] = []
    const context = contextFor(drive, recorded)
    const before = await snapshot(card)
    const checked = (await tool.actions.check!(context, { id: 'sample-tool' })) as { status: string; planId: string; signature: string; systemNote: string | null; view: { kind: string; text?: string } }
    expect(checked.status).toBe('preview')
    expect(checked.view).toEqual({ kind: 'text', text: SAMPLE_BODY.toString('utf8') })
    expect(await snapshot(card)).toEqual(before)
    const installed = (await tool.actions.install!(context, { planId: checked.planId, signature: checked.signature, acceptSystem: true })) as { status: string }
    expect(installed.status).toBe('done')
    expect(await readFile(join(card, 'tools', 'sample.sh'))).toEqual(SAMPLE_BODY)
    expect(JSON.parse(await readFile(join(vault, STATE_NAME), 'utf8')).installed[0].id).toBe('sample-tool')
    expect(recorded.length).toBe(1)
    const changes = await listChanges(drive)
    const change = changes.find((c) => c.title.includes('Sample tool')) ?? changes[0]!
    const undone = await undoChange(drive, change.id)
    expect(undone.status).toBe('done')
    expect(await snapshot(card)).toEqual(before)
  })

  it('copies into a card that has no tools folder yet (the sample card has none)', async () => {
    const drive = await makeCard()
    await rm(join(card, 'tools'), { recursive: true, force: true })
    setCommunityListForTests(listOf(entryFor(SAMPLE_BODY)))
    setCommunityFetchForTests(fakeFetch(SAMPLE_BODY))
    const context = contextFor(drive)
    const checked = (await tool.actions.check!(context, { id: 'sample-tool' })) as { planId: string; signature: string }
    const done = (await tool.actions.install!(context, { planId: checked.planId, signature: checked.signature, acceptSystem: true })) as { status: string }
    expect(done.status).toBe('done')
    expect(await readFile(join(card, 'tools', 'sample.sh'))).toEqual(SAMPLE_BODY)
  })

  it('refuses a changed download and copies nothing', async () => {
    const drive = await makeCard()
    setCommunityListForTests(listOf(entryFor(SAMPLE_BODY)))
    const bad = Buffer.from(SAMPLE_BODY)
    bad[bad.length - 2] = 0x58
    setCommunityFetchForTests(fakeFetch(bad))
    const before = await snapshot(card)
    const checked = (await tool.actions.check!(contextFor(drive), { id: 'sample-tool' })) as { status: string; reason: string }
    expect(checked.status).toBe('refused')
    expect(checked.reason).toMatch(/Nothing was copied/)
    expect(await snapshot(card)).toEqual(before)
  })

  it('asks for the system warning before a card that is not known to match is changed', async () => {
    const drive = await makeCard()
    setCommunityListForTests(listOf(entryFor(SAMPLE_BODY)))
    setCommunityFetchForTests(fakeFetch(SAMPLE_BODY))
    const context = contextFor(drive)
    const checked = (await tool.actions.check!(context, { id: 'sample-tool' })) as { planId: string; signature: string; systemNote: string | null }
    expect(checked.systemNote).not.toBeNull()
    const refused = (await tool.actions.install!(context, { planId: checked.planId, signature: checked.signature, acceptSystem: false })) as { status: string }
    expect(refused.status).toBe('refused')
    expect(await readdir(join(card, 'tools'))).toEqual(['PortMaster.sh'])
  })

  it('updates only to a newer listed version, and removes only what the app added', async () => {
    const drive = await makeCard()
    const v1 = entryFor(SAMPLE_BODY)
    setCommunityListForTests(listOf(v1))
    setCommunityFetchForTests(fakeFetch(SAMPLE_BODY))
    const context = contextFor(drive)
    const first = (await tool.actions.check!(context, { id: 'sample-tool' })) as { planId: string; signature: string }
    await tool.actions.install!(context, { planId: first.planId, signature: first.signature, acceptSystem: true })

    // Same version listed again: nothing to update.
    const same = (await tool.actions.check!(context, { id: 'sample-tool' })) as { status: string }
    expect(same.status).toBe('refused')

    // A newer version: its own bytes, its own checksum.
    const v2Body = Buffer.from('#!/bin/bash\necho "made-up sample tool, newer"\n')
    setCommunityListForTests(listOf(entryFor(v2Body, { version: '1.1.0', bytes: v2Body.length, sha256: sha(v2Body) })))
    setCommunityFetchForTests(fakeFetch(v2Body))
    const update = (await tool.actions.check!(context, { id: 'sample-tool' })) as { status: string; mode: string; planId: string; signature: string }
    expect(update.mode).toBe('update')
    const applied = (await tool.actions.install!(context, { planId: update.planId, signature: update.signature, acceptSystem: true })) as { status: string }
    expect(applied.status).toBe('done')
    expect(await readFile(join(card, 'tools', 'sample.sh'))).toEqual(v2Body)

    // Removal moves the app's file away and leaves the other tool alone.
    const removed = (await tool.actions.remove!(context, { id: 'sample-tool' })) as { status: string }
    expect(removed.status).toBe('done')
    expect(await readdir(join(card, 'tools'))).toEqual(['PortMaster.sh'])
    expect(await readFile(join(card, 'tools', 'PortMaster.sh'), 'utf8')).toBe('other tool\n')
  })

  it('copies again after Undo took the file away (the record says installed, the card does not)', async () => {
    const drive = await makeCard()
    setCommunityListForTests(listOf(entryFor(SAMPLE_BODY)))
    setCommunityFetchForTests(fakeFetch(SAMPLE_BODY))
    const context = contextFor(drive)
    const first = (await tool.actions.check!(context, { id: 'sample-tool' })) as { planId: string; signature: string }
    await tool.actions.install!(context, { planId: first.planId, signature: first.signature, acceptSystem: true })
    await rm(join(card, 'tools', 'sample.sh'))
    const again = (await tool.actions.check!(context, { id: 'sample-tool' })) as { status: string; mode: string; planId: string; signature: string }
    expect(again.status).toBe('preview')
    expect(again.mode).toBe('install')
    const done = (await tool.actions.install!(context, { planId: again.planId, signature: again.signature, acceptSystem: true })) as { status: string }
    expect(done.status).toBe('done')
    expect(await readFile(join(card, 'tools', 'sample.sh'))).toEqual(SAMPLE_BODY)
  })

  it('will not remove a file that changed since the app added it', async () => {
    const drive = await makeCard()
    setCommunityListForTests(listOf(entryFor(SAMPLE_BODY)))
    setCommunityFetchForTests(fakeFetch(SAMPLE_BODY))
    const context = contextFor(drive)
    const checked = (await tool.actions.check!(context, { id: 'sample-tool' })) as { planId: string; signature: string }
    await tool.actions.install!(context, { planId: checked.planId, signature: checked.signature, acceptSystem: true })
    await writeFile(join(card, 'tools', 'sample.sh'), 'edited by someone')
    const removed = (await tool.actions.remove!(context, { id: 'sample-tool' })) as { status: string; reason: string }
    expect(removed.status).toBe('refused')
    expect(await readFile(join(card, 'tools', 'sample.sh'), 'utf8')).toBe('edited by someone')
  })
})
