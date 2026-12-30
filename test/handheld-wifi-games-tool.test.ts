/**
 * The "Send games" actions of the Wi-Fi tool (src/main/tools/handheld-wifi-games.ts), with an in-memory handheld
 * (test/handheld-games-fake.ts) and the pairing supplied by the test. Covers the look, the preview, the refusals for
 * ids and choices the window could not have made, a send of exactly what was shown, a changed folder that stops the
 * send, and the record written.
 */
import { createHash, randomBytes } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Drive } from '../src/core/types'
import type { ToolContext } from '../src/core/tool-types'
import type { HashResult, Link, ListResult, ReadResult } from '../src/core/handheld-wifi-saves'
import { KNOWN_HOSTS_NAME } from '../src/core/ssh-switch'
import { FakeGames } from './handheld-games-fake'

vi.mock('electron', () => ({ app: { getPath: () => '/unused' } }))
vi.mock('../src/main/safe-files-gate', () => ({ gateFile: async () => ({ block: null, note: null }) }))

const card = vi.hoisted(() => ({ answer: null as string | null }))
vi.mock('../src/core/handheld', async (original) => {
  const real = await original<typeof import('../src/core/handheld')>()
  return { ...real, readSshText: async () => card.answer }
})
vi.mock('../src/core/safety', () => ({ checkDrive: () => ({ ok: true }) }))

const { wifiActions } = await import('../src/main/tools/handheld-wifi-saves')

const HOST_KEY = Buffer.concat([Buffer.from([0, 0, 0, 11]), Buffer.from('ssh-ed25519'), Buffer.from([0, 0, 0, 32]), createHash('sha256').update('host').digest()]).toString('base64')

/** The pairing link: only the host key check is needed; the games go to the fake handheld. */
class PairLink implements Link {
  async keyscan(address: string) {
    return { code: 'ok' as const, stdout: `${address} ssh-ed25519 ${HOST_KEY}\n` }
  }
  async list(): Promise<ListResult> {
    return { ok: false, reason: 'missing' }
  }
  async read(): Promise<ReadResult> {
    return { ok: false, reason: 'gone' }
  }
  async sha256(): Promise<HashResult> {
    return { ok: false, reason: 'gone' }
  }
}

let dataDir = ''
let vault = ''
let picks = ''
let games: FakeGames
let recorded: { action: string; result: string; reason?: string }[] = []
let pickedPaths: string[] = []

function contextFor(): ToolContext {
  return {
    drive: { id: 'card-1', name: 'Card', size: 1, partitions: [] } as unknown as Drive,
    vault,
    signal: new AbortController().signal,
    progress: () => {},
    change: async <T>(task: () => Promise<T>) => task(),
    record: async (entry) => {
      recorded.push(entry as never)
    },
    askSave: async () => null,
    askOpen: async () => pickedPaths
  }
}

function actions() {
  return wifiActions({
    dataDir,
    platform: 'linux',
    link: () => new PairLink(),
    games: () => games,
    now: () => new Date()
  })
}

function pickFiles(): string[] {
  const rom = join(picks, 'Mario.gba')
  const cue = join(picks, 'Game.cue')
  const bin = join(picks, 'Game.bin')
  writeFileSync(rom, randomBytes(600))
  writeFileSync(cue, 'FILE "Game.bin" BINARY\n')
  writeFileSync(bin, randomBytes(900))
  return [rom, cue, bin]
}

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'games-tool-data-'))
  vault = mkdtempSync(join(tmpdir(), 'games-tool-vault-'))
  picks = mkdtempSync(join(tmpdir(), 'games-tool-picks-'))
  games = new FakeGames(['/roms'])
  recorded = []
  card.answer = 'format=1\nstate=on\naddress=192.168.1.20\nport=22\nfingerprint=SHA256:' + 'A'.repeat(43) + '\nday=2027-01-05\n'
  writeFileSync(join(dataDir, KNOWN_HOSTS_NAME), `192.168.1.20 ssh-ed25519 ${HOST_KEY}\n`)
  pickedPaths = pickFiles()
})

afterEach(() => {
  rmSync(dataDir, { recursive: true, force: true })
  rmSync(vault, { recursive: true, force: true })
  rmSync(picks, { recursive: true, force: true })
})

type Preview = { stage: string; planId: string; shown: string; needChoice: { ext: string; options: { folder: string }[] }[]; items: { status: string; to: string | null; name: string; folder: string | null }[]; readyCount: number }

/** Looks, picks the files, and then makes the console choice the window asks for, the first offered for each type. */
async function openAndPick(root: 'roms' | 'roms2' = 'roms') {
  const a = actions()
  const opened = (await a['send-open']!(contextFor(), {})) as { stage: string; folders: { root: string; freeBytes: number | null }[] }
  expect(opened.stage).toBe('folders')
  let shown = (await a['send-pick']!(contextFor(), { root })) as Preview
  expect(shown.stage).toBe('preview')
  const choices: Record<string, string> = {}
  for (const n of shown.needChoice) {
    choices[n.ext] = n.options[0]!.folder
    shown = (await a['send-plan']!(contextFor(), { planId: shown.planId, choices: { ...choices } })) as Preview
  }
  return { a, shown }
}

describe('the send tool: look, folders and the preview', () => {
  it('lists the two games folders with their room, and writes nothing', async () => {
    games.free.set('/roms', 5_000_000_000)
    const a = actions()
    const out = (await a['send-open']!(contextFor(), {})) as { stage: string; folders: { root: string; freeBytes: number | null; state: string }[] }
    expect(out.stage).toBe('folders')
    expect(out.folders).toEqual([
      { root: 'roms', label: 'Games folder 1', freeBytes: 5_000_000_000, state: 'ok' },
      { root: 'roms2', label: 'Games folder 2', freeBytes: null, state: 'missing' }
    ])
    expect(games.files.size).toBe(0)
  })

  it('a games folder whose room the handheld answers in an unreadable shape is unreadable, never missing', async () => {
    games.free.set('/roms', 5_000_000_000)
    games.unreadable.add('/roms')
    const out = (await actions()['send-open']!(contextFor(), {})) as { stage: string; folders: { root: string; state: string }[] }
    expect(out.folders.find((f) => f.root === 'roms')!.state).toBe('unreadable')
    expect(games.files.size).toBe(0)
  })

  it('stops with one sentence when the handheld has not reported an address on the card', async () => {
    card.answer = null
    const out = (await actions()['send-open']!(contextFor(), {})) as { stage: string; message: string }
    expect(out.stage).toBe('stop')
    expect(out.message).toContain('Type the handheld address first')
  })

  it('refuses a games folder the window did not name from the two it has', async () => {
    const out = (await actions()['send-pick']!(contextFor(), { root: '/etc' })) as { stage: string; message: string }
    expect(out.stage).toBe('stop')
    expect(out.message).toContain('Choose a games folder first')
  })

  it('makes a preview: what goes where, what is refused, and the room', async () => {
    games.free.set('/roms', 5_000_000_000)
    const { shown } = await openAndPick('roms')
    const ready = shown.items.filter((i) => i.status === 'ready')
    expect(ready.map((i) => i.name).sort()).toEqual(['Game.bin', 'Game.cue', 'Mario.gba'])
    expect(ready.find((i) => i.name === 'Mario.gba')!.to).toBe('gba/Mario.gba')
    const bin = ready.find((i) => i.name === 'Game.bin')!
    expect(bin.to).toBe(`${bin.folder}/Game.bin`)
    expect(JSON.stringify(shown)).not.toContain(picks)
    expect(games.files.size).toBe(0)
  })
})

describe('the send tool: sending what was shown, and only that', () => {
  it('sends the previewed files to the chosen folder, records the send and leaves gamelist.xml alone', async () => {
    games.free.set('/roms', 5_000_000_000)
    games.files.set('/roms/gamelist.xml', Buffer.from('<gameList/>'))
    const { a, shown } = await openAndPick('roms')
    const sent = (await a['send-go']!(contextFor(), { planId: shown.planId, shown: shown.shown })) as { status: string; message: string; placed: number }
    expect(sent.status).toBe('done')
    expect(sent.placed).toBe(3)
    const binFolder = shown.items.find((i) => i.name === 'Game.bin')!.folder
    expect(games.visible('/roms')).toEqual(['gba/Mario.gba', 'gamelist.xml', `${binFolder}/Game.bin`, `${binFolder}/Game.cue`].sort())
    expect(games.files.get('/roms/gamelist.xml')!.toString()).toBe('<gameList/>')
    expect(sent.message).toContain('gamelist.xml was not changed')
    // The record of what was sent is in the vault, and the history has one entry for it.
    const sendsFolder = join(vault, 'handheld-wifi', 'sends')
    const records = readdirSync(sendsFolder)
    expect(records.length).toBe(1)
    const record = JSON.parse(readFileSync(join(sendsFolder, records[0]!), 'utf8'))
    expect(record.status).toBe('done')
    expect(record.placed.map((p: { name: string }) => p.name).sort()).toEqual(['Game.bin', 'Game.cue', 'Mario.gba'])
    expect(record.placed.every((p: { sha256: string }) => /^[0-9a-f]{64}$/.test(p.sha256))).toBe(true)
    expect(recorded.map((r) => r.action)).toEqual(['add'])
    expect(recorded[0]!.result).toBe('done')
  })

  it('a send with an id or a list the window did not get from this app is refused and nothing is sent', async () => {
    games.free.set('/roms', 5_000_000_000)
    const { a, shown } = await openAndPick('roms')
    const wrongId = (await a['send-go']!(contextFor(), { planId: 'a'.repeat(24), shown: shown.shown })) as { status: string }
    expect(wrongId.status).toBe('refused')
    const wrongShown = (await a['send-go']!(contextFor(), { planId: shown.planId, shown: 'something else' })) as { status: string }
    expect(wrongShown.status).toBe('refused')
    expect(games.visible('/roms')).toEqual([])
  })

  it('when the games folder on the handheld changed after the preview, nothing is sent and the person is asked to choose again', async () => {
    games.free.set('/roms', 5_000_000_000)
    const { a, shown } = await openAndPick('roms')
    games.files.set('/roms/gba/Mario.gba', Buffer.from('someone put this here'))
    const out = (await a['send-go']!(contextFor(), { planId: shown.planId, shown: shown.shown })) as { status: string; message: string }
    expect(out.status).toBe('refused')
    expect(out.message).toContain('changed since the list was made')
    expect(games.files.get('/roms/gba/Mario.gba')!.toString()).toBe('someone put this here')
    expect(games.visible('/roms')).toEqual(['gba/Mario.gba'])
  })

  it('a second send of the same list is refused: the list is used once', async () => {
    games.free.set('/roms', 5_000_000_000)
    const { a, shown } = await openAndPick('roms')
    await a['send-go']!(contextFor(), { planId: shown.planId, shown: shown.shown })
    const again = (await a['send-go']!(contextFor(), { planId: shown.planId, shown: shown.shown })) as { status: string }
    expect(again.status).toBe('refused')
  })

  it('console choices the window invents are refused, not guessed', async () => {
    games.free.set('/roms', 5_000_000_000)
    const { a, shown } = await openAndPick('roms')
    const bad = (await a['send-plan']!(contextFor(), { planId: shown.planId, choices: { '.gba': '../../etc' } })) as { stage: string }
    expect(bad.stage).toBe('stop')
    const unknownFolder = (await a['send-plan']!(contextFor(), { planId: shown.planId, choices: { '.gba': 'zzz-no-such' } })) as { stage: string }
    expect(unknownFolder.stage).toBe('stop')
  })
})
