/**
 * The Screen picture actions on the Wi-Fi tool (src/main/tools/handheld-wifi-saves.ts): "screen-take" and "screen-save".
 * The reader is a fake here; the real path over ssh is in handheld-screen-reader.test.ts. Covers the pairing check
 * before anything is read, the turn check, the plain sentences, and that a picture is written only where the person
 * chooses, and never recorded as a card change.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Drive } from '../src/core/types'
import type { ToolContext } from '../src/core/tool-types'
import type { HashResult, Link, ListResult, ReadResult } from '../src/core/handheld-wifi-saves'
import { NOT_PAIRED } from '../src/core/handheld-wifi-saves'
import type { ReaderRun, RunOutcome } from '../src/core/handheld-screen-reader'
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

/** The fake link: nothing is listed, because the picture does not read saves. */
class NoSaveLink implements Link {
  async keyscan() {
    return { code: 'ok' as const, stdout: `192.168.1.20 ssh-ed25519 ${HOST_KEY}\n` }
  }
  async list(): Promise<ListResult> {
    return { ok: true, data: Buffer.alloc(0), partial: false }
  }
  async read(): Promise<ReadResult> {
    return { ok: false, reason: 'gone' }
  }
  async sha256(): Promise<HashResult> {
    return { ok: false, reason: 'gone' }
  }
}

/** A 4 by 2 XRGB8888 frame: white on every pixel, so it is not black. */
function frameOutcome(turn = 0): RunOutcome {
  const header = { ok: true, width: 4, height: 2, format: 'xrgb8888', stride: 16, turn, screen: [4, 2], crtc: 40, plane: 10, blended: false, notes: [] }
  return { kind: 'exit', code: 0, stdout: Buffer.concat([Buffer.from(JSON.stringify(header) + '\n'), Buffer.alloc(32, 0xff)]), stderr: '' }
}

let dataDir = ''
let vault = ''
const recorded: unknown[] = []
let saveTo: string | null = null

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
    askSave: async () => saveTo,
    askOpen: async () => []
  }
}

function actions(screen: ReaderRun, now: () => Date = () => new Date()) {
  return wifiActions({ dataDir, platform: 'linux', link: () => new NoSaveLink(), screen: () => screen, now })
}

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'screen-tool-data-'))
  vault = mkdtempSync(join(tmpdir(), 'screen-tool-vault-'))
  recorded.length = 0
  saveTo = null
  card.answer = 'format=1\nstate=on\naddress=192.168.1.20\nport=22\nfingerprint=SHA256:' + 'A'.repeat(43) + '\nday=2027-01-05\n'
})

afterEach(() => {
  rmSync(dataDir, { recursive: true, force: true })
  rmSync(vault, { recursive: true, force: true })
})

function pair() {
  writeFileSync(join(dataDir, KNOWN_HOSTS_NAME), `192.168.1.20 ssh-ed25519 ${HOST_KEY}\n`)
}

describe('Screen picture: the actions', () => {
  it('stops before any read when this computer was never paired, and says so', async () => {
    let asked = false
    const result = (await actions(async () => {
      asked = true
      return frameOutcome()
    })['screen-take']!(contextFor(), { turn: 0 })) as { status: string; message: string }
    expect(asked).toBe(false)
    expect(result).toEqual({ status: 'stop', message: NOT_PAIRED })
  })

  it('refuses a turn that is not a quarter turn, and reads nothing', async () => {
    pair()
    let asked = false
    const run: ReaderRun = async () => {
      asked = true
      return frameOutcome()
    }
    for (const turn of [45, '90', -90, 360]) {
      const result = (await actions(run)['screen-take']!(contextFor(), { turn })) as { status: string }
      expect(result.status).toBe('refused')
    }
    expect(asked).toBe(false)
  })

  it('takes a picture of the screen, and returns it as PNG for showing only', async () => {
    pair()
    let seen = ''
    const result = (await actions(async (input) => {
      seen = input.source
      return frameOutcome(0)
    })['screen-take']!(contextFor(), { turn: 0 })) as { status: string; png: string; width: number; height: number; turn: number }
    expect(seen).toContain('sudo -n python3 -I -')
    expect(result).toMatchObject({ status: 'picture', width: 4, height: 2, turn: 0 })
    expect(Buffer.from(result.png, 'base64').subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
    // A picture is a read: nothing is recorded as a change to the card.
    expect(recorded).toHaveLength(0)
  })

  it('turns the picture by the Turn button, on top of the plane turn', async () => {
    pair()
    const result = (await actions(async () => frameOutcome(90))['screen-take']!(contextFor(), { turn: 90 })) as { turn: number; width: number; height: number }
    expect(result.turn).toBe(180)
    expect([result.width, result.height]).toEqual([4, 2])
  })

  it('writes the last picture where the person chooses, and only then', async () => {
    pair()
    await actions(async () => frameOutcome())['screen-take']!(contextFor(), { turn: 0 })
    const target = join(dataDir, 'handheld-screen.png')
    saveTo = target
    const saved = (await actions(async () => frameOutcome())['screen-save']!(contextFor(), {})) as { status: string }
    expect(saved.status).toBe('saved')
    expect(existsSync(target)).toBe(true)
    expect(readFileSync(target).subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
    expect(recorded).toHaveLength(0)
  })

  it('saves nothing when the person cancels the dialog', async () => {
    pair()
    await actions(async () => frameOutcome())['screen-take']!(contextFor(), { turn: 0 })
    saveTo = null
    const cancelled = (await actions(async () => frameOutcome())['screen-save']!(contextFor(), {})) as { status: string }
    expect(cancelled.status).toBe('cancelled')
  })

  it('refuses to save when the last picture is older than the keep time, or there is none', async () => {
    pair()
    await actions(async () => frameOutcome())['screen-take']!(contextFor(), { turn: 0 })
    // Eleven minutes later the picture is no longer kept: nothing is saved from it.
    const later = () => new Date(Date.now() + 11 * 60 * 1000)
    const result = (await actions(async () => frameOutcome(), later)['screen-save']!(contextFor(), {})) as { status: string; message: string }
    expect(result.status).toBe('refused')
    expect(result.message).toMatch(/Take a picture first/)
  })

  it('says why a picture could not be taken, and forgets the earlier picture', async () => {
    pair()
    const act = actions(async () => frameOutcome())
    await act['screen-take']!(contextFor(), { turn: 0 })
    const failing = actions(async () => ({ kind: 'exit', code: 1, stdout: Buffer.alloc(0), stderr: 'sudo: a password is required\n' }))
    const result = (await failing['screen-take']!(contextFor(), { turn: 0 })) as { status: string; message: string }
    expect(result.status).toBe('stop')
    expect(result.message).toMatch(/password for sudo/)
    saveTo = join(dataDir, 'after-failure.png')
    const after = (await failing['screen-save']!(contextFor(), {})) as { status: string }
    expect(after.status).toBe('refused')
    expect(existsSync(saveTo)).toBe(false)
  })

  it('shows a black screen as a sentence, not as a picture', async () => {
    pair()
    const black: RunOutcome = { kind: 'exit', code: 0, stdout: Buffer.concat([Buffer.from(JSON.stringify({ ok: true, width: 4, height: 2, format: 'xrgb8888', stride: 16, turn: 0, screen: [4, 2], crtc: 40, plane: 10, blended: false, notes: [] }) + '\n'), Buffer.alloc(32)]), stderr: '' }
    const result = (await actions(async () => black)['screen-take']!(contextFor(), { turn: 0 })) as { status: string; message: string }
    expect(result.status).toBe('stop')
    expect(result.message).toMatch(/picture is black/)
  })
})
