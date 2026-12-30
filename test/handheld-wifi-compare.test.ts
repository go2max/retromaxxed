/**
 * Compare saves (issue #127, the last step). The rules run against an in-memory handheld (test/handheld-compare-fake.ts):
 * the four answers, the look, copies, puts with a drop at every step, both-changed choices, a running game, a save that
 * changed after the preview, a wrong clock, Undo, and save states left out. The last block runs the real ssh links
 * against a local sshd on 127.0.0.1 with `ln` failing in PATH, as on exFAT or FAT32. It is skipped, with the reason
 * written in the skip, when OpenSSH's server is not installed here.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, chmodSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  answerOf,
  choicesFor,
  compareGo,
  compareLook,
  goMessage,
  listWrites,
  readRecord,
  runningFrom,
  sshWriteLink,
  undoRecord,
  type CompareRow,
  type GoOutcome,
  type WriteCtx
} from '../src/core/handheld-wifi-compare'
import { HANDHELD_ROOTS, keyFor, loadIndex, locked, parseListing, runCopy, sshLink, storeDirs, type ListingParse, type StoredIndex, buildPlan } from '../src/core/handheld-wifi-saves'
import { configText } from '../src/core/ssh-switch'
import { FakeHandheld, computerChanged, indexOf, listingsOf, sha, type Op } from './handheld-compare-fake'

const ROOT = '/roms'
const KEY = keyFor(ROOT, 'gba/Zelda.srm')
const SIGNAL = () => new AbortController().signal

function vaultDir(): string {
  return mkdtempSync(join(tmpdir(), 'compare-saves-'))
}

/** Copies every save on the handheld to the computer, the same way the copy run does. */
async function copyAll(hh: FakeHandheld, vault: string): Promise<void> {
  const index = (await indexOf(vault, [ROOT]))!
  const look = await compareLook({ link: hh, listings: await listingsOf(hh, [ROOT]), index, includeStates: true, signal: SIGNAL() })
  if (!look.ok) throw new Error('look failed')
  const rows = look.rows.filter((r) => r.answer === 'handheld-newer')
  const plan = buildPlan(await listingsOf(hh, [ROOT]), index)
  if ('refused' in plan) throw new Error(plan.refused)
  const items = plan.items.filter((i) => rows.some((r) => r.key === i.key))
  await runCopy({ vault, plan: { ...plan, items: items.map((i) => ({ ...i, action: 'copy' as const })) }, link: hh, signal: SIGNAL(), progress: () => {}, roots: [ROOT] })
}

/** One look and one go, as the tool runs them. Choices are optional; a both-changed save with none is left alone. */
async function lookRows(hh: FakeHandheld, vault: string, includeStates = false): Promise<{ ok: true; rows: CompareRow[]; leftOut: number } | { ok: false; reason: string }> {
  const index = (await indexOf(vault, [ROOT])) as StoredIndex
  const look = await compareLook({ link: hh, listings: await listingsOf(hh, [ROOT]), index, includeStates, signal: SIGNAL() })
  return look.ok ? { ok: true, rows: look.rows, leftOut: look.leftOut } : { ok: false, reason: look.reason }
}

/** One look and one go, as the tool runs them. A both-changed save with no choice is left alone. */
async function compareOnce(hh: FakeHandheld, vault: string, opts: { choices?: Record<string, string>; includeStates?: boolean; signal?: AbortSignal } = {}): Promise<{ rows: CompareRow[]; out: GoOutcome; leftOut: number }> {
  const look = await lookRows(hh, vault, opts.includeStates ?? false)
  if (!look.ok) throw new Error(`look stopped: ${look.reason}`)
  const out = await compareGo({ vault, rows: look.rows, choices: opts.choices ?? {}, link: hh, wl: hh, signal: opts.signal ?? SIGNAL(), progress: () => {}, roots: [ROOT] })
  return { rows: look.rows, out, leftOut: look.leftOut }
}

function rowFor(rows: CompareRow[], name: string): CompareRow {
  const row = rows.find((r) => r.rel === name)
  if (!row) throw new Error(`no row for ${name}`)
  return row
}

const ORIG = Buffer.from('ORIGINAL SAVE '.repeat(40))
const NEW = Buffer.from('HANDHELD PLAYED ON '.repeat(40))
const PUT = Buffer.from('COMPUTER PUT BACK '.repeat(40))

describe('the four answers', () => {
  it('decides by checksums only, with no common state meaning both sides changed', () => {
    expect(answerOf('a', 'a', 'a')).toBe('same')
    expect(answerOf('a', 'a', undefined)).toBe('same')
    expect(answerOf('b', null, undefined)).toBe('handheld-newer')
    expect(answerOf('b', 'a', 'a')).toBe('handheld-newer')
    expect(answerOf('a', 'b', 'a')).toBe('computer-newer')
    expect(answerOf('c', 'b', 'a')).toBe('both')
    expect(answerOf('b', 'c', 'a')).toBe('both')
    expect(answerOf('b', 'c', undefined)).toBe('both')
  })

  it('a wrong clock changes nothing: the answer follows the bytes, not the dates', async () => {
    const vault = vaultDir()
    const hh = new FakeHandheld()
    hh.set(ROOT, 'gba/Zelda.srm', ORIG, 1_700_000_000)
    hh.set(ROOT, 'gba/Mario.srm', ORIG, 1_700_000_000)
    await copyAll(hh, vault)
    // The handheld's clock says the year 2099 for the changed save and 1971 for the unchanged one.
    hh.set(ROOT, 'gba/Zelda.srm', NEW, 4_102_444_800)
    hh.set(ROOT, 'gba/Mario.srm', ORIG, 0)
    const { rows } = await compareOnce(hh, vault)
    expect(rowFor(rows, 'gba/Zelda.srm').answer).toBe('handheld-newer')
    expect(rowFor(rows, 'gba/Mario.srm').answer).toBe('same')
  })

  it('a save changed on both sides is "both", and nothing is preselected', async () => {
    const vault = vaultDir()
    const hh = new FakeHandheld()
    hh.set(ROOT, 'gba/Zelda.srm', ORIG)
    await copyAll(hh, vault)
    hh.set(ROOT, 'gba/Zelda.srm', NEW)
    await computerChanged(vault, KEY, ROOT, 'gba/Zelda.srm', PUT)
    const { rows, out } = await compareOnce(hh, vault)
    const row = rowFor(rows, 'gba/Zelda.srm')
    expect(row.answer).toBe('both')
    expect(out.results[row.id]).toBe('not-chosen')
    expect(hh.get(ROOT, 'gba/Zelda.srm')!.equals(NEW)).toBe(true)
    expect(choicesFor(rows, {}).notChosen.map((r) => r.id)).toEqual([row.id])
  })

  it('save states are left out unless ticked, and saves only on the computer are counted, not listed', async () => {
    const vault = vaultDir()
    const hh = new FakeHandheld()
    hh.set(ROOT, 'gba/Zelda.srm', ORIG)
    hh.set(ROOT, 'gba/Zelda.state1', ORIG)
    await copyAll(hh, vault)
    await computerChanged(vault, keyFor(ROOT, 'gba/Gone.srm'), ROOT, 'gba/Gone.srm', PUT)
    const left = await compareOnce(hh, vault)
    expect(left.rows.map((r) => r.rel)).toEqual(['gba/Zelda.srm'])
    expect(left.leftOut).toBe(1)
    const ticked = await compareOnce(hh, vault, { includeStates: true })
    expect(ticked.rows.map((r) => r.rel).sort()).toEqual(['gba/Zelda.srm', 'gba/Zelda.state1'])
  })

  it('a dropped check while looking stops with one reason and writes nothing', async () => {
    const vault = vaultDir()
    const hh = new FakeHandheld()
    hh.set(ROOT, 'gba/Zelda.srm', ORIG)
    await copyAll(hh, vault)
    hh.injectDrop({ op: 'sha256', at: 1, when: 'before' })
    const index = (await indexOf(vault, [ROOT])) as StoredIndex
    const look = await compareLook({ link: hh, listings: await listingsOf(hh, [ROOT]), index, includeStates: false, signal: SIGNAL() })
    expect(look).toEqual({ ok: false, reason: 'link' })
    expect(hh.get(ROOT, 'gba/Zelda.srm')!.equals(ORIG)).toBe(true)
  })
})

describe('the game check', () => {
  const list = (...rows: [number, string, number, string?][]) => rows.map(([id, name, parent, state]) => `${id} (${name}) ${state ?? 'S'} ${parent} 1 1 0 -1`).join('\n') + '\n'
  const quiet: [number, string, number][] = [[1, 'systemd', 0], [400, 'sshd', 1], [500, 'emulationstatio', 1], [501, 'emulationstatio', 500]]

  it('the menu alone is idle', () => {
    expect(runningFrom(list(...quiet))).toBe('idle')
  })
  it('knows emulators by the start of their name, whoever started them', () => {
    for (const name of ['retroarch', 'retroarch32', 'PPSSPPSDL', 'mupen64plus']) expect(runningFrom(list(...quiet, [900, name, 1]))).toBe('running')
  })
  it('anything the menu has started counts as a game, also an unknown emulator or a port', () => {
    expect(runningFrom(list(...quiet, [900, 'sh', 501], [901, 'my (odd) port', 900]))).toBe('running')
    expect(runningFrom(list(...quiet, [900, 'sh', 501, 'Z']))).toBe('idle')
  })
  it('a list without process 1 is not a whole list: unknown', () => {
    expect(runningFrom(list([400, 'sshd', 1], [410, 'sh', 400]))).toBe('unknown')
    expect(runningFrom('')).toBe('unknown')
    expect(runningFrom('not a list\n\n')).toBe('unknown')
  })
})

describe('copies and puts over the fake link', () => {
  it('copies a save the handheld changed, and the next look says same', async () => {
    const vault = vaultDir()
    const hh = new FakeHandheld()
    hh.set(ROOT, 'gba/Zelda.srm', ORIG)
    await copyAll(hh, vault)
    hh.set(ROOT, 'gba/Zelda.srm', NEW)
    const first = await compareOnce(hh, vault)
    expect(rowFor(first.rows, 'gba/Zelda.srm').answer).toBe('handheld-newer')
    expect(first.out.results[rowFor(first.rows, 'gba/Zelda.srm').id]).toBe('copied')
    const second = await compareOnce(hh, vault)
    expect(rowFor(second.rows, 'gba/Zelda.srm').answer).toBe('same')
    const index = (await indexOf(vault, [ROOT]))!
    expect(index.saves[KEY]!.versions.map((v) => v.sha256)).toEqual([sha(ORIG), sha(NEW)])
  })

  it('a computer-side change is put on the handheld: the handheld save is kept first, checked, and renamed in', async () => {
    const vault = vaultDir()
    const hh = new FakeHandheld()
    hh.set(ROOT, 'gba/Zelda.srm', ORIG)
    await copyAll(hh, vault)
    await computerChanged(vault, KEY, ROOT, 'gba/Zelda.srm', PUT)
    const { rows, out } = await compareOnce(hh, vault)
    const row = rowFor(rows, 'gba/Zelda.srm')
    expect(row.answer).toBe('computer-newer')
    expect(out.results[row.id]).toBe('written')
    expect(hh.get(ROOT, 'gba/Zelda.srm')!.equals(PUT)).toBe(true)
    // Nothing is left beside it: the temporary name was renamed, not copied.
    expect(hh.names().filter((n) => /\.tmp$/.test(n))).toEqual([])
    const index = (await indexOf(vault, [ROOT]))!
    expect(index.saves[KEY]!.common).toBe(sha(PUT))
    expect(index.saves[KEY]!.versions.map((v) => v.sha256)).toContain(sha(ORIG))
    const records = await listWrites(vault)
    expect(records.map((r) => r.state)).toEqual(['written'])
    expect(records[0]!.canUndo).toBe(true)
  })

  it('Undo puts the kept version back, byte for byte, and a second Undo says it is done', async () => {
    const vault = vaultDir()
    const hh = new FakeHandheld()
    hh.set(ROOT, 'gba/Zelda.srm', ORIG)
    await copyAll(hh, vault)
    await computerChanged(vault, KEY, ROOT, 'gba/Zelda.srm', PUT)
    const { rows, out } = await compareOnce(hh, vault)
    const id = out.recordIds[rowFor(rows, 'gba/Zelda.srm').id]!
    const record = (await readRecord(vault, id))!
    const ctx = await ctxFor(hh, vault)
    const undone = await undoRecord(ctx, record)
    expect(undone.outcome).toBe('written')
    expect(hh.get(ROOT, 'gba/Zelda.srm')!.equals(ORIG)).toBe(true)
    expect((await readRecord(vault, id))!.state).toBe('undone')
    expect((await undoRecord(await ctxFor(hh, vault), (await readRecord(vault, id))!)).outcome).toBe('undone-already')
    expect(hh.names().filter((n) => /\.tmp$/.test(n))).toEqual([])
    // After Undo the two sides agree again, so the next look says same.
    const after = await compareOnce(hh, vault)
    expect(rowFor(after.rows, 'gba/Zelda.srm').answer).toBe('same')
  })

  it('Undo refuses when the handheld changed after the put, and changes nothing', async () => {
    const vault = vaultDir()
    const hh = new FakeHandheld()
    hh.set(ROOT, 'gba/Zelda.srm', ORIG)
    await copyAll(hh, vault)
    await computerChanged(vault, KEY, ROOT, 'gba/Zelda.srm', PUT)
    const { rows, out } = await compareOnce(hh, vault)
    const record = (await readRecord(vault, out.recordIds[rowFor(rows, 'gba/Zelda.srm').id]!))!
    hh.set(ROOT, 'gba/Zelda.srm', NEW)
    const result = await undoRecord(await ctxFor(hh, vault), record)
    expect(result.outcome).toBe('changed')
    expect(hh.get(ROOT, 'gba/Zelda.srm')!.equals(NEW)).toBe(true)
  })

  it('a put is refused while a game runs, or while the handheld cannot say, and the save stays', async () => {
    for (const game of ['running', 'unknown'] as const) {
      const vault = vaultDir()
      const hh = new FakeHandheld()
      hh.set(ROOT, 'gba/Zelda.srm', ORIG)
      await copyAll(hh, vault)
      await computerChanged(vault, KEY, ROOT, 'gba/Zelda.srm', PUT)
      hh.game = game
      const { rows, out } = await compareOnce(hh, vault)
      expect(out.results[rowFor(rows, 'gba/Zelda.srm').id]).toBe('running')
      expect(hh.get(ROOT, 'gba/Zelda.srm')!.equals(ORIG)).toBe(true)
      expect(hh.names().filter((n) => /\.tmp$/.test(n))).toEqual([])
      expect(goMessage(out)).toMatch(/a game is running|could not be told/)
    }
  })

  it('a save changed after the preview is not replaced', async () => {
    const vault = vaultDir()
    const hh = new FakeHandheld()
    hh.set(ROOT, 'gba/Zelda.srm', ORIG)
    await copyAll(hh, vault)
    await computerChanged(vault, KEY, ROOT, 'gba/Zelda.srm', PUT)
    const index = (await indexOf(vault, [ROOT]))!
    const look = await compareLook({ link: hh, listings: await listingsOf(hh, [ROOT]), index, includeStates: false, signal: SIGNAL() })
    if (!look.ok) throw new Error('look')
    hh.set(ROOT, 'gba/Zelda.srm', NEW)
    const out = await compareGo({ vault, rows: look.rows, choices: {}, link: hh, wl: hh, signal: SIGNAL(), progress: () => {}, roots: [ROOT] })
    expect(out.results[look.rows[0]!.id]).toBe('changed')
    expect(hh.get(ROOT, 'gba/Zelda.srm')!.equals(NEW)).toBe(true)
  })

  it('a save that changes between the checks and the rename is not replaced', async () => {
    const vault = vaultDir()
    const hh = new FakeHandheld()
    hh.set(ROOT, 'gba/Zelda.srm', ORIG)
    await copyAll(hh, vault)
    await computerChanged(vault, KEY, ROOT, 'gba/Zelda.srm', PUT)
    const look = await lookRows(hh, vault)
    if (!look.ok) throw new Error(look.reason)
    // The third checksum of the put is the one just before the rename: the handheld's save changes right then.
    hh.beforeCall.set('hash#3', () => hh.set(ROOT, 'gba/Zelda.srm', NEW))
    const out = await compareGo({ vault, rows: look.rows, choices: {}, link: hh, wl: hh, signal: SIGNAL(), progress: () => {}, roots: [ROOT] })
    expect(out.results[look.rows[0]!.id]).toBe('changed')
    expect(hh.get(ROOT, 'gba/Zelda.srm')!.equals(NEW)).toBe(true)
    expect(hh.names().filter((n) => /\.tmp$/.test(n))).toEqual([])
  })

  it('looking changes nothing on the handheld or in the vault', async () => {
    const vault = vaultDir()
    const hh = new FakeHandheld()
    hh.set(ROOT, 'gba/Zelda.srm', ORIG)
    await copyAll(hh, vault)
    await computerChanged(vault, KEY, ROOT, 'gba/Zelda.srm', PUT)
    const dirs = (await storeDirs(vault))!
    const indexBefore = readFileSync(join(dirs.root, 'index.json'), 'utf8')
    const filesBefore = hh.names()
    await lookRows(hh, vault)
    await lookRows(hh, vault, true)
    expect(hh.names()).toEqual(filesBefore)
    expect(hh.get(ROOT, 'gba/Zelda.srm')!.equals(ORIG)).toBe(true)
    expect(readFileSync(join(dirs.root, 'index.json'), 'utf8')).toBe(indexBefore)
    expect(await listWrites(vault)).toEqual([])
  })

  it('a both-changed save goes the way the person chose, and only that way', async () => {
    const vault = vaultDir()
    const hh = new FakeHandheld()
    hh.set(ROOT, 'gba/Zelda.srm', ORIG)
    hh.set(ROOT, 'gba/Mario.srm', ORIG)
    await copyAll(hh, vault)
    hh.set(ROOT, 'gba/Zelda.srm', NEW)
    await computerChanged(vault, KEY, ROOT, 'gba/Zelda.srm', PUT)
    hh.set(ROOT, 'gba/Mario.srm', NEW)
    await computerChanged(vault, keyFor(ROOT, 'gba/Mario.srm'), ROOT, 'gba/Mario.srm', PUT)
    const look = await lookRows(hh, vault)
    if (!look.ok) throw new Error(look.reason)
    const zelda = rowFor(look.rows, 'gba/Zelda.srm')
    const mario = rowFor(look.rows, 'gba/Mario.srm')
    expect(zelda.answer).toBe('both')
    expect(mario.answer).toBe('both')
    const first = await compareGo({ vault, rows: look.rows, choices: { [zelda.id]: 'computer' }, link: hh, wl: hh, signal: SIGNAL(), progress: () => {}, roots: [ROOT] })
    expect(first.results[zelda.id]).toBe('written')
    expect(hh.get(ROOT, 'gba/Zelda.srm')!.equals(PUT)).toBe(true)
    expect(first.results[mario.id]).toBe('not-chosen')
    expect(hh.get(ROOT, 'gba/Mario.srm')!.equals(NEW)).toBe(true)
    // The other way: the handheld's version is copied, and the computer's is kept as a version.
    const second = await compareGo({ vault, rows: look.rows, choices: { [mario.id]: 'handheld' }, link: hh, wl: hh, signal: SIGNAL(), progress: () => {}, roots: [ROOT] })
    expect(second.results[mario.id]).toBe('copied')
    expect(hh.get(ROOT, 'gba/Mario.srm')!.equals(NEW)).toBe(true)
  })

  it('stopping before the first step changes nothing', async () => {
    const vault = vaultDir()
    const hh = new FakeHandheld()
    hh.set(ROOT, 'gba/Zelda.srm', ORIG)
    await copyAll(hh, vault)
    await computerChanged(vault, KEY, ROOT, 'gba/Zelda.srm', PUT)
    const stopped = new AbortController()
    const index = (await indexOf(vault, [ROOT]))!
    const look = await compareLook({ link: hh, listings: await listingsOf(hh, [ROOT]), index, includeStates: false, signal: SIGNAL() })
    if (!look.ok) throw new Error('look')
    stopped.abort()
    const out = await compareGo({ vault, rows: look.rows, choices: {}, link: hh, wl: hh, signal: stopped.signal, progress: () => {}, roots: [ROOT] })
    expect(out.status).toBe('stopped')
    expect(hh.get(ROOT, 'gba/Zelda.srm')!.equals(ORIG)).toBe(true)
  })

  it('a dropped connection at every step leaves the old save or the new one, never half and never none', async () => {
    const ops: Op[] = ['busy', 'hash', 'read', 'sha256', 'put', 'move', 'drop']
    let cases = 0
    for (const op of ops) {
      for (const when of ['before', 'after'] as const) {
        for (const at of [1, 2, 3]) {
          const vault = vaultDir()
          const hh = new FakeHandheld()
          hh.set(ROOT, 'gba/Zelda.srm', ORIG)
          await copyAll(hh, vault)
          await computerChanged(vault, KEY, ROOT, 'gba/Zelda.srm', PUT)
          hh.injectDrop({ op, at, when })
          const label = `${op} ${when} #${at}`
          const look = await lookRows(hh, vault)
          let written: boolean | null = null
          if (look.ok) {
            const out = await compareGo({ vault, rows: look.rows, choices: {}, link: hh, wl: hh, signal: SIGNAL(), progress: () => {}, roots: [ROOT] })
            written = out.results[rowFor(look.rows, 'gba/Zelda.srm').id] === 'written'
          }
          const now = hh.get(ROOT, 'gba/Zelda.srm')
          expect(now, label).toBeDefined()
          expect(now!.equals(ORIG) || now!.equals(PUT), label).toBe(true)
          if (written) expect(now!.equals(PUT), label).toBe(true)
          // The old save was kept on the computer before anything was replaced.
          const index = (await indexOf(vault, [ROOT]))!
          expect(index.saves[KEY]!.versions.map((v) => v.sha256), label).toContain(sha(ORIG))
          // A temporary name is left only when the cleanup itself was the call that dropped.
          const temps = hh.names().filter((n) => /\.tmp$/.test(n))
          if (op !== 'drop') expect(temps, label).toEqual([])
          cases += 1
        }
      }
    }
    expect(cases).toBe(42)
  })

  it('a damaged index stops the put before anything is changed', async () => {
    const vault = vaultDir()
    const hh = new FakeHandheld()
    hh.set(ROOT, 'gba/Zelda.srm', ORIG)
    await copyAll(hh, vault)
    await computerChanged(vault, KEY, ROOT, 'gba/Zelda.srm', PUT)
    const look = await lookRows(hh, vault)
    if (!look.ok) throw new Error(look.reason)
    const dirs = (await storeDirs(vault))!
    writeFileSync(join(dirs.root, 'index.json'), '{ damaged')
    await expect(loadIndex(dirs.root, [ROOT])).resolves.toBeNull()
    const out = await compareGo({ vault, rows: look.rows, choices: {}, link: hh, wl: hh, signal: SIGNAL(), progress: () => {}, roots: [ROOT] })
    expect(out.results[rowFor(look.rows, 'gba/Zelda.srm').id]).toBe('failed')
    expect(hh.get(ROOT, 'gba/Zelda.srm')!.equals(ORIG)).toBe(true)
    expect(hh.names().filter((n) => /\.tmp$/.test(n))).toEqual([])
  })

  it('runs under the folder lock, and a second run waits for the first', async () => {
    const vault = vaultDir()
    const dirs = (await storeDirs(vault))!
    const order: string[] = []
    const first = locked(dirs.root, async () => {
      order.push('a')
      await new Promise((r) => setTimeout(r, 30))
      order.push('a-end')
    })
    const second = locked(dirs.root, async () => {
      order.push('b')
    })
    await Promise.all([first, second])
    expect(order).toEqual(['a', 'a-end', 'b'])
  })
})

describe('the parts that check their input', () => {
  it('the real write link refuses any path that is not a save or one of our temporary names, before ssh is started', async () => {
    const link = sshWriteLink('/nonexistent-config-for-check', HANDHELD_ROOTS)
    expect(await link.put('/roms', '../etc/passwd', Buffer.from('x'), SIGNAL())).toBe('failed')
    expect(await link.put('/elsewhere', 'gba/.x.0badf00d.tmp', Buffer.from('x'), SIGNAL())).toBe('failed')
    expect(await link.put('/roms', 'gba/Zelda.srm', Buffer.from('x'), SIGNAL())).toBe('failed')
    expect(await link.move('/roms', 'gba/Zelda.srm', 'gba/Zelda.srm', SIGNAL())).toBe('failed')
    expect(await link.hash('/roms', 'gba/a\\b.srm', SIGNAL())).toEqual({ ok: false, reason: 'gone' })
  })

  it('lists the puts newest first, and leaves out a damaged record rather than showing it as fine', async () => {
    const vault = vaultDir()
    const hh = new FakeHandheld()
    hh.set(ROOT, 'gba/Zelda.srm', ORIG)
    await copyAll(hh, vault)
    await computerChanged(vault, KEY, ROOT, 'gba/Zelda.srm', PUT)
    await compareOnce(hh, vault)
    const dirs = (await storeDirs(vault))!
    writeFileSync(join(dirs.root, 'writes', '20990101-000000-aaaaaa.json'), '{ "id": 3 }')
    const list = await listWrites(vault)
    expect(list.length).toBe(1)
    expect(list[0]!.state).toBe('written')
  })

})

async function ctxFor(hh: FakeHandheld, vault: string): Promise<WriteCtx> {
  const dirs = (await storeDirs(vault))!
  const index = (await loadIndex(dirs.root, [ROOT]))!
  return { dirs, index, link: hh, wl: hh, signal: SIGNAL(), now: () => new Date() }
}

/* ---- The real links: a local sshd, with `ln` failing in PATH (as on exFAT or FAT32) ---- */

const canRun = (() => {
  if (process.platform === 'win32') return false
  if (!existsSync('/usr/sbin/sshd')) return false
  if (!existsSync('/run/sshd')) return false
  return spawnSync('ssh-keyscan', ['-h'], { encoding: 'utf8' }).error === undefined
})()
const why =
  process.platform === 'win32'
    ? 'Windows: this real-sshd test runs on Linux and macOS only'
    : !existsSync('/usr/sbin/sshd')
      ? 'OpenSSH server (sshd) is not installed here'
      : !existsSync('/run/sshd')
        ? 'sshd needs its privilege-separation folder /run/sshd, which is missing here (mkdir -p /run/sshd lets it run)'
        : 'an OpenSSH client tool is missing here'

describe.skipIf(!canRun)('over the real ssh links (local sshd)', () => {
  if (!canRun) {
    it.skip(`skipped, not run: ${why}`, () => {})
    return
  }
  let dir = ''
  let server: ChildProcess | null = null
  let configPath = ''
  let games = ''
  let vault = ''
  let runner: ChildProcess | null = null

  it('starts a local sshd, copies, puts, sees a running game, and undoes, all over the real links', async () => {
    dir = mkdtempSync(join(tmpdir(), 'compare-sshd-'))
    const hostKey = join(dir, 'host_ed25519')
    const clientKey = join(dir, 'client_ed25519')
    const keyGen = (file: string) => spawnSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', '', '-f', file])
    expect(keyGen(hostKey).status).toBe(0)
    expect(keyGen(clientKey).status).toBe(0)
    writeFileSync(join(dir, 'authorized_keys'), readFileSync(`${clientKey}.pub`))
    const noLinks = join(dir, 'no-links')
    mkdirSync(noLinks)
    writeFileSync(join(noLinks, 'ln'), '#!/bin/sh\necho "ln: Operation not permitted" >&2\nexit 1\n', { mode: 0o755 })
    const port = 20000 + Math.floor(Math.random() * 20000)
    const sshdConfig = join(dir, 'sshd_config')
    writeFileSync(
      sshdConfig,
      [
        `Port ${port}`,
        'ListenAddress 127.0.0.1',
        `HostKey ${hostKey}`,
        `PidFile ${join(dir, 'sshd.pid')}`,
        `AuthorizedKeysFile ${join(dir, 'authorized_keys')}`,
        'StrictModes no',
        'PubkeyAuthentication yes',
        'PasswordAuthentication no',
        'KbdInteractiveAuthentication no',
        'UsePAM no',
        'PermitRootLogin yes',
        'LogLevel ERROR',
        `SetEnv PATH=${noLinks}:/usr/bin:/bin`,
        ''
      ].join('\n')
    )
    server = spawn('/usr/sbin/sshd', ['-D', '-e', '-f', sshdConfig], { stdio: 'ignore' })
    let up = false
    for (let i = 0; i < 80 && !up; i += 1) {
      const scan = spawnSync('ssh-keyscan', ['-t', 'ed25519', '-p', String(port), '127.0.0.1'], { encoding: 'utf8' })
      up = scan.status === 0 && scan.stdout.includes('ssh-ed25519')
      if (!up) await new Promise((r) => setTimeout(r, 100))
    }
    expect(up).toBe(true)
    const hostPub = readFileSync(`${hostKey}.pub`, 'utf8').trim().split(/\s+/)
    const knownHostsPath = join(dir, 'known_hosts')
    writeFileSync(knownHostsPath, `[127.0.0.1]:${port} ssh-ed25519 ${hostPub[1]}\n`)
    configPath = join(dir, 'ssh-config')
    const made = configText({ keyPath: clientKey, knownHostsPath, address: '127.0.0.1', platform: process.platform, port, user: userInfo().username })
    expect(made.ok).toBe(true)
    if (made.ok) writeFileSync(configPath, made.text)

    games = join(dir, 'roms')
    mkdirSync(join(games, 'gba'), { recursive: true })
    writeFileSync(join(games, 'gba', 'Zelda.srm'), ORIG)
    vault = join(dir, 'vault')
    mkdirSync(vault)
    const read = sshLink(configPath)
    const roots = [games]
    const write = sshWriteLink(configPath, roots)

    // Copy the first save to the computer (a look and a copy, as the tool runs them).
    const look1 = await compareLook({ link: read, listings: await realListings(read, games), index: (await indexOf(vault, roots))!, includeStates: false, signal: SIGNAL() })
    if (!look1.ok) throw new Error(`look: ${look1.reason}`)
    const copy1 = await compareGo({ vault, rows: look1.rows, choices: {}, link: read, wl: write, signal: SIGNAL(), progress: () => {}, roots })
    expect(copy1.results[look1.rows[0]!.id]).toBe('copied')

    // The handheld plays on; the computer keeps its own version; the put must go through the real links.
    writeFileSync(join(games, 'gba', 'Zelda.srm'), NEW)
    await computerChanged(vault, keyFor(games, 'gba/Zelda.srm'), games, 'gba/Zelda.srm', PUT)
    const look2 = await compareLook({ link: read, listings: await realListings(read, games), index: (await indexOf(vault, roots))!, includeStates: false, signal: SIGNAL() })
    if (!look2.ok) throw new Error(`look2: ${look2.reason}`)
    expect(look2.rows[0]!.answer).toBe('both')

    // A game is running on the handheld: the put is refused and the file is untouched. `retroarch` is a script that waits.
    expect(await write.busy(SIGNAL())).toBe('idle')
    const bin = join(dir, 'bin')
    mkdirSync(bin)
    // A script keeps its own file name as the process name. A renamed copy of sleep doesn't run where it is part of one big program.
    writeFileSync(join(bin, 'retroarch'), '#!/bin/sh\nn=0\nwhile [ $n -lt 60 ]; do sleep 1; n=$((n + 1)); done\n')
    chmodSync(join(bin, 'retroarch'), 0o755)
    runner = spawn(join(bin, 'retroarch'), ['30'], { stdio: 'ignore', detached: true }) // its own session, as the menu's games are
    await new Promise((r) => setTimeout(r, 300))
    expect(await write.busy(SIGNAL())).toBe('running')
    const refused = await compareGo({ vault, rows: look2.rows, choices: { [look2.rows[0]!.id]: 'computer' }, link: read, wl: write, signal: SIGNAL(), progress: () => {}, roots })
    expect(refused.results[look2.rows[0]!.id]).toBe('running')
    expect(readFileSync(join(games, 'gba', 'Zelda.srm')).equals(NEW)).toBe(true)
    runner.kill()
    runner = null
    await new Promise((r) => setTimeout(r, 200))

    // With no game running: the put goes through, the file is one link and nothing is left beside it.
    const put = await compareGo({ vault, rows: look2.rows, choices: { [look2.rows[0]!.id]: 'computer' }, link: read, wl: write, signal: SIGNAL(), progress: () => {}, roots })
    const id = look2.rows[0]!.id
    expect(put.results[id]).toBe('written')
    expect(readFileSync(join(games, 'gba', 'Zelda.srm')).equals(PUT)).toBe(true)
    expect(statSync(join(games, 'gba', 'Zelda.srm')).nlink).toBe(1)
    expect(readdirSync(join(games, 'gba')).filter((n) => /\.tmp$/.test(n))).toEqual([])
    const rec = (await readRecord(vault, put.recordIds[id]!, roots))!
    expect(rec.state).toBe('written')

    // Undo puts the kept version back, byte for byte.
    const dirs = (await storeDirs(vault))!
    const ctx: WriteCtx = { dirs, index: (await loadIndex(dirs.root, roots))!, link: read, wl: write, signal: SIGNAL(), now: () => new Date() }
    const undo = await locked(dirs.root, async () => undoRecord(ctx, rec))
    expect(undo.outcome).toBe('written')
    expect(readFileSync(join(games, 'gba', 'Zelda.srm')).equals(NEW)).toBe(true)
    expect(readdirSync(join(games, 'gba')).filter((n) => /\.tmp$/.test(n))).toEqual([])
    expect(await read.sha256('gba/Zelda.srm', games, SIGNAL())).toEqual({ ok: true, sha256: sha(NEW) })
  }, 120_000)

  it('stops the local sshd', () => {
    if (runner?.pid) runner.kill()
    if (server?.pid) server.kill()
    server = null
    if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true })
    expect(existsSync(dir)).toBe(false)
  })
})

/** The listing of one folder over the real link, read the way the tool reads it. */
async function realListings(link: ReturnType<typeof sshLink>, root: string): Promise<ListingParse[]> {
  const listed = await link.list(root, SIGNAL())
  if (!listed.ok) throw new Error(`list: ${listed.reason}`)
  return [parseListing(listed.data, root)]
}
