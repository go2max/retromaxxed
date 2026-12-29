import { createHash } from 'node:crypto'
import { readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { listChanges, undoChange } from '../src/core/changes'
import { applyRestore, planRestore } from '../src/core/save-restore'
import { keyOf } from '../src/core/save-list'
import { keepSaves, vaultIndexOf } from '../src/core/save-vault'
import {
  addSharedToCard,
  checkPickedGame,
  checkSharedBytes,
  forgetPlanned,
  openSharedFile,
  planNote,
  planShare,
  readPlanned,
  saveAbout,
  savesCsv,
  type OpenView
} from '../src/core/save-share'
import { buildZip, crc32, readZip } from '../src/core/share-zip'
import { buildSavesView } from '../src/core/saves-view'
import { csvCell, noteProblem, normalizeTitle, parseShareDoc, SHARE_FORMAT } from '../src/core/share-format'
import { cleanup, makeCard, paramSfo, put, type CardFixture } from './saves-helpers'

/*
 * Sharing a save: the zip reader, the file's rules, the spreadsheet, and the whole way through two cards. Every card
 * here is a temp folder. Nothing touches a real disk.
 */

const LIMITS = { maxFileBytes: 1 << 20, maxTotalBytes: 1 << 20, maxEntries: 10, maxZipBytes: 1 << 20 }
const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex')

let made: CardFixture[] = []
let scratch: string[] = []

async function card(name: string): Promise<CardFixture> {
  const fx = await makeCard(name)
  made.push(fx)
  return fx
}

/** Writes a file the test can open, under the card's own temp root. */
async function fileOf(fx: CardFixture, name: string, data: Buffer): Promise<string> {
  const path = join(fx.root, name)
  await writeFile(path, data)
  scratch.push(path)
  return path
}

/** Takes the bytes of the last prepared file and writes them to a temp file. */
async function writePrepared(fx: CardFixture, planId: string, name = 'shared.zip'): Promise<string> {
  const planned = readPlanned(planId)
  if (!planned) throw new Error('no prepared file')
  forgetPlanned(planId)
  return fileOf(fx, name, planned.bytes)
}

/** A shared file built by hand, for the cases that need a file that is wrong on purpose. */
function handMade(json: Record<string, unknown>, saves: { rel: string; data: Buffer }[]): Buffer {
  return buildZip([
    { name: 'share.json', data: Buffer.from(JSON.stringify(json), 'utf8') },
    ...saves.map((s) => ({ name: `save/${s.rel}`, data: s.data }))
  ])
}

const ROM = Buffer.from('ROM bytes for Zelda')
const SAVE1 = Buffer.from('save one: 0xDEADBEEF')

/** A card with Zelda on it and one save of it, kept in the vault. */
async function cardWithSave(name = 'Card A'): Promise<CardFixture> {
  const fx = await card(name)
  await put(fx.games, 'gba/Zelda.gba', ROM)
  await put(fx.games, 'gba/Zelda.srm', SAVE1)
  const kept = await keepSaves(fx.drive, fx.vault)
  expect(kept.status).toBe('kept')
  return fx
}

function keyOnCard(fx: CardFixture, folder: string, group: string): string {
  return keyOf(fx.drive.partitions[0]!.label!, folder, group)
}

async function snapshotOf(dir: string): Promise<string[]> {
  const out: string[] = []
  const walk = async (base: string, rel: string) => {
    for (const entry of await readdir(base, { withFileTypes: true })) {
      const abs = join(base, entry.name)
      const next = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) await walk(abs, next)
      else out.push(`${next}:${(await stat(abs)).size}:${sha(await readFile(abs))}`)
    }
  }
  await walk(dir, '')
  return out.sort()
}

beforeEach(() => {
  made = []
  scratch = []
})

afterEach(async () => {
  for (const fx of made) await cleanup(fx.root)
})

describe('the zip reader', () => {
  it('reads back what was written', () => {
    const zip = buildZip([
      { name: 'share.json', data: Buffer.from('{}') },
      { name: 'save/a.srm', data: Buffer.from('x') }
    ])
    const read = readZip(zip, LIMITS)
    expect(read.ok).toBe(true)
    if (read.ok) expect(read.entries.map((e) => e.name)).toEqual(['share.json', 'save/a.srm'])
  })

  it('refuses a damaged file, and a cut-off one', () => {
    const zip = buildZip([{ name: 'save/a.srm', data: Buffer.from('some save bytes '.repeat(50)) }])
    const flipped = Buffer.from(zip)
    flipped[60] = flipped[60]! ^ 0xff
    expect(readZip(flipped, LIMITS).ok).toBe(false)
    expect(readZip(zip.subarray(0, zip.length - 40), LIMITS).ok).toBe(false)
    expect(readZip(Buffer.from('not a zip at all, just words'), LIMITS).ok).toBe(false)
  })

  it('refuses a file that claims a small size but unpacks large, before it fills memory', () => {
    const zip = buildZip([{ name: 'save/big.srm', data: Buffer.alloc(2_000_000, 0x41) }])
    const central = zip.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]))
    zip.writeUInt32LE(100, 22) // size in the local header
    zip.writeUInt32LE(100, central + 24) // size in the central directory
    const read = readZip(zip, { ...LIMITS, maxTotalBytes: 10_000_000, maxFileBytes: 10_000_000 })
    expect(read.ok).toBe(false)
  })

  it('refuses when the claimed sizes add up to more than the limit, before unpacking', () => {
    const zip = buildZip([
      { name: 'save/a.srm', data: Buffer.alloc(600_000, 1) },
      { name: 'save/b.srm', data: Buffer.alloc(600_000, 2) }
    ])
    expect(readZip(zip, LIMITS).ok).toBe(false)
  })

  it('refuses too many files, names that differ only in case, folders, and locked entries', () => {
    expect(readZip(buildZip([{ name: 'a', data: Buffer.from('1') }, { name: 'b', data: Buffer.from('2') }]), { ...LIMITS, maxEntries: 1 }).ok).toBe(false)
    expect(readZip(buildZip([{ name: 'save/Mario.srm', data: Buffer.from('1') }, { name: 'save/mario.SRM', data: Buffer.from('2') }]), LIMITS).ok).toBe(false)
    expect(readZip(buildZip([{ name: 'save/', data: Buffer.alloc(0) }]), LIMITS).ok).toBe(false)
    const locked = buildZip([{ name: 'a.srm', data: Buffer.from('1') }])
    locked.writeUInt16LE(1, locked.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])) + 8)
    expect(readZip(locked, LIMITS).ok).toBe(false)
  })

  it('has the standard CRC-32 for a known input', () => {
    expect(crc32(Buffer.from('123456789'))).toBe(0xcbf43926)
  })
})

describe('the shared file rules', () => {
  const save = { kind: 'in-game', stem: 'Zelda', files: [{ rel: 'Zelda.srm', bytes: 3, sha256: 'a'.repeat(64) }] }
  const base = () => ({
    format: 1,
    kind: 'save-share',
    made: '2026-01-02T03:04:05.000Z',
    console: 'Game Boy Advance',
    game: { title: 'Zelda', bytes: null, sha256: null },
    save: JSON.parse(JSON.stringify(save)),
    details: { emulator: 'mGBA', future: { kept: true } },
    notes: [{ nick: 'Sam', date: '2026-01-02', text: 'first', future: 1 }]
  })

  it('reads a good file and keeps what it does not know', () => {
    const parsed = parseShareDoc(JSON.stringify(base()))
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.doc.details.future).toEqual({ kept: true })
      expect(parsed.doc.notes[0]!.future).toBe(1)
      expect(parsed.doc.raw.format).toBe(1)
    }
  })

  it('accepts a file from a newer format, and refuses a format number that is not one', () => {
    expect(parseShareDoc(JSON.stringify({ ...base(), format: SHARE_FORMAT + 3 })).ok).toBe(true)
    expect(parseShareDoc(JSON.stringify({ ...base(), format: 0 })).ok).toBe(false)
    expect(parseShareDoc(JSON.stringify({ ...base(), format: 'one' })).ok).toBe(false)
  })

  it('refuses names Windows cannot hold, names that climb out of the folder, and names that do not match the game', () => {
    const withFile = (rel: string) => JSON.stringify({ ...base(), save: { ...save, files: [{ rel, bytes: 3, sha256: 'a'.repeat(64) }] } })
    expect(parseShareDoc(withFile('Zelda:x.srm')).ok).toBe(false)
    expect(parseShareDoc(withFile('../Zelda.srm')).ok).toBe(false)
    expect(parseShareDoc(withFile('CON.srm')).ok).toBe(false)
    expect(parseShareDoc(withFile('Other.srm')).ok).toBe(false)
    expect(parseShareDoc(withFile('Zelda.srm')).ok).toBe(true)
  })

  it('refuses a file that is not a shared save or has no game', () => {
    expect(parseShareDoc(JSON.stringify({ ...base(), kind: 'something' })).ok).toBe(false)
    expect(parseShareDoc(JSON.stringify({ ...base(), game: undefined })).ok).toBe(false)
    expect(parseShareDoc('{ this is not json').ok).toBe(false)
  })

  it('keeps notes with commas, quotes, line breaks, emoji, HTML and formulas exactly as typed', () => {
    const text = '<a href="https://example.com">go</a> =1+1, "quoted"\nsecond line 😀 @SUM(A1)'
    expect(noteProblem({ nick: 'Sam', date: '2026-01-02', text })).toBeNull()
    expect(noteProblem({ nick: 'Sam, "Jo"', date: '2026-01-02', text: 'ok' })).toBeNull()
  })

  it('refuses control characters and direction-changing characters in notes, and text that is too long', () => {
    expect(noteProblem({ nick: 'Sam', date: '2026-01-02', text: 'bell\u0007' })).not.toBeNull()
    expect(noteProblem({ nick: 'Sam', date: '2026-01-02', text: 'evil\u202Etxt' })).not.toBeNull()
    expect(noteProblem({ nick: 'Sa\u2066m', date: '2026-01-02', text: 'ok' })).not.toBeNull()
    expect(noteProblem({ nick: 'Sam', date: '2026-01-02', text: 'é'.repeat(1000) })).toBeNull()
    expect(noteProblem({ nick: 'Sam', date: '2026-01-02', text: 'é'.repeat(1001) })).not.toBeNull()
    expect(noteProblem({ nick: 'Sam', date: 'yesterday', text: 'ok' })).not.toBeNull()
  })

  it('writes spreadsheet cells so a formula cannot run and quoting survives', () => {
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`)
    expect(csvCell('+1')).toBe("'+1")
    expect(csvCell('-Zelda')).toBe("'-Zelda")
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)")
    expect(csvCell('a,b')).toBe('"a,b"')
    expect(csvCell('say "hi"')).toBe('"say ""hi"""')
    expect(csvCell('one\ntwo')).toBe('"one\ntwo"')
    expect(csvCell(-3)).toBe('-3')
    expect(csvCell(null)).toBe('')
    expect(csvCell('Pok\u00e9mon'.normalize('NFD'))).toBe('Pok\u00e9mon'.normalize('NFC'))
  })

  it('matches titles without regard to accents or case', () => {
    expect(normalizeTitle('Pok\u00e9mon Red'.normalize('NFD'))).toBe(normalizeTitle('pokémon  red'))
    expect(normalizeTitle('Zelda')).not.toBe(normalizeTitle('Zelda II'))
  })
})

describe('sharing one save and taking it back', () => {
  it('makes one file with the save, its console and its game, and holds no card, folder or computer names', async () => {
    const a = await cardWithSave('Pat Stone card')
    const key = keyOnCard(a, 'gba', 'Zelda.srm')
    const plan = await planShare(a.drive, a.vault, key)
    expect(plan.ok).toBe(true)
    if (!plan.ok) return
    const names = plan.preview.entries.map((e) => e.name)
    expect(names).toEqual(['share.json', 'save/Zelda.srm'])
    expect(plan.preview.json).toContain('Game Boy Advance')
    for (const private_ of [a.root, 'Pat Stone', 'Pat Stone card', 'EASYROMS', 'gba/', '/tmp']) {
      expect(plan.preview.json).not.toContain(private_)
    }
    expect(plan.preview.warnings.join(' ')).toMatch(/name the player typed/)
  })

  it('opens on another card with the same game under another file name, and the save is byte-identical after it is put back', async () => {
    const a = await cardWithSave()
    const key = keyOnCard(a, 'gba', 'Zelda.srm')
    const plan = await planShare(a.drive, a.vault, key)
    if (!plan.ok) throw new Error(plan.reason)
    const zip = await writePrepared(a, plan.preview.planId)

    // Card B has the same game under another file name, and a gamelist that says it is "Zelda".
    const b = await card('Card B')
    await put(b.games, 'gba/Zelda Hack.gba', ROM)
    await put(b.games, 'gba/gamelist.xml', '<?xml version="1.0"?><gameList><game><path>./Zelda Hack.gba</path><name>Zelda</name></game></gameList>')
    const opened = await openSharedFile(b.drive, zip)
    expect(opened.ok).toBe(true)
    if (!opened.ok) return
    expect(opened.view.card.state).toBe('present')
    expect(opened.view.card.state === 'present' && opened.view.card.checksum).toBe('same')

    const before = await snapshotOf(b.games)
    const added = await addSharedToCard(b.drive, b.vault, opened.view.openId, false)
    expect(added.ok).toBe(true)
    if (!added.ok) return
    // Looking and adding change nothing on the card.
    expect(await snapshotOf(b.games)).toEqual(before)

    const previewed = await planRestore(b.drive, b.vault, [{ key: added.key, versionId: added.versionId }])
    expect(previewed!.items).toHaveLength(1)
    expect(previewed!.items[0]!.files.map((f) => f.path)).toEqual(['Zelda Hack.srm'])
    const restored = await applyRestore(b.drive, b.vault, previewed!.planId)
    const outcome = restored.parts[0]!.outcome
    expect(outcome.status).toBe('done')
    expect(await readFile(join(b.games, 'gba', 'Zelda Hack.srm'))).toEqual(SAVE1)

    const changeId = (outcome as { changeId: string }).changeId
    expect((await listChanges(b.drive)).some((c) => c.id === changeId)).toBe(true)
    expect((await undoChange(b.drive, changeId)).status).toBe('done')
    expect(await readdir(join(b.games, 'gba'))).not.toContain('Zelda Hack.srm')
  })

  it('shows that a game file differs before anything is added, and adds it only when the person says so', async () => {
    const a = await cardWithSave()
    const plan = await planShare(a.drive, a.vault, keyOnCard(a, 'gba', 'Zelda.srm'))
    if (!plan.ok) throw new Error(plan.reason)
    const zip = await writePrepared(a, plan.preview.planId)
    const b = await card('Card B')
    await put(b.games, 'gba/Zelda.gba', 'a different ROM')
    const opened = await openSharedFile(b.drive, zip)
    if (!opened.ok) throw new Error(opened.reason)
    expect(opened.view.card.state === 'present' && opened.view.card.checksum).toBe('different')
    expect((await addSharedToCard(b.drive, b.vault, opened.view.openId, false)).ok).toBe(false)
    expect((await addSharedToCard(b.drive, b.vault, opened.view.openId, true)).ok).toBe(true)
  })

  it('does not add a save for a game that is not on the card, and says why', async () => {
    const a = await cardWithSave()
    const plan = await planShare(a.drive, a.vault, keyOnCard(a, 'gba', 'Zelda.srm'))
    if (!plan.ok) throw new Error(plan.reason)
    const zip = await writePrepared(a, plan.preview.planId)
    const c = await card('Card C')
    await put(c.games, 'gba/Metroid.gba', 'other game')
    const opened = await openSharedFile(c.drive, zip)
    if (!opened.ok) throw new Error(opened.reason)
    expect(opened.view.card.state).toBe('missing')
    const added = await addSharedToCard(c.drive, c.vault, opened.view.openId, true)
    expect(added.ok).toBe(false)
    if (!added.ok) expect(added.reason).toMatch(/isn't on the card/)
    expect(await vaultIndexOf(c.drive, c.vault)).toBeNull()
  })

  it('keeps an existing save: the card copy is kept before a put-back, so it can be put back too', async () => {
    const a = await cardWithSave()
    const plan = await planShare(a.drive, a.vault, keyOnCard(a, 'gba', 'Zelda.srm'))
    if (!plan.ok) throw new Error(plan.reason)
    const zip = await writePrepared(a, plan.preview.planId)
    const b = await card('Card B')
    await put(b.games, 'gba/Zelda.gba', ROM)
    await put(b.games, 'gba/Zelda.srm', Buffer.from('my own save'))
    expect((await keepSaves(b.drive, b.vault)).status).toBe('kept')
    const opened = await openSharedFile(b.drive, zip)
    if (!opened.ok) throw new Error(opened.reason)
    const added = await addSharedToCard(b.drive, b.vault, opened.view.openId, false)
    if (!added.ok) throw new Error(added.reason)
    const previewed = await planRestore(b.drive, b.vault, [{ key: added.key, versionId: added.versionId }])
    const restored = await applyRestore(b.drive, b.vault, previewed!.planId)
    expect(restored.parts[0]!.outcome.status).toBe('done')
    expect(await readFile(join(b.games, 'gba', 'Zelda.srm'))).toEqual(SAVE1)
    const kept = await vaultIndexOf(b.drive, b.vault)
    const versions = Object.values(kept!.index.saves).flatMap((r) => r.versions)
    expect(versions.some((v) => v.files[0]!.sha256 === sha('my own save'))).toBe(true)
  })

  it('refuses a file whose save does not match its checksum, and writes nothing into the vault', async () => {
    const real = await cardWithSave()
    const plan = await planShare(real.drive, real.vault, keyOnCard(real, 'gba', 'Zelda.srm'))
    if (!plan.ok) throw new Error(plan.reason)
    const doc = JSON.parse(plan.preview.json)
    const tampered = handMade(doc, [{ rel: 'Zelda.srm', data: Buffer.from('changed by someone') }])
    const path = await fileOf(real, 'tampered.zip', tampered)
    const b = await card('Card B')
    await put(b.games, 'gba/Zelda.gba', ROM)
    const opened = await openSharedFile(b.drive, path)
    expect(opened.ok).toBe(false)
    if (!opened.ok) expect(opened.reason).toMatch(/checksum/)
    expect(await vaultIndexOf(b.drive, b.vault)).toBeNull()
  })

  it('refuses a damaged zip, a zip that claims small but unpacks large, and a file that is not a shared save', async () => {
    const a = await cardWithSave()
    const plan = await planShare(a.drive, a.vault, keyOnCard(a, 'gba', 'Zelda.srm'))
    if (!plan.ok) throw new Error(plan.reason)
    const good = readPlanned(plan.preview.planId)!.bytes
    const cut = await fileOf(a, 'cut.zip', good.subarray(0, good.length - 60))
    expect((await openSharedFile(a.drive, cut)).ok).toBe(false)

    const bomb = buildZip([{ name: 'share.json', data: Buffer.alloc(0) }, { name: 'save/Zelda.srm', data: Buffer.alloc(3_000_000, 0) }])
    const central = bomb.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]))
    bomb.writeUInt32LE(10, central + 24)
    const bombPath = await fileOf(a, 'bomb.zip', bomb)
    const bombed = await openSharedFile(a.drive, bombPath)
    expect(bombed.ok).toBe(false)

    const notShare = await fileOf(a, 'other.zip', buildZip([{ name: 'hello.txt', data: Buffer.from('hi') }]))
    expect((await openSharedFile(a.drive, notShare)).ok).toBe(false)
  })

  it('adds a note on a copy of the file, earlier notes stay in order, and the third person sees all of them', async () => {
    const a = await cardWithSave()
    const plan = await planShare(a.drive, a.vault, keyOnCard(a, 'gba', 'Zelda.srm'))
    if (!plan.ok) throw new Error(plan.reason)
    const zip0 = await writePrepared(a, plan.preview.planId, 'first.zip')

    const second = await openSharedFile(null, zip0)
    if (!second.ok) throw new Error(second.reason)
    const n1 = planNote(second.view.openId, 'Sam', 'Boss is next, <b>bold</b>, =2+2', '2026-03-01')
    if (!n1.ok) throw new Error(n1.reason)
    const zip1 = await writePrepared(a, n1.preview.planId, 'second.zip')

    const third = await openSharedFile(null, zip1)
    if (!third.ok) throw new Error(third.reason)
    // Same date on purpose: the order of the notes must still be the order they were added in.
    const n2 = planNote(third.view.openId, 'Jo', 'Got it, "thanks"\nline two 😀', '2026-03-01')
    if (!n2.ok) throw new Error(n2.reason)
    const zip2 = await writePrepared(a, n2.preview.planId, 'third.zip')

    const last = await openSharedFile(null, zip2)
    if (!last.ok) throw new Error(last.reason)
    const view: OpenView = last.view
    expect(view.notes.map((n) => n.nick)).toEqual(['Sam', 'Jo'])
    expect(view.notes[0]!.text).toBe('Boss is next, <b>bold</b>, =2+2')
    expect(view.notes[1]!.text).toBe('Got it, "thanks"\nline two 😀')
    expect(view.files).toBe(1)
    expect(view.bytes).toBe(SAVE1.length)
  })

  it('shows a plain warning that the app cannot prove who wrote a note', async () => {
    const a = await cardWithSave()
    const plan = await planShare(a.drive, a.vault, keyOnCard(a, 'gba', 'Zelda.srm'))
    if (!plan.ok) throw new Error(plan.reason)
    const zip = await writePrepared(a, plan.preview.planId)
    const opened = await openSharedFile(null, zip)
    if (!opened.ok) throw new Error(opened.reason)
    expect(opened.view.warnings.join(' ')).toMatch(/cannot prove who wrote a note/)
    expect(opened.view.warnings.filter((w) => w.includes('prove who wrote')).length).toBe(1)
  })

  it('keeps the person\'s own details and notes, and puts them in a file they share', async () => {
    const a = await cardWithSave()
    const key = keyOnCard(a, 'gba', 'Zelda.srm')
    const set = await saveAbout(a.drive, a.vault, key, {
      details: { emulator: 'mGBA 0.10', progress: 'before the last boss', tags: ['100%'] },
      notes: [{ nick: 'Pat', date: '2026-02-02', text: 'my own note' }]
    })
    expect(set.ok).toBe(true)
    const plan = await planShare(a.drive, a.vault, key)
    if (!plan.ok) throw new Error(plan.reason)
    const doc = JSON.parse(plan.preview.json)
    expect(doc.details.emulator).toBe('mGBA 0.10')
    expect(doc.notes[0].text).toBe('my own note')
  })

  it('refuses details that are too long or that hold control characters', async () => {
    const a = await cardWithSave()
    const key = keyOnCard(a, 'gba', 'Zelda.srm')
    expect((await saveAbout(a.drive, a.vault, key, { details: { emulator: 'x'.repeat(200) }, notes: [] })).ok).toBe(false)
    expect((await saveAbout(a.drive, a.vault, key, { details: { progress: 'a\u0007' }, notes: [] })).ok).toBe(false)
  })

  it('exports the save list as a spreadsheet with no paths, card name or folder names, and cannot be run as formulas', async () => {
    const a = await cardWithSave('Secret card name')
    await put(a.games, 'gba/=evil.gba', ROM)
    await put(a.games, 'gba/=evil.srm', SAVE1)
    await keepSaves(a.drive, a.vault)
    const csv = await savesCsv(a.drive, a.vault)
    expect(csv).not.toBeNull()
    expect(csv!.text.startsWith('\uFEFF')).toBe(true)
    expect(csv!.text).toContain("'=evil")
    expect(csv!.text).not.toContain('Secret card name')
    expect(csv!.text).not.toContain(a.root)
    expect(csv!.text.split('\r\n')[0]).toMatch(/^\uFEFFConsole,Game,Kind/)
  })

  it('still shares a save when the card has ten thousand games on it', async () => {
    const a = await cardWithSave()
    // In groups: Windows refuses thousands of files open at once.
    for (let from = 0; from < 10_000; from += 200) {
      await Promise.all(Array.from({ length: 200 }, (_, i) => put(a.games, `gba/Game ${from + i}.gba`, '')))
    }
    const plan = await planShare(a.drive, a.vault, keyOnCard(a, 'gba', 'Zelda.srm'))
    expect(plan.ok).toBe(true)
  }, 120_000)
})

describe('the rules added after review', () => {
  // A stranger's save added to a card where the person has their own save of the same game.
  async function sharedOverOwn() {
    const a = await cardWithSave()
    const plan = await planShare(a.drive, a.vault, keyOnCard(a, 'gba', 'Zelda.srm'))
    if (!plan.ok) throw new Error(plan.reason)
    const zip = await writePrepared(a, plan.preview.planId)
    const b = await card('Card B')
    await put(b.games, 'gba/Zelda.gba', ROM)
    await put(b.games, 'gba/Zelda.srm', Buffer.from('my own save'))
    expect((await keepSaves(b.drive, b.vault)).status).toBe('kept')
    const opened = await openSharedFile(b.drive, zip)
    if (!opened.ok) throw new Error(opened.reason)
    const added = await addSharedToCard(b.drive, b.vault, opened.view.openId, false)
    if (!added.ok) throw new Error(added.reason)
    return { b, key: added.key, versionId: added.versionId }
  }

  it('never picks a version from a shared file on its own: sharing and the Saves tab keep the person\'s own save', async () => {
    const { b, key, versionId } = await sharedOverOwn()
    // The shared version is the newest one in the vault, but the person's own save is still what gets shared.
    const newest = (await vaultIndexOf(b.drive, b.vault))!.index.saves[key]!.versions.at(-1)!
    expect(newest.id).toBe(versionId)
    expect(newest.from).toBe('shared')
    const plan = await planShare(b.drive, b.vault, key)
    if (!plan.ok) throw new Error(plan.reason)
    const shared = JSON.parse(plan.preview.json)
    expect(shared.save.files[0].sha256).toBe(sha(Buffer.from('my own save')))
    const view = await buildSavesView(b.drive, b.vault)
    expect(view!.saves.find((r) => r.id === key)!.newestGoodId).not.toBe(versionId)
  })

  it('keeps the card\'s own save when the card holds the shared one, and adds it as the person\'s own version', async () => {
    const { b, key, versionId } = await sharedOverOwn()
    // The card still holds the person's own save, so keeping changes nothing.
    expect((await keepSaves(b.drive, b.vault)).added).toBe(0)
    // Put the shared save on the card, then keep: the card now holds it, and it is added as the person's own.
    const previewed = await planRestore(b.drive, b.vault, [{ key, versionId }])
    expect((await applyRestore(b.drive, b.vault, previewed!.planId)).parts[0]!.outcome.status).toBe('done')
    expect((await keepSaves(b.drive, b.vault)).added).toBe(1)
    const own = (await vaultIndexOf(b.drive, b.vault))!.index.saves[key]!.versions.filter((v) => v.from !== 'shared')
    expect(own.at(-1)!.files[0]!.sha256).toBe(sha(SAVE1))
  })

  it('refuses a file whose name only starts like the game: "Zelda" with "Zelda 2.srm" belongs to another game', () => {
    const base = (files: { rel: string; bytes: number; sha256: string }[]) =>
      JSON.stringify({
        format: 1,
        kind: 'save-share',
        made: '2026-01-02T03:04:05.678Z',
        console: 'Game Boy Advance',
        game: { title: 'Zelda', bytes: null, sha256: null },
        save: { kind: 'in-game', stem: 'Zelda', files }
      })
    const file = (rel: string) => ({ rel, bytes: 1, sha256: 'a'.repeat(64) })
    expect(parseShareDoc(base([file('Zelda 2.srm')])).ok).toBe(false)
    expect(parseShareDoc(base([file('Zelda.srm')])).ok).toBe(true)
    // Kinds come from the names, and only known kinds are read.
    const withKind = (kind: string, rel: string) =>
      JSON.stringify({ format: 1, kind: 'save-share', made: '2026-01-02T03:04:05.678Z', console: 'Game Boy Advance', game: { title: 'Zelda', bytes: null, sha256: null }, save: { kind, stem: 'Zelda', files: [file(rel)] } })
    expect(parseShareDoc(withKind('save-state', 'Zelda.srm')).ok).toBe(false)
    expect(parseShareDoc(withKind('weird', 'Zelda.srm')).ok).toBe(false)
    // Two files that belong to two different saves are refused.
    expect(parseShareDoc(base([file('Zelda.srm'), file('Zelda.state1')])).ok).toBe(false)
  })

  it('refuses a PSP save with no readable PARAM.SFO, deeper folders than PSP saves use, and program files', () => {
    const folder = 'ULUS12345'
    const make = (saves: { rel: string; data: Buffer }[]) =>
      handMade(
        { format: 1, kind: 'save-share', made: '2026-01-02T03:04:05.678Z', console: 'PSP', game: { title: 'Game', bytes: null, sha256: null }, save: { kind: 'psp-save', folder, files: saves.map((s) => ({ rel: s.rel, bytes: s.data.length, sha256: sha(s.data) })) } },
        saves
      )
    const { readZip: read } = { readZip }
    void read
    const sfo = paramSfo('Game')
    const ok = checkSharedBytes(make([{ rel: `${folder}/PARAM.SFO`, data: sfo }, { rel: `${folder}/DATA.BIN`, data: Buffer.from('save data') }]))
    expect(ok.ok).toBe(true)
    expect(checkSharedBytes(make([{ rel: `${folder}/DATA.BIN`, data: Buffer.from('save data') }])).ok).toBe(false)
    expect(checkSharedBytes(make([{ rel: `${folder}/PARAM.SFO`, data: Buffer.from('not sfo') }])).ok).toBe(false)
    expect(checkSharedBytes(make([{ rel: `${folder}/PARAM.SFO`, data: sfo }, { rel: `${folder}/a/b/c/d.bin`, data: Buffer.from('x') }])).ok).toBe(false)
    expect(checkSharedBytes(make([{ rel: `${folder}/PARAM.SFO`, data: sfo }, { rel: `${folder}/run.pbp`, data: Buffer.from('x') }])).ok).toBe(false)
    expect(checkSharedBytes(make([{ rel: `${folder}/PARAM.SFO`, data: sfo }, { rel: `${folder}/DATA.BIN`, data: Buffer.from('\x7fELF program') }])).ok).toBe(false)
  })

  it('refuses a file made by something that is not toISOString, and never shows a name from the zip in a message', async () => {
    const json = (made: string) => JSON.stringify({ format: 1, kind: 'save-share', made, console: 'Game Boy Advance', game: { title: 'Zelda', bytes: null, sha256: null }, save: { kind: 'in-game', stem: 'Zelda', files: [{ rel: 'Zelda.srm', bytes: 1, sha256: 'a'.repeat(64) }] } })
    expect(parseShareDoc(json('Tuesday, a long comment')).ok).toBe(false)
    expect(parseShareDoc(json('2026-01-02')).ok).toBe(false)
    expect(parseShareDoc(json('2026-01-02T03:04:05.678Z')).ok).toBe(true)

    const zip = buildZip([{ name: 'secret-name.srm', data: Buffer.from('damaged data here '.repeat(20)) }])
    zip[40] = zip[40]! ^ 0xff
    const fx = await card('Name card')
    const path = await fileOf(fx, 'named.zip', zip)
    const opened = await openSharedFile(null, path)
    expect(opened.ok).toBe(false)
    if (!opened.ok) expect(opened.reason).not.toContain('secret-name')
  })

  it('refuses a shared file that the app would not be able to open, before it is written', async () => {
    const a = await cardWithSave()
    const big = Buffer.alloc(17 * 1024 * 1024)
    for (let i = 0; i < big.length; i += 4) big.writeUInt32LE((Math.random() * 0xffffffff) >>> 0, i)
    await put(a.games, 'gba/Zelda.srm', big)
    expect((await keepSaves(a.drive, a.vault)).status).toBe('kept')
    const plan = await planShare(a.drive, a.vault, keyOnCard(a, 'gba', 'Zelda.srm'))
    expect(plan.ok).toBe(false)
  }, 120_000)

  it('treats a game of a different size as a different file, without needing the checksum', async () => {
    const a = await cardWithSave()
    const plan = await planShare(a.drive, a.vault, keyOnCard(a, 'gba', 'Zelda.srm'))
    if (!plan.ok) throw new Error(plan.reason)
    const zip = await writePrepared(a, plan.preview.planId)
    const b = await card('Card B')
    await put(b.games, 'gba/Zelda.gba', 'much longer game file than before, so the sizes differ')
    const opened = await openSharedFile(b.drive, zip)
    if (!opened.ok) throw new Error(opened.reason)
    expect(opened.view.card.state === 'present' && opened.view.card.checksum).toBe('different')
  })

  it('shows only the details this version knows, and writes a new note with plain extras only', async () => {
    const a = await cardWithSave()
    const plan = await planShare(a.drive, a.vault, keyOnCard(a, 'gba', 'Zelda.srm'))
    if (!plan.ok) throw new Error(plan.reason)
    const doc = JSON.parse(plan.preview.json)
    doc.details = { emulator: 'mGBA', future: { nested: 1 }, short: 'kept', count: 3, flag: true, markup: '<b>', long: 'x'.repeat(300) }
    const zip = handMade(doc, [{ rel: 'Zelda.srm', data: SAVE1 }])
    const path = await fileOf(a, 'unknown.zip', zip)
    const opened = await openSharedFile(null, path)
    if (!opened.ok) throw new Error(opened.reason)
    expect(opened.view.unknownDetails).toBe(6)
    expect(Object.keys(opened.view.details).sort()).toEqual(['count', 'emulator', 'flag', 'future', 'long', 'markup', 'short'].sort())
    const note = planNote(opened.view.openId, 'Sam', 'hello', '2026-03-01')
    if (!note.ok) throw new Error(note.reason)
    const written = JSON.parse(note.preview.json)
    expect(written.details.short).toBe('kept')
    expect(written.details.count).toBe(3)
    expect(written.details.flag).toBe(true)
    expect(written.details.markup).toBe('<b>')
    expect(written.details.future).toBeUndefined()
    expect(written.details.long).toBeUndefined()
  })

  it('puts a save back, undoes it, and leaves the card\'s save files byte-identical to before', async () => {
    const a = await cardWithSave()
    const plan = await planShare(a.drive, a.vault, keyOnCard(a, 'gba', 'Zelda.srm'))
    if (!plan.ok) throw new Error(plan.reason)
    const zip = await writePrepared(a, plan.preview.planId)
    const b = await card('Card B')
    await put(b.games, 'gba/Zelda.gba', ROM)
    await put(b.games, 'gba/Zelda.srm', Buffer.from('my own save'))
    expect((await keepSaves(b.drive, b.vault)).status).toBe('kept')
    const before = await snapshotOf(join(b.games, 'gba'))
    const opened = await openSharedFile(b.drive, zip)
    if (!opened.ok) throw new Error(opened.reason)
    const added = await addSharedToCard(b.drive, b.vault, opened.view.openId, false)
    if (!added.ok) throw new Error(added.reason)
    const previewed = await planRestore(b.drive, b.vault, [{ key: added.key, versionId: added.versionId }])
    expect(previewed!.items[0]!.files[0]!.action).toBe('replace')
    const restored = await applyRestore(b.drive, b.vault, previewed!.planId)
    const outcome = restored.parts[0]!.outcome
    expect(outcome.status).toBe('done')
    expect(await readFile(join(b.games, 'gba', 'Zelda.srm'))).toEqual(SAVE1)
    const changeId = (outcome as { changeId: string }).changeId
    expect((await undoChange(b.drive, changeId)).status).toBe('done')
    expect(await snapshotOf(join(b.games, 'gba'))).toEqual(before)
  })
})

/*
 * The game on the card for a shared save: the one the app fills in, the others the person can pick, and the checks that
 * run again for the one picked. A game that has gone since the file was opened is never added.
 */
describe('the game a shared save goes to', () => {
  /** A card B with the same Zelda ROM, plus a Metroid game that is a different file. Returns the opened file. */
  async function openedOnCardB(extra: { rel: string; data: Buffer }[] = []) {
    const a = await cardWithSave()
    const plan = await planShare(a.drive, a.vault, keyOnCard(a, 'gba', 'Zelda.srm'))
    if (!plan.ok) throw new Error(plan.reason)
    const zip = await writePrepared(a, plan.preview.planId)
    const b = await card('Card B')
    await put(b.games, 'gba/Zelda.gba', ROM)
    await put(b.games, 'gba/Metroid.gba', 'a different Metroid ROM, not the same file')
    for (const file of extra) await put(b.games, file.rel, file.data)
    const opened = await openSharedFile(b.drive, zip)
    if (!opened.ok) throw new Error(opened.reason)
    return { b, view: opened.view }
  }
  const numberOf = (view: OpenView, fileName: string) => view.candidates.find((c) => c.fileName === fileName)!.n

  it('fills in the one game with the same name, and lists every game of the console for a change', async () => {
    const { view } = await openedOnCardB()
    expect(view.candidates.map((c) => c.fileName).sort()).toEqual(['Metroid.gba', 'Zelda.gba'])
    expect(view.filled).not.toBeNull()
    expect(view.filled!.n).toBe(numberOf(view, 'Zelda.gba'))
    expect(view.filled!.reason).toContain('Zelda.gba')
    expect(view.card.state === 'present' && view.card.checksum).toBe('same')
  })

  it('a game picked by the person is checked for that game, and the save goes to it only when the file is the same', async () => {
    const { b, view } = await openedOnCardB()
    const metroid = numberOf(view, 'Metroid.gba')
    const check = await checkPickedGame(b.drive, view.openId, metroid)
    expect(check.state === 'present' && check.checksum).toBe('different')

    const refused = await addSharedToCard(b.drive, b.vault, view.openId, false, metroid)
    expect(refused.ok).toBe(false)
    const added = await addSharedToCard(b.drive, b.vault, view.openId, true, metroid)
    expect(added.ok).toBe(true)
    if (added.ok) expect(added.key.toLowerCase()).toContain('metroid')
  })

  it('refuses a number that was not in the list, and a game that has gone since the file was opened', async () => {
    const { b, view } = await openedOnCardB()
    expect((await addSharedToCard(b.drive, b.vault, view.openId, false, 99)).ok).toBe(false)
    expect((await checkPickedGame(b.drive, view.openId, 99)).state).toBe('unavailable')

    const metroid = numberOf(view, 'Metroid.gba')
    await rm(join(b.games, 'gba', 'Metroid.gba'))
    expect((await checkPickedGame(b.drive, view.openId, metroid)).state).toBe('missing')
    const gone = await addSharedToCard(b.drive, b.vault, view.openId, true, metroid)
    expect(gone.ok).toBe(false)
    await expect(stat(join(b.games, 'gba', 'Metroid.gba'))).rejects.toThrow()
  })

  it('a damaged file is refused before any game is looked at', async () => {
    const a = await cardWithSave()
    const plan = await planShare(a.drive, a.vault, keyOnCard(a, 'gba', 'Zelda.srm'))
    if (!plan.ok) throw new Error(plan.reason)
    const zip = await writePrepared(a, plan.preview.planId)
    const broken = Buffer.from(zip)
    const middle = Math.floor(broken.length / 2)
    broken[middle] = broken[middle]! ^ 0xff
    const path = await fileOf(a, 'broken.zip', broken)
    const opened = await openSharedFile(a.drive, path)
    expect(opened.ok).toBe(false)
  })

  it('with two games of the same name, nothing is filled in: the person picks one, and the app adds nothing before', async () => {
    const { b, view } = await openedOnCardB([{ rel: 'gba/Zelda.zip', data: ROM }])
    expect(view.filled).toBeNull()
    expect(view.card.state).toBe('ambiguous')
    expect(view.candidates.length).toBe(3)
    expect((await addSharedToCard(b.drive, b.vault, view.openId, false)).ok).toBe(false)
    const zelda = view.candidates.find((c) => c.fileName === 'Zelda.gba')!
    const added = await addSharedToCard(b.drive, b.vault, view.openId, false, zelda.n)
    expect(added.ok).toBe(true)
  })
})

