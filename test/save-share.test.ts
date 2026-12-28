import { createHash } from 'node:crypto'
import { readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { listChanges, undoChange } from '../src/core/changes'
import { applyRestore, planRestore } from '../src/core/save-restore'
import { keyOf } from '../src/core/save-list'
import { keepSaves, vaultIndexOf } from '../src/core/save-vault'
import {
  addSharedToCard,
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
import { csvCell, noteProblem, normalizeTitle, parseShareDoc, SHARE_FORMAT } from '../src/core/share-format'
import { cleanup, makeCard, put, type CardFixture } from './saves-helpers'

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
    const writes: Promise<unknown>[] = []
    for (let i = 0; i < 10_000; i++) writes.push(put(a.games, `gba/Game ${i}.gba`, ''))
    await Promise.all(writes)
    const plan = await planShare(a.drive, a.vault, keyOnCard(a, 'gba', 'Zelda.srm'))
    expect(plan.ok).toBe(true)
  }, 120_000)
})
