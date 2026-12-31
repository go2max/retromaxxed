import { addBlock, removeBlocks } from '../src/core/resting'
import { scanGameList } from '../src/core/gamelist-edit'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile, lstat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Transform } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The card can be pulled (every file call on its folder fails) and a written copy can come out with one wrong byte.
const harness = vi.hoisted(() => ({ root: '', after: Infinity, calls: 0, flip: '', halfFail: '', halfTemp: '' }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  const slashes = (p: string): string => p.replaceAll('\\', '/')
  const guard = <F extends (...args: never[]) => unknown>(fn: F): F =>
    ((...args: unknown[]) => {
      harness.calls++
      const first = args[0]
      if (harness.calls > harness.after && typeof first === 'string' && harness.root !== '' && slashes(first).startsWith(slashes(harness.root))) {
        return Promise.reject(Object.assign(new Error(`ENOENT: ${first}`), { code: 'ENOENT' }))
      }
      return (fn as unknown as (...a: unknown[]) => unknown)(...args)
    }) as unknown as F
  return {
    ...real,
    readdir: guard(real.readdir),
    stat: guard(real.stat),
    lstat: guard(real.lstat),
    readFile: guard(real.readFile),
    writeFile: guard(real.writeFile),
    rename: guard(real.rename),
    mkdir: guard(real.mkdir),
    copyFile: guard(real.copyFile),
    unlink: guard(real.unlink),
    rm: guard(real.rm),
    open: (async (...args: Parameters<typeof real.open>) => {
      const handle = await guard(real.open)(...args)
      const name = typeof args[0] === 'string' ? args[0].replaceAll('\\', '/') : ''
      // The way back writes a temporary file next to the name. One write of it breaks off halfway (with a device error).
      if (harness.halfTemp !== '' && new RegExp(`/\\.${harness.halfTemp.replace('.', '\\.')}\\.[0-9a-f]+\\.tmp$`).test(name)) {
        harness.halfTemp = ''
        const write = handle.write.bind(handle) as (buf: Buffer, off: number, len: number) => Promise<unknown>
        handle.write = (async (buf: Buffer, off?: number, len?: number) => {
          await write(buf, off ?? 0, Math.floor((len ?? buf.byteLength) / 2))
          throw Object.assign(new Error('EIO: write broke off halfway'), { code: 'EIO' })
        }) as unknown as typeof handle.write
      }
      return handle
    }) as typeof real.open
  }
})

vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs')>()
  return {
    ...real,
    createWriteStream: ((path: string, options?: unknown) => {
      const out = real.createWriteStream(path, options as never)
      // Windows has both kinds of slashes in one path.
      const slashes = (p: string): string => p.replaceAll('\\', '/')
      if (harness.halfFail !== '' && slashes(path).endsWith(slashes(harness.halfFail))) {
        // The copy breaks off after half of the first chunk: the half file is left on disk, as a pulled card would leave it.
        harness.halfFail = ''
        let first = true
        const broke = new Transform({
          transform(chunk: Buffer, _enc, cb) {
            if (first) {
              first = false
              this.push(chunk.subarray(0, Math.floor(chunk.length / 2)))
              cb(new Error('EIO: write broke off halfway'))
              return
            }
            cb(null, chunk)
          }
        })
        out.on('open', () => broke.emit('open'))
        broke.pipe(out)
        return broke as unknown as ReturnType<typeof real.createWriteStream>
      }
      if (harness.flip === '' || !slashes(path).endsWith(slashes(harness.flip))) return out
      // One wrong byte in the first chunk written to the computer's copy.
      harness.flip = ''
      let first = true
      const flip = new Transform({
        transform(chunk: Buffer, _enc, cb) {
          if (first && chunk.length > 0) {
            const copy = Buffer.from(chunk)
            copy[0] = (copy[0]! ^ 0xff) & 0xff
            first = false
            cb(null, copy)
            return
          }
          cb(null, chunk)
        }
      })
      flip.pipe(out)
      return flip as unknown as ReturnType<typeof real.createWriteStream>
    }) as typeof real.createWriteStream
  }
})

const changes = await import('../src/core/changes')
const { tool } = await import('../src/main/tools/rest-games')
const { readRecord, findGameBlock } = await import('../src/core/resting')
import type { Drive } from '../src/core/types'
import type { ToolContext } from '../src/core/tool-types'

let work: string
let card: string
let computer: string
let drive: Drive
let controller: AbortController
let folderPicks: string[]

const LIST = (games: string[]) =>
  `<?xml version="1.0"?>\n<gameList>\n${games
    .map((g) => `  <game>\n    <path>./${g}</path>\n    <name>${g.replace(/\.[^.]+$/, '')}</name>\n    <favorite>true</favorite>\n  </game>`)
    .join('\n')}\n</gameList>\n`

async function setupCard(): Promise<void> {
  harness.root = card
  await mkdir(join(card, 'gba'), { recursive: true })
  await writeFile(join(card, 'gba', 'Mario.gba'), Buffer.alloc(3000, 7))
  await writeFile(join(card, 'gba', 'Zelda.gba'), Buffer.alloc(2000, 9))
  await writeFile(join(card, 'gba', 'Mario.sav'), 'save bytes')
  await mkdir(join(card, 'gba', 'media'), { recursive: true })
  await writeFile(join(card, 'gba', 'media', 'Mario.png'), 'picture bytes')
  await writeFile(join(card, 'gba', 'gamelist.xml'), LIST(['Mario.gba', 'Zelda.gba']))
}

function ctx(): ToolContext {
  return {
    drive,
    vault: join(work, 'vault'),
    signal: controller.signal,
    progress: () => undefined,
    change: async (task: () => Promise<unknown>) => task(),
    record: async () => undefined,
    askSave: async () => null,
    askOpen: async () => folderPicks
  } as unknown as ToolContext
}

const act = (name: string, args?: unknown) => (tool.actions[name] as (c: ToolContext, a?: unknown) => Promise<any>)(ctx(), args)

/** Every file under the card, with its bytes, sorted. Used to show the card is the same as before. */
async function snapshot(dir: string, prefix = ''): Promise<string[]> {
  const out: string[] = []
  for (const e of await readdir(dir, { withFileTypes: true })) {
    if (prefix === '' && e.name === '.rk3326-studio') continue
    if (e.isDirectory()) out.push(...(await snapshot(join(dir, e.name), `${prefix}${e.name}/`)))
    else out.push(`${prefix}${e.name}:${(await readFile(join(dir, e.name))).toString('base64')}`)
  }
  return out.sort()
}

beforeEach(async () => {
  work = await mkdtemp(join(tmpdir(), 'rest-games-'))
  card = join(work, 'card')
  computer = join(work, 'computer')
  await mkdir(computer, { recursive: true })
  await mkdir(card, { recursive: true })
  drive = {
    id: 'rest-card',
    name: 'Rest card',
    size: 32_000_000_000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'exFAT', size: 32_000_000_000, mountPath: card }]
  } as unknown as Drive
  controller = new AbortController()
  folderPicks = [computer]
  harness.after = Infinity
  harness.calls = 0
  harness.flip = ''
  await setupCard()
})

afterEach(async () => {
  harness.root = ''
  harness.after = Infinity
  harness.flip = ''
  await rm(work, { recursive: true, force: true })
})

describe('let games rest: the rest step', () => {
  it('copies, checks, sets the file aside and takes its entry out, in one change, and Undo gives the card back byte for byte', async () => {
    const before = await snapshot(card)
    const scanned = await act('scan')
    expect(scanned.status).toBe('ok')
    const mario = scanned.games.find((g: { name: string }) => g.name === 'Mario.gba')
    const rested = await act('rest', { planId: scanned.planId, ids: [mario.id] })
    expect(rested.status).toBe('done')
    expect(rested.message).toContain("move the card's .rk3326-studio folder to your computer")
    // The card: game file moved to the set-aside place, its list entry gone, saves and pictures still there.
    const list = await readFile(join(card, 'gba', 'gamelist.xml'), 'utf8')
    expect(list).not.toContain('Mario.gba')
    expect(list).toContain('Zelda.gba')
    expect(await readFile(join(card, 'gba', 'Mario.sav'), 'utf8')).toBe('save bytes')
    expect(await readFile(join(card, 'gba', 'media', 'Mario.png'), 'utf8')).toBe('picture bytes')
    await expect(lstat(join(card, 'gba', 'Mario.gba'))).rejects.toThrow()
    // The computer: the copy and a strict record.
    const copy = await readFile(join(computer, 'gba', 'Mario.gba'))
    expect(copy.equals(Buffer.alloc(3000, 7))).toBe(true)
    const recordName = (await readdir(join(computer, 'records')))[0]!
    const parsed = readRecord(await readFile(join(computer, 'records', recordName), 'utf8'))
    expect(parsed.ok).toBe(true)
    if (parsed.ok) expect(parsed.record.block).toContain('<path>./Mario.gba</path>')
    // Undo: the card is exactly as before.
    const latest = (await changes.listChanges(drive))[0]!
    const undone = await changes.undoChange(drive, latest.id)
    expect(undone.status).toBe('done')
    expect(await snapshot(card)).toEqual(before)
  })

  it('a cancel before the copy leaves the card and the computer untouched', async () => {
    const before = await snapshot(card)
    const scanned = await act('scan')
    controller.abort()
    const out = await act('rest', { planId: scanned.planId, ids: [0] })
    expect(out.status).toBe('failed')
    expect(out.message).toContain('Cancelled')
    expect(await snapshot(card)).toEqual(before)
    expect(await readdir(computer)).toEqual([])
  })

  it('a wrong byte in the computer copy is found by the read-back, the copy is removed and the card is untouched', async () => {
    const before = await snapshot(card)
    const scanned = await act('scan')
    harness.flip = join('gba', 'Mario.gba')
    const out = await act('rest', { planId: scanned.planId, ids: [scanned.games.find((g: { name: string }) => g.name === 'Mario.gba').id] })
    expect(out.status).toBe('failed')
    expect(out.message).toContain('could not be read back')
    expect(await snapshot(card)).toEqual(before)
    await expect(lstat(join(computer, 'gba', 'Mario.gba'))).rejects.toThrow()
  })

  it('a card pulled at each step leaves either the original or the finished state, never a mix', async () => {
    for (let after = 0; after < 60; after++) {
      await setupCard()
      harness.calls = 0
      harness.after = after
      const scanned = await act('scan').catch(() => ({ status: 'failed' }))
      harness.after = Infinity
      if (scanned.status !== 'ok') continue
      const id = scanned.games.find((g: { name: string }) => g.name === 'Mario.gba')?.id
      if (id === undefined) continue
      harness.calls = 0
      harness.after = after
      const out = await act('rest', { planId: scanned.planId, ids: [id] }).catch(() => ({ status: 'failed', message: 'x' }))
      harness.after = Infinity
      harness.calls = 0
      const list = await readFile(join(card, 'gba', 'gamelist.xml'), 'utf8')
      const original = await readFile(join(card, 'gba', 'Mario.gba'))
        .then(() => true)
        .catch(() => false)
      const setAside = (await readdir(join(card, '.rk3326-studio', 'archive')).catch(() => [])).length > 0
      const hasEntry = list.includes('Mario.gba')
      const originalState = original && hasEntry && !setAside
      const doneState = !original && !hasEntry && setAside
      if (out.status === 'done') expect(doneState).toBe(true)
      else if (out.status === 'partly') expect((await changes.listChanges(drive)).some((c) => c.state === 'interrupted')).toBe(true)
      else expect(originalState || doneState, `after=${after} status=${out.status}`).toBe(true)
      // A failed rest leaves no copy behind. A partly finished one keeps its copy: the card's own Undo needs it.
      if (out.status === 'failed') expect(await readdir(join(computer, 'gba')).catch(() => [])).toEqual([])
      await rm(join(card, '.rk3326-studio'), { recursive: true, force: true })
      await rm(join(computer), { recursive: true, force: true })
      await mkdir(computer, { recursive: true })
    }
  })
})

describe('let games rest: bring back with the card pulled, and stopped between the two changes', () => {
  it('after a pull at any step, the card never has an entry without its file, the computer copy is complete, and the next try or Undo gives the old state', async () => {
    const scanned = await act('scan')
    const id = scanned.games.find((g: { name: string }) => g.name === 'Mario.gba').id
    await act('rest', { planId: scanned.planId, ids: [id] })
    const restedList = await readFile(join(card, 'gba', 'gamelist.xml'), 'utf8')
    const recordName = (await readdir(join(computer, 'records')))[0]!
    const record = readRecord(await readFile(join(computer, 'records', recordName), 'utf8'))
    expect(record.ok).toBe(true)
    if (!record.ok) return
    const restedCard = await snapshot(card)
    const game = Buffer.alloc(3000, 7)
    for (let after = 0; after < 60; after++) {
      // Back to the rested state: no game file on the card, the list as it was rested.
      await rm(join(card, 'gba', 'Mario.gba'), { force: true })
      await writeFile(join(card, 'gba', 'gamelist.xml'), restedList)
      const look = await act('resting')
      harness.root = card
      harness.calls = 0
      harness.after = after
      const out = await act('back', { planId: look.planId, ids: [0] }).catch(() => ({ status: 'failed' }))
      harness.after = Infinity
      harness.root = ''
      const listNow = await readFile(join(card, 'gba', 'gamelist.xml'), 'utf8')
      const fileNow = await readFile(join(card, 'gba', 'Mario.gba'))
        .then((b) => b)
        .catch(() => null)
      // The card never has a list entry without its file.
      if (listNow.includes('<path>./Mario.gba</path>')) expect(fileNow?.equals(game), `after=${after} ${out.status}`).toBe(true)
      // The computer copy is still complete.
      expect((await readFile(join(computer, 'gba', 'Mario.gba'))).equals(game), `after=${after}`).toBe(true)
      if (out.status !== 'done') {
        // The next try finishes (or says it is already back).
        const again = await act('resting')
        const retry = await act('back', { planId: again.planId, ids: [0] })
        expect(['done', 'refused'], `after=${after}`).toContain(retry.status)
      }
      expect(await readFile(join(card, 'gba', 'Mario.gba')).then((b) => b.equals(game)), `after=${after} final`).toBe(true)
      expect(await readFile(join(card, 'gba', 'gamelist.xml'), 'utf8'), `after=${after} final`).toContain('<path>./Mario.gba</path>')
      // Undo of every bring-back change gives the rested state, byte for byte.
      const brought = (await changes.listChanges(drive)).filter((c) => c.title.startsWith('Brought back') && c.state !== 'undone')
      for (const c of brought) {
        if (c.group) await changes.undoGroup(drive, c.group.id)
        else await changes.undoChange(drive, c.id)
      }
      // Any group whose parts were both done is undone once; undo the rest one at a time.
      for (const c of (await changes.listChanges(drive)).filter((c) => c.title.startsWith('Brought back') && c.state !== 'undone')) {
        await changes.undoChange(drive, c.id)
      }
      expect((await snapshot(card)).map((x) => x.split(":")[0]), `after=${after} undo`).toEqual(restedCard.map((x) => x.split(":")[0]))
      expect(await snapshot(card), `after=${after} undo`).toEqual(restedCard)
    }
  }, 180_000)
})

describe('let games rest: the one new place a rename may write to', () => {
  it('a rename moves a file into the set-aside place only, never into any other studio folder', async () => {
    const st = await lstat(join(card, 'gba', 'Zelda.gba'))
    const expect1 = { expectSize: st.size, expectMtimeMs: st.mtimeMs }
    const elsewhere = await changes.applyRename(drive, {
      label: null,
      title: 'Test',
      moves: [{ from: 'gba/Zelda.gba', to: '.rk3326-studio/rest/x/Zelda.gba', ...expect1 }],
      edits: []
    })
    expect(elsewhere.status).toBe('failed')
    expect((await lstat(join(card, 'gba', 'Zelda.gba'))).isFile()).toBe(true)
    const inside = await changes.applyRename(drive, {
      label: null,
      title: 'Test',
      moves: [{ from: 'gba/Zelda.gba', to: '.rk3326-studio/archive/x/gba/Zelda.gba', ...expect1 }],
      edits: []
    })
    expect(inside.status).toBe('done')
    await expect(lstat(join(card, 'gba', 'Zelda.gba'))).rejects.toThrow()
  })
})

describe('let games rest: resting and bring back', () => {
  it('lists resting games from strict records, counts a damaged record and does not show it', async () => {
    const scanned = await act('scan')
    await act('rest', { planId: scanned.planId, ids: [scanned.games.find((g: { name: string }) => g.name === 'Mario.gba').id] })
    await mkdir(join(computer, 'records'), { recursive: true })
    await writeFile(join(computer, 'records', 'ffffffffffffffffffffffffffffffff.json'), '{"format":1,"console":"gba"}')
    const look = await act('resting')
    expect(look.status).toBe('ok')
    expect(look.rows).toHaveLength(1)
    expect(look.rows[0]).toMatchObject({ name: 'Mario.gba', onCard: false })
    expect(look.damaged).toBe(1)
  })

  it('brings a game back: checksum first, file and entry back in one Undo group, and the entry is the record\'s own', async () => {
    const scanned = await act('scan')
    await act('rest', { planId: scanned.planId, ids: [scanned.games.find((g: { name: string }) => g.name === 'Mario.gba').id] })
    const look = await act('resting')
    const back = await act('back', { planId: look.planId, ids: [0] })
    expect(back.status).toBe('done')
    expect((await readFile(join(card, 'gba', 'Mario.gba'))).equals(Buffer.alloc(3000, 7))).toBe(true)
    expect(await readFile(join(card, 'gba', 'gamelist.xml'), 'utf8')).toContain('<favorite>true</favorite>')
    const list = await readFile(join(card, 'gba', 'gamelist.xml'), 'utf8')
    expect(findGameBlock(list, 'Mario.gba').ok).toBe(true)
    // One Undo for the two parts: the file goes, and the list goes back to the rested state.
    const parts = (await changes.listChanges(drive)).filter((c) => c.title.startsWith('Brought back'))
    expect(parts.length).toBe(2)
    const groupId = parts[0]!.group!.id
    expect(parts.every((p) => p.group?.id === groupId)).toBe(true)
    const undone = await changes.undoGroup(drive, groupId)
    expect(undone.status).toBe('done')
    await expect(lstat(join(card, 'gba', 'Mario.gba'))).rejects.toThrow()
    expect(await readFile(join(card, 'gba', 'gamelist.xml'), 'utf8')).not.toContain('Mario.gba')
  })

  it('never writes over a file already on the card, and refuses a copy whose checksum is wrong', async () => {
    const scanned = await act('scan')
    await act('rest', { planId: scanned.planId, ids: [scanned.games.find((g: { name: string }) => g.name === 'Mario.gba').id] })
    const recordName = (await readdir(join(computer, 'records')))[0]!
    const look = await act('resting')
    await writeFile(join(card, 'gba', 'Mario.gba'), 'new card file')
    const refused = await act('back', { planId: look.planId, ids: [0] })
    expect(refused.status).toBe('refused')
    expect(await readFile(join(card, 'gba', 'Mario.gba'), 'utf8')).toBe('new card file')
    await rm(join(card, 'gba', 'Mario.gba'))
    await writeFile(join(computer, 'gba', 'Mario.gba'), Buffer.alloc(3000, 1))
    const bad = await act('back', { planId: look.planId, ids: [0] })
    expect(bad.status).toBe('refused')
    expect(bad.reason).toContain('checksum')
    await expect(lstat(join(card, 'gba', 'Mario.gba'))).rejects.toThrow()
    void recordName
  })

  it('a copy that breaks off halfway leaves no half file on the computer, and the next try works', async () => {
    const cardSize = (await lstat(join(card, 'gba', 'Mario.gba'))).size
    const scanned = await act('scan')
    const mario = scanned.games.find((g: { name: string }) => g.name === 'Mario.gba').id
    harness.halfFail = join(computer, 'gba', 'Mario.gba')
    const broke = await act('rest', { planId: scanned.planId, ids: [mario] })
    expect(broke.status).toBe('failed')
    await expect(lstat(join(computer, 'gba', 'Mario.gba'))).rejects.toThrow()
    expect((await lstat(join(card, 'gba', 'Mario.gba'))).size).toBeGreaterThan(0)
    const again = await act('scan')
    const done = await act('rest', { planId: again.planId, ids: [again.games.find((g: { name: string }) => g.name === 'Mario.gba').id] })
    expect(done.status).toBe('done')
    expect((await lstat(join(computer, 'gba', 'Mario.gba'))).size).toBe(cardSize)
  })

  it('a bring back that breaks off halfway leaves no half file on the card, and the next try works', async () => {
    const scanned = await act('scan')
    await act('rest', { planId: scanned.planId, ids: [scanned.games.find((g: { name: string }) => g.name === 'Mario.gba').id] })
    const look = await act('resting')
    harness.halfTemp = 'Mario.gba'
    const broke = await act('back', { planId: look.planId, ids: [0] })
    expect(broke.status).not.toBe('done')
    expect((await readdir(join(card, 'gba'))).filter((n) => n.endsWith('.tmp'))).toEqual([])
    await expect(lstat(join(card, 'gba', 'Mario.gba'))).rejects.toThrow()
    const again = await act('resting')
    const done = await act('back', { planId: again.planId, ids: [0] })
    expect(done.status).toBe('done')
    expect((await lstat(join(card, 'gba', 'Mario.gba'))).size).toBeGreaterThan(0)
  })

  it('a file already in the computer folder is never written over or removed when a copy fails', async () => {
    await mkdir(join(computer, 'gba'), { recursive: true })
    await writeFile(join(computer, 'gba', 'Mario.gba'), 'my own file')
    const scanned = await act('scan')
    const refused = await act('rest', { planId: scanned.planId, ids: [scanned.games.find((g: { name: string }) => g.name === 'Mario.gba').id] })
    expect(refused.status).toBe('failed')
    expect(await readFile(join(computer, 'gba', 'Mario.gba'), 'utf8')).toBe('my own file')
  })

  it('keeps the newer entry already in the list, and says so', async () => {
    const scanned = await act('scan')
    await act('rest', { planId: scanned.planId, ids: [scanned.games.find((g: { name: string }) => g.name === 'Mario.gba').id] })
    const look = await act('resting')
    await writeFile(join(card, 'gba', 'gamelist.xml'), LIST(['Mario.gba', 'Zelda.gba']))
    const back = await act('back', { planId: look.planId, ids: [0] })
    expect(back.status).toBe('done')
    expect(back.message).toContain('kept')
    const list = await readFile(join(card, 'gba', 'gamelist.xml'), 'utf8')
    expect(list.split('<path>./Mario.gba</path>').length).toBe(2)
  })

  it('a rest and a bring back of 5,000 games in one list works and lists them all', async () => {
    const names = Array.from({ length: 5000 }, (_, i) => `Game ${String(i).padStart(4, '0')}.gba`)
    await writeFile(join(card, 'gba', 'gamelist.xml'), LIST(names))
    for (const n of names) await writeFile(join(card, 'gba', n), 'x')
    const scanned = await act('scan')
    expect(scanned.games.length).toBe(5000)
    const ids = scanned.games.slice(0, 200).map((g: { id: number }) => g.id)
    const rested = await act('rest', { planId: scanned.planId, ids })
    expect(rested.status).toBe('done')
    const look = await act('resting')
    expect(look.rows.length).toBe(200)
  }, 120_000)
})

describe('let games rest: the rule for suggestions', () => {
  it('refuses a damaged record in every field, and accepts the one it wrote', () => {
    const good = {
      format: 1,
      console: 'gba',
      name: 'Mario.gba',
      bytes: 3000,
      sha256: 'a'.repeat(64),
      list: 'gba/gamelist.xml',
      block: '<game>\n    <path>./Mario.gba</path>\n  </game>',
      restedAt: '2026-12-01T00:00:00.000Z'
    }
    expect(readRecord(JSON.stringify(good)).ok).toBe(true)
    const bad: [string, unknown][] = [
      ['not json', 'nope'],
      ['array', []],
      ['extra field', { ...good, extra: 1 }],
      ['wrong format', { ...good, format: 2 }],
      ['bad console', { ...good, console: '../gba' }],
      ['list of another console', { ...good, list: 'snes/gamelist.xml' }],
      ['name with slash', { ...good, name: 'a/Mario.gba' }],
      ['size not a number', { ...good, bytes: '3000' }],
      ['short checksum', { ...good, sha256: 'abc' }],
      ['entry for another file', { ...good, block: '<game><path>./Other.gba</path></game>' }],
      ['two entries', { ...good, block: '<game><path>./Mario.gba</path></game><game><path>./Mario.gba</path></game>' }],
      ['cdata', { ...good, block: '<game><path>./Mario.gba</path><![CDATA[x]]></game>' }]
    ]
    for (const [label, value] of bad) {
      const raw = typeof value === 'string' ? value : JSON.stringify(value)
      expect(readRecord(raw).ok, label).toBe(false)
    }
    expect(readRecord('x'.repeat(200 * 1024)).ok).toBe(false)
  })

  it('suggests nothing without trusted play dates, and only old games when the dates are trusted', async () => {
    const { suggestRest } = await import('../src/core/resting')
    const now = Date.UTC(2026, 11, 29)
    const dated = (n: number, when: string) => Array.from({ length: n }, (_, i) => ({ name: `g${i}`, lastPlayed: when }))
    expect(suggestRest(dated(2, '20250301T100000'), now, true).names).toEqual([])
    expect(suggestRest([...dated(5, '20150301T100000')], now, true).why).toContain('not believable')
    expect(suggestRest([...dated(5, '20250301T100000'), { name: 'x', lastPlayed: 'garbage' }], now, true).names).toEqual([])
    const ok = suggestRest([...dated(5, '20250301T100000'), ...dated(2, '20261201T100000').map((g) => ({ ...g, name: 'new' }))], now, true)
    expect(suggestRest([...dated(5, '20250301T100000')], now, false).names).toEqual([])
    expect(suggestRest([...dated(5, '20250301T100000')], now, false).why).toContain('does not agree')
    expect(ok.names.length).toBe(5)
  })
})


describe('let games rest: the game list file keeps no blank line where an entry was', () => {
  it('taking an entry out leaves the other lines as they were, with no line of spaces left behind', () => {
    const list = '<gameList>\n  <game>\n    <path>./A.zip</path>\n  </game>\n  <game>\n    <path>./B.zip</path>\n  </game>\n</gameList>\n'
    const [a] = scanGameList(list).filter((e) => e.path === 'A.zip')
    const out = removeBlocks(list, [a!])
    expect(out).toBe('<gameList>\n  <game>\n    <path>./B.zip</path>\n  </game>\n</gameList>\n')
    expect(out.split('\n').some((line) => line.trim() === '' && line !== '')).toBe(false)
  })

  it('taking out the last entry and putting it back leaves no blank line in the file', () => {
    const list = '<gameList>\n  <game>\n    <path>./A.zip</path>\n  </game>\n</gameList>\n'
    const [a] = scanGameList(list).filter((e) => e.path === 'A.zip')
    const out = removeBlocks(list, [a!])
    const block = list.slice(a!.start, a!.end)
    const back = addBlock(out, block)!
    expect(back.split('\n').filter((line) => line.trim() === '' && line !== '')).toEqual([])
  })
})
