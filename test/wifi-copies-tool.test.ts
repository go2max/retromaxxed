/**
 * The no-card copies tool (src/main/tools/wifi-copies.ts): the list, and Save a copy to this computer. A save out is
 * always a new file: an existing file is never written over. Uses temp folders only.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ToolContext } from '../src/core/tool-types'
import { keyFor } from '../src/core/handheld-wifi-saves'
import { list, saveOut, tool } from '../src/main/tools/wifi-copies'

const ID = '20261201-101500-aaaaaa'
const DATA = Buffer.from('the copied save bytes')
let vault = ''
let out = ''

function context(chosen: string | null): ToolContext {
  return {
    drive: null as never,
    vault,
    signal: new AbortController().signal,
    progress: () => {},
    change: async () => {
      throw new Error('no card')
    },
    record: async () => {},
    askSave: async () => chosen,
    askOpen: async () => []
  }
}

function seedStore(): void {
  const digest = createHash('sha256').update(DATA).digest('hex')
  const store = join(vault, 'handheld-wifi')
  mkdirSync(join(store, 'objects'), { recursive: true })
  mkdirSync(join(store, 'versions'), { recursive: true })
  writeFileSync(join(store, 'objects', digest), DATA)
  const version = { id: ID, seen: '2026-12-01T10:15:00.000Z', bytes: DATA.length, sha256: digest }
  writeFileSync(join(store, 'versions', `${ID}.json`), JSON.stringify({ key: keyFor('/roms', 'gba/Zelda.srm'), ...version }))
  writeFileSync(join(store, 'index.json'), JSON.stringify({ format: 1, saves: { [keyFor('/roms', 'gba/Zelda.srm')]: { key: keyFor('/roms', 'gba/Zelda.srm'), root: '/roms', rel: 'gba/Zelda.srm', listed: null, versions: [version] } } }))
}

beforeEach(() => {
  vault = mkdtempSync(join(tmpdir(), 'wifi-copies-vault-'))
  out = mkdtempSync(join(tmpdir(), 'wifi-copies-out-'))
})

afterEach(() => {
  rmSync(vault, { recursive: true, force: true })
  rmSync(out, { recursive: true, force: true })
})

describe('Copies over Wi-Fi with no card in', () => {
  it('is marked as a tool that works with no card', () => {
    expect(tool.cardless).toBe(true)
  })

  it('lists the copies by name, day and size, and never shows a computer path', async () => {
    seedStore()
    const value = (await list(context(null), {})) as { status: string; copies: { id: string; title: string; bytes: number }[] }
    expect(value.status).toBe('ok')
    expect(value.copies).toEqual([{ id: `wifi-${ID}`, title: 'roms/gba/Zelda.srm', seen: '2026-12-01T10:15:00.000Z', bytes: DATA.length }])
    expect(JSON.stringify(value)).not.toContain(vault)
  })

  it('says there are no copies when none were made', async () => {
    const value = (await list(context(null), {})) as { status: string }
    expect(value.status).toBe('none')
  })

  it('says one sentence when the list is damaged', async () => {
    mkdirSync(join(vault, 'handheld-wifi'), { recursive: true })
    writeFileSync(join(vault, 'handheld-wifi', 'index.json'), '{ broken')
    const value = (await list(context(null), {})) as { status: string; message: string }
    expect(value.status).toBe('damaged')
    expect(value.message).toMatch(/can't be read/)
  })

  it('saves a copy to a new file, with the same bytes', async () => {
    seedStore()
    const target = join(out, 'Zelda.srm')
    const result = (await saveOut(context(target), { id: `wifi-${ID}` })) as { status: string }
    expect(result.status).toBe('saved')
    expect(readFileSync(target).equals(DATA)).toBe(true)
  })

  it('never writes over a file that is already there', async () => {
    seedStore()
    const target = join(out, 'Zelda.srm')
    writeFileSync(target, 'my own save')
    const result = (await saveOut(context(target), { id: `wifi-${ID}` })) as { status: string; message: string }
    expect(result.status).toBe('exists')
    expect(result.message).toMatch(/Nothing was changed/)
    expect(readFileSync(target, 'utf8')).toBe('my own save')
  })

  it('refuses an id that is not a copy in the list, and writes nothing', async () => {
    seedStore()
    const target = join(out, 'Zelda.srm')
    for (const id of ['wifi-../../x', '../' + ID, 'wifi-20261299-101500-aaaaaa', 42]) {
      const result = (await saveOut(context(target), { id })) as { status: string }
      expect(result.status).toBe('refused')
    }
    expect(existsSync(target)).toBe(false)
  })

  it('does nothing when the person cancels the save dialog', async () => {
    seedStore()
    const result = (await saveOut(context(null), { id: `wifi-${ID}` })) as { status: string }
    expect(result.status).toBe('cancelled')
    expect(readdirOf(out)).toEqual([])
  })
})

function readdirOf(dir: string): string[] {
  return readdirSync(dir)
}
