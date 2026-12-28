import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseChecksumListText } from '../src/core/checksum-lists'
import { checkConsole } from '../src/core/game-verify'
import { createHash } from 'node:crypto'
import { crc32 } from 'node:zlib'

// A read error on the card (not a bad game). Reads are made to fail only inside this file, through a hook.
const hooks = vi.hoisted(() => ({ failReads: false }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...real,
    open: async (...args: Parameters<typeof real.open>) => {
      const handle = await real.open(...args)
      if (!hooks.failReads) return handle
      Object.defineProperty(handle, 'read', {
        value: async () => {
          const error = Object.assign(new Error('EIO: i/o error, read'), { code: 'EIO' })
          throw error
        }
      })
      return handle
    }
  }
})

let root: string
let games: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-verify-read-'))
  games = join(root, 'EASYROMS')
  await mkdir(join(games, 'nes'), { recursive: true })
  hooks.failReads = false
})

afterEach(async () => {
  hooks.failReads = false
  await rm(root, { recursive: true, force: true })
})

describe('a read error while checking', () => {
  it('is reported as a possible card fault, not as a bad game', async () => {
    const data = Buffer.from('a rom that is on the list'.repeat(40))
    await writeFile(join(games, 'nes', 'Game (USA).nes'), data)
    const crc = (crc32(data) >>> 0).toString(16).padStart(8, '0')
    const md5 = createHash('md5').update(data).digest('hex')
    const sha1 = createHash('sha1').update(data).digest('hex')
    const list = parseChecksumListText(
      `<datafile><header><name>T</name></header><game name="Game (USA).nes"><rom name="Game (USA).nes" size="${data.length}" crc="${crc}" md5="${md5}" sha1="${sha1}"/></game></datafile>`
    )
    hooks.failReads = true
    const result = await checkConsole({
      gamesRoot: games,
      folder: 'nes',
      list,
      mode: 'full',
      sevenZipPath: '/nonexistent/7za',
      signal: new AbortController().signal,
      progress: () => {}
    })
    const file = result.files.find((f) => f.name === 'Game (USA).nes')!
    expect(file.status).toBe('unreadable')
    expect(file.reason).toContain('card may have a fault')
    expect(file.reason).not.toMatch(/bad|damaged game|not on the list/i)
    expect(result.counts.unreadable).toBe(1)
    expect(result.counts.matches).toBe(0)
  })
})
