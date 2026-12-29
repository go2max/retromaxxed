/**
 * The Wi-Fi copy tool's actions (src/main/tools/handheld-wifi-saves.ts), with a fake link and the card's answer file
 * supplied by the test. Covers the stop sentences, the look-then-copy order, plan ids the window can't invent, and
 * the ledger entry for a copy.
 */
import { createHash, randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Drive } from '../src/core/types'
import type { ToolContext } from '../src/core/tool-types'
import type { HashResult, Link, ListResult, ReadResult } from '../src/core/handheld-wifi-saves'
import { DIFFERENT_KEY, NOT_PAIRED, keyFor } from '../src/core/handheld-wifi-saves'
import { KNOWN_HOSTS_NAME } from '../src/core/ssh-switch'

vi.mock('electron', () => ({ app: { getPath: () => '/unused' } }))

const card = vi.hoisted(() => ({ answer: null as string | null }))
vi.mock('../src/core/handheld', async (original) => {
  const real = await original<typeof import('../src/core/handheld')>()
  return { ...real, readSshText: async () => card.answer }
})
vi.mock('../src/core/safety', () => ({ checkDrive: () => ({ ok: true }) }))

const { wifiActions } = await import('../src/main/tools/handheld-wifi-saves')

const HOST_KEY = Buffer.concat([Buffer.from([0, 0, 0, 11]), Buffer.from('ssh-ed25519'), Buffer.from([0, 0, 0, 32]), createHash('sha256').update('host').digest()]).toString('base64')
const OTHER_KEY = Buffer.concat([Buffer.from([0, 0, 0, 11]), Buffer.from('ssh-ed25519'), Buffer.from([0, 0, 0, 32]), createHash('sha256').update('other').digest()]).toString('base64')
const ROOT = '/roms'

class ToolLink implements Link {
  hostKey = HOST_KEY
  files = new Map<string, Buffer>()
  async keyscan(address: string) {
    return this.hostKey ? { code: 'ok' as const, stdout: `${address} ssh-ed25519 ${this.hostKey}\n` } : { code: 'failed' as const }
  }
  async list(root: string, _signal?: AbortSignal): Promise<ListResult> {
    const records = [...this.files].filter(([p]) => p.startsWith(`${root}/`)).map(([p, d]) => `${d.length}\t1700000000.0\t${p}\u0000`)
    return { ok: true, data: Buffer.from(records.join('')), partial: false }
  }
  async read(rel: string, root: string): Promise<ReadResult> {
    const data = this.files.get(`${root}/${rel}`)
    return data ? { ok: true, data } : { ok: false, reason: 'gone' }
  }
  async sha256(rel: string, root: string): Promise<HashResult> {
    const data = this.files.get(`${root}/${rel}`)
    return data ? { ok: true, sha256: createHash('sha256').update(data).digest('hex') } : { ok: false, reason: 'gone' }
  }
}

let dataDir = ''
let vault = ''
let link: ToolLink
const recorded: unknown[] = []

function contextFor(): ToolContext {
  const controller = new AbortController()
  return {
    drive: { id: 'card-1', name: 'Card', size: 1, partitions: [] } as unknown as Drive,
    vault,
    signal: controller.signal,
    progress: () => {},
    change: async <T>(task: () => Promise<T>) => task(),
    record: async (entry: unknown) => {
      recorded.push(entry)
    },
    askSave: async () => null,
    askOpen: async () => []
  }
}

function actions() {
  return wifiActions({ dataDir, platform: 'linux', link: () => link, now: () => new Date() })
}

function pair(key: string) {
  writeFileSync(join(dataDir, KNOWN_HOSTS_NAME), `192.168.1.20 ssh-ed25519 ${key}\n`)
}

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'wifi-tool-data-'))
  vault = mkdtempSync(join(tmpdir(), 'wifi-tool-vault-'))
  link = new ToolLink()
  recorded.length = 0
  card.answer = 'format=1\nstate=on\naddress=192.168.1.20\nport=22\nfingerprint=SHA256:' + 'A'.repeat(43) + '\nday=2027-01-05\n'
})

afterEach(() => {
  rmSync(dataDir, { recursive: true, force: true })
  rmSync(vault, { recursive: true, force: true })
})

describe('Copy saves over Wi-Fi: the actions', () => {
  it('stops with a plain sentence when the handheld has not reported an address and none is typed', async () => {
    card.answer = null
    const result = (await actions().look(contextFor(), {})) as { stage: string; message: string }
    expect(result.stage).toBe('stop')
    expect(result.message).toMatch(/Type the handheld address first/)
  })

  it('stops when this computer was never paired, and lists nothing', async () => {
    const result = (await actions().look(contextFor(), {})) as { stage: string; message: string }
    expect(result).toEqual({ stage: 'stop', message: NOT_PAIRED })
  })

  it('stops with the plain sentence when the handheld has a different key', async () => {
    pair(OTHER_KEY)
    const result = (await actions().look(contextFor(), {})) as { stage: string; message: string }
    expect(result).toEqual({ stage: 'stop', message: DIFFERENT_KEY })
  })

  it('looks at a paired handheld, then copies the plan it made, and records the copy', async () => {
    pair(HOST_KEY)
    link.files.set(`${ROOT}/gba/Zelda.srm`, Buffer.from('zelda-save-bytes'))
    link.files.set(`${ROOT}/gba/game.gba`, Buffer.from('not a save'))
    const preview = (await actions().look(contextFor(), { address: '192.168.1.20' })) as { stage: string; planId: string; counts: { copy: number }; toCopy: string[] }
    expect(preview.stage).toBe('preview')
    expect(preview.counts.copy).toBe(1)
    expect(preview.toCopy).toEqual(['roms/gba/Zelda.srm'])
    expect(readFileSync(join(dataDir, KNOWN_HOSTS_NAME), 'utf8')).toContain('192.168.1.20 ssh-ed25519')

    const done = (await actions().copy(contextFor(), { planId: preview.planId })) as { status: string; copied: number }
    expect(done.status).toBe('done')
    expect(done.copied).toBe(1)
    expect(recorded).toHaveLength(1)
    expect(recorded[0]).toMatchObject({ action: 'copy', result: 'done' })
    const index = JSON.parse(readFileSync(join(vault, 'handheld-wifi', 'index.json'), 'utf8'))
    expect(Object.keys(index.saves)).toEqual([keyFor(ROOT, 'gba/Zelda.srm')])
  })

  it('refuses a plan that is reused, a made-up plan id, and a path in place of an id', async () => {
    pair(HOST_KEY)
    link.files.set(`${ROOT}/gba/Zelda.srm`, Buffer.from('zelda-save-bytes'))
    const preview = (await actions().look(contextFor(), { address: '192.168.1.20' })) as { planId: string }
    const first = (await actions().copy(contextFor(), { planId: preview.planId })) as { status: string }
    expect(first.status).toBe('done')
    const again = (await actions().copy(contextFor(), { planId: preview.planId })) as { status: string; message: string }
    expect(again.status).toBe('refused')
    expect(again.message).toMatch(/Look at the saves/)
    expect((await actions().copy(contextFor(), { planId: randomBytes(12).toString('hex') })) as { status: string }).toMatchObject({ status: 'refused' })
    expect((await actions().copy(contextFor(), { planId: '/etc/passwd' })) as { status: string }).toMatchObject({ status: 'refused' })
    expect((await actions().copy(contextFor(), { planId: 42 })) as { status: string }).toMatchObject({ status: 'refused' })
  })

  it('reports whether this computer is paired, and the address the card reports, without changing anything', async () => {
    pair(HOST_KEY)
    const status = (await actions().status(contextFor(), {})) as { reportedAddress: string | null; paired: boolean }
    expect(status).toEqual({ reportedAddress: '192.168.1.20', paired: true })
    expect(readFileSync(join(dataDir, KNOWN_HOSTS_NAME), 'utf8')).toContain(HOST_KEY)
  })
})
