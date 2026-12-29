import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import type { IpcMainInvokeEvent } from 'electron'
import { join } from 'node:path'

// A fake Electron: the handlers go into a Map, and the app's data folder is a temporary one for this test.
const fake = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  dir: ''
}))

vi.mock('electron', () => ({
  app: { getPath: () => fake.dir },
  ipcMain: {
    handle: (channel: string, listener: (...args: unknown[]) => unknown) => {
      fake.handlers.set(channel, listener)
    }
  }
}))

import { installHelpGate, loadHelpLevel, OPEN_BEFORE_ANSWER, registerHelpLevelHandlers, NOT_ANSWERED_MESSAGE } from '../src/main/help-level'

const MAIN = join(__dirname, '..', 'src', 'main')

/** Every channel name a file in src/main registers, read from the source itself, so none can be left out silently. */
function channelsInSource(): string[] {
  const found = new Set<string>()
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name)
      if (statSync(path).isDirectory()) walk(path)
      else if (path.endsWith('.ts')) {
        for (const match of readFileSync(path, 'utf8').matchAll(/ipcMain\.handle\(\s*'([^']+)'/g)) {
          if (match[1]) found.add(match[1])
        }
      }
    }
  }
  walk(MAIN)
  return [...found].sort()
}

/** Calls a registered handler the way Electron does: a rejected promise when it throws. */
async function call(channel: string, ...args: unknown[]): Promise<{ ok: true; value: unknown } | { ok: false; error: string }> {
  const listener = fake.handlers.get(channel)
  if (!listener) throw new Error(`no handler for ${channel}`)
  try {
    return { ok: true, value: await listener({}, ...args) }
  } catch (error) {
    return { ok: false, error: (error as Error).message }
  }
}

beforeEach(() => {
  fake.handlers.clear()
  fake.dir = mkdtempSync(join(tmpdir(), 'help-gate-'))
})

afterEach(() => {
  rmSync(fake.dir, { recursive: true, force: true })
})

describe('the help gate', () => {
  /** A gated stand-in for Electron's ipcMain: every handler registered through it goes through the gate. */
  function gatedIpc() {
    const ipc = {
      handle: (channel: string, listener: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown) => {
        fake.handlers.set(channel, listener as (...args: unknown[]) => unknown)
      }
    }
    installHelpGate(ipc)
    return ipc
  }

  it('finds the handlers in the real source, so none can be skipped silently', () => {
    const channels = channelsInSource()
    expect(channels.length).toBeGreaterThan(100)
    expect(channels).toContain('cards:scan')
    expect(channels).toContain('help-level:set')
  })

  it('refuses every channel but the open ones until the question is answered, and runs none of them', async () => {
    const ipc = gatedIpc()
    registerHelpLevelHandlers()
    const ran: string[] = []
    for (const channel of channelsInSource()) {
      if (channel.startsWith('help-level:')) continue
      ipc.handle(channel, () => {
        ran.push(channel)
        return 'ran'
      })
    }
    loadHelpLevel()
    const refused: string[] = []
    for (const channel of channelsInSource()) {
      if (OPEN_BEFORE_ANSWER.includes(channel)) continue
      const result = await call(channel, 'x')
      if (result.ok) continue
      refused.push(channel)
      expect(result.error).toBe(NOT_ANSWERED_MESSAGE)
    }
    expect(ran.filter((c) => !OPEN_BEFORE_ANSWER.includes(c))).toEqual([])
    // The open channels still work before the answer.
    for (const channel of OPEN_BEFORE_ANSWER) {
      if (channel.startsWith('help-level:')) continue
      expect(await call(channel, 'x')).toEqual({ ok: true, value: 'ran' })
    }
    expect(refused.length).toBeGreaterThan(100)
    expect(refused).toContain('cards:scan')
  })

  it('lets the card channels through once the answer is saved, and keeps the answer after a restart', async () => {
    const ipc = gatedIpc()
    registerHelpLevelHandlers()
    ipc.handle('cards:scan', () => 'scanned')
    loadHelpLevel()
    expect((await call('cards:scan', 'x')).ok).toBe(false)
    expect(await call('help-level:set', 'technical')).toEqual({ ok: true, value: 'technical' })
    expect(await call('cards:scan', 'x')).toEqual({ ok: true, value: 'scanned' })
    loadHelpLevel()
    expect(await call('help-level:get')).toEqual({ ok: true, value: 'technical' })
    expect(await call('cards:scan', 'x')).toEqual({ ok: true, value: 'scanned' })
  })

  it('treats a damaged answer file as not answered, and asks again', async () => {
    const ipc = gatedIpc()
    registerHelpLevelHandlers()
    ipc.handle('cards:scan', () => 'scanned')
    writeFileSync(join(fake.dir, 'help-level.json'), '{"level":"someday"', 'utf8')
    loadHelpLevel()
    expect(await call('help-level:get')).toEqual({ ok: true, value: null })
    expect((await call('cards:scan', 'x')).ok).toBe(false)
  })

  it('refuses a word that is not one of the two', async () => {
    gatedIpc()
    registerHelpLevelHandlers()
    loadHelpLevel()
    expect((await call('help-level:set', 'dark')).ok).toBe(false)
    expect(await call('help-level:get')).toEqual({ ok: true, value: null })
  })
})
