import { execFileSync } from 'node:child_process'
import { describe, expect, it, vi, afterEach } from 'vitest'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  GAME_CONSOLES, GAME_LICENCES, gameFileProblem, gameState, parseGameForm, parseMarkForm, parseTakedownForm, plainTextBad,
  sourceNames, sourceProblem, sourceStep, tally, type GameForm
} from '../library/robot/src/games'
import { writeBadRecord, type Result } from '../library/robot/src/main'
import { makeRecord } from '../library/robot/src/records'

/*
 * Tests for the games part of the library robot (#302): the form, the file checks, the source answer, the tester
 * marks, the take-down, the weekly source timing and the private record. Everything is made here; nothing is online.
 */

const LIB = fileURLToPath(new URL('../library/', import.meta.url))
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex')
const DAY = '2026-12-28'

/** A Game Boy file with a valid logo and header checksum. Made here, never a real game. */
function gameBoyRom(size = 64 * 1024): Buffer {
  const d = Buffer.alloc(size, 0x22)
  d.set([0xce, 0xed, 0x66, 0x66], 0x104)
  let x = 0
  for (let i = 0x134; i <= 0x14c; i++) x = (x - d[i]! - 1) & 0xff
  d[0x14d] = x
  return d
}
/** A Game Boy Advance file with the fixed byte and a valid complement check. */
function gbaRom(size = 64 * 1024): Buffer {
  const d = Buffer.alloc(size, 0x11)
  d[0xb2] = 0x96
  let s = 0
  for (let i = 0xa0; i <= 0xbc; i++) s = (s + d[i]!) & 0xff
  d[0xbd] = (-(s + 0x19)) & 0xff
  return d
}
function nesRom(size = 64 * 1024): Buffer {
  const d = Buffer.alloc(size, 0x33)
  d.write('NES\x1a', 0, 'latin1')
  return d
}
function megaDriveRom(size = 64 * 1024): Buffer {
  const d = Buffer.alloc(size, 0x44)
  d.write('SEGA', 0x100, 'latin1')
  return d
}

const GAME_BODY = [
  '### Console', '', 'Game Boy Advance', '',
  '### Game title', '', 'Made Up Game', '',
  '### Number of players', '', '1', '',
  '### Licence', '', 'MIT', '',
  '### Source link', '', 'https://github.com/maker/made-up-game', '',
  '### Picture link', '', '_No response_', '',
  '### Game file', '', 'https://github.com/user-attachments/files/901/game.gba', '',
  '### Statements', '',
  '- [x] The game is mine', '- [x] The source is open', '- [x] The game is complete', '- [x] No ads, no tracking',
  '',
  '### Malware check', '', '- [x] I agree to VirusTotal', ''
].join('\n')

function withForm(replace: [string, string]): string {
  const out = GAME_BODY.replace(replace[0], replace[1])
  if (out === GAME_BODY) throw new Error(`The test form has no "${replace[0]}"`)
  return out
}

const FORM: GameForm = {
  console: 'Game Boy Advance', title: 'Made Up Game', players: 1, licence: 'MIT', source: 'https://github.com/maker/made-up-game',
  owner: 'maker', repo: 'made-up-game', picture: '', file: 'https://github.com/user-attachments/files/901/game.gba'
}

describe('the game form (#302)', () => {
  it('reads a complete form as plain data', () => {
    const r = parseGameForm(GAME_BODY)
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.form).toMatchObject({ console: 'Game Boy Advance', players: 1, licence: 'MIT', owner: 'maker', repo: 'made-up-game' })
  })

  it.each([
    ['a console that is not offered', withForm(['Game Boy Advance', 'PlayStation']), 'console'],
    ['a title with a link', withForm(['Made Up Game', 'Made Up Game https://example.com']), 'title'],
    ['a title that is too long', withForm(['Made Up Game', 'x'.repeat(201)]), 'title'],
    ['zero players', withForm(['### Number of players\n\n1', '### Number of players\n\n0']), 'players'],
    ['seventeen players', withForm(['### Number of players\n\n1', '### Number of players\n\n17']), 'players'],
    ['a licence that is not open', withForm(['### Licence\n\nMIT', '### Licence\n\nProprietary']), 'licence'],
    ['a source that is not a GitHub repository', withForm(['https://github.com/maker/made-up-game', 'https://example.com/game']), 'form'],
    ['a picture from another repository', withForm(['_No response_', 'https://github.com/other/thing/a.png']), 'form'],
    ['no game file', withForm(['https://github.com/user-attachments/files/901/game.gba', '_No response_']), 'attachment'],
    ['a statement not ticked', withForm(['- [x] The game is complete', '- [ ] The game is complete']), 'statements'],
    ['the malware box not ticked', withForm(['- [x] I agree to VirusTotal', '- [ ] I agree to VirusTotal']), 'statements']
  ])('refuses %s with its reason', (_name, body, code) => {
    const r = parseGameForm(body)
    expect(r).toEqual({ ok: false, code })
  })

  it('the licences and consoles in the form are the ones the robot accepts', () => {
    const yml = readFileSync(join(LIB, 'issue-template/game.yml'), 'utf8')
    const licences = yml.split('id: licence')[1]!.split('id: source')[0]!.match(/^ {8}- (.+)$/gm)!.map((l) => l.trim().slice(2))
    expect(licences).toEqual([...GAME_LICENCES])
    const consoles = yml.split('id: console')[1]!.split('label: Game title')[0]!.match(/^ {8}- (.+)$/gm)!.map((l) => l.trim().slice(2))
    expect(consoles).toEqual(Object.keys(GAME_CONSOLES))
  })

  it('refuses text with control characters, bidi marks and markup', () => {
    expect(plainTextBad('a\u202eb', 200)).toBe(true)
    expect(plainTextBad('a\u0007b', 200)).toBe(true)
    expect(plainTextBad('<b>x</b>', 200)).toBe(true)
    expect(plainTextBad('Plain title 2', 200)).toBe(false)
  })

  it('reads only github.com repository addresses', () => {
    expect(sourceNames('https://github.com/a-b/c.d')).toEqual({ owner: 'a-b', repo: 'c.d' })
    expect(sourceNames('https://github.com/a/..')).toBeNull()
    expect(sourceNames('http://github.com/a/b')).toBeNull()
    expect(sourceNames('https://github.com/a/b/tree/main')).toBeNull()
  })
})

describe('the file checks (#302)', () => {
  it('accepts a valid file for each console', () => {
    expect(gameFileProblem('Game Boy', gameBoyRom())).toBeNull()
    expect(gameFileProblem('Game Boy Color', gameBoyRom())).toBeNull()
    expect(gameFileProblem('Game Boy Advance', gbaRom())).toBeNull()
    expect(gameFileProblem('NES', nesRom())).toBeNull()
    expect(gameFileProblem('Mega Drive', megaDriveRom())).toBeNull()
  })

  it('refuses a file with a wrong header for its console', () => {
    const bad = gbaRom()
    bad[0xbd] = (bad[0xbd]! + 1) & 0xff
    expect(gameFileProblem('Game Boy Advance', bad)).toBe('game-file')
    expect(gameFileProblem('NES', gbaRom())).toBe('game-file')
    const gb = gameBoyRom()
    gb[0x14d] = (gb[0x14d]! + 1) & 0xff
    expect(gameFileProblem('Game Boy', gb)).toBe('game-file')
  })

  it('refuses a file too small or too big for its console', () => {
    expect(gameFileProblem('NES', nesRom(1024))).toBe('game-size')
    expect(gameFileProblem('NES', Buffer.alloc(5 * 1024 * 1024, 0x33))).toBe('game-size')
  })

  it('refuses a damaged or empty file without reading past its end', () => {
    expect(gameFileProblem('Game Boy', Buffer.alloc(0))).toBe('game-size')
    expect(gameFileProblem('Game Boy', Buffer.alloc(40 * 1024, 0))).toBe('game-file')
  })
})

describe('the source answer from GitHub (#302)', () => {
  const ok = { status: 200, body: { private: false, license: { spdx_id: 'MIT' }, owner: { login: 'Maker' } } }
  it('accepts a public repository with the chosen licence and the sender as owner', () => {
    expect(sourceProblem(ok, FORM, 'maker')).toBeNull()
  })
  it('says gone for a missing repository, and waits for any other answer', () => {
    expect(sourceProblem({ status: 404, body: null }, FORM, 'maker')).toBe('source')
    expect(sourceProblem({ status: 503, body: null }, FORM, 'maker')).toBe('later')
  })
  it('refuses a private repository, another licence and another owner', () => {
    expect(sourceProblem({ status: 200, body: { ...ok.body, private: true } }, FORM, 'maker')).toBe('source')
    expect(sourceProblem({ status: 200, body: { ...ok.body, license: { spdx_id: 'GPL-3.0-only' } } }, FORM, 'maker')).toBe('licence')
    expect(sourceProblem({ status: 200, body: { ...ok.body, license: null } }, FORM, 'maker')).toBe('licence')
    expect(sourceProblem(ok, FORM, 'someone-else')).toBe('owner')
  })
})

describe('tester marks and the state rule (#302)', () => {
  it('counts one mark per account: a second mark from the same tester replaces the first', () => {
    const votes = {
      ann: { result: 'works' as const, handheld: 'A', system: 'S' },
      ann2: { result: 'works' as const, handheld: 'A', system: 'S' }
    }
    expect(tally(votes)).toEqual({ works: 2, problem: 0 })
    expect(tally({ ...votes, ann: { result: 'problem', handheld: 'A', system: 'S' } })).toEqual({ works: 1, problem: 1 })
  })

  it('is tested with two works and no open problem; any problem puts it back to waiting', () => {
    expect(gameState({ works: 1, problem: 0 }, false)).toBe('waiting')
    expect(gameState({ works: 2, problem: 0 }, false)).toBe('tested')
    expect(gameState({ works: 5, problem: 1 }, false)).toBe('waiting')
  })

  it('source gone overrides the marks, and the state goes back when the source returns', () => {
    expect(gameState({ works: 2, problem: 0 }, true)).toBe('source-gone')
    expect(gameState({ works: 2, problem: 0 }, false)).toBe('tested')
  })

  it('reads a mark form, and refuses a bad one', () => {
    const good = '### Game id\n\n0123456789abcdef\n\n### Result\n\nWorks\n\n### Handheld\n\nRG351P\n\n### System\n\nArkOS 2026\n'
    expect(parseMarkForm(good)).toEqual({ ok: true, game: '0123456789abcdef', vote: { result: 'works', handheld: 'RG351P', system: 'ArkOS 2026' } })
    expect(parseMarkForm(good.replace('0123456789abcdef', 'not-an-id'))).toEqual({ ok: false, code: 'mark' })
    expect(parseMarkForm(good.replace('Works', 'Maybe'))).toEqual({ ok: false, code: 'mark' })
    expect(parseMarkForm(good.replace('RG351P', 'RG351P <a href="x">'))).toEqual({ ok: false, code: 'mark' })
  })

  it('reads a take-down form and needs the maker box ticked', () => {
    const ok = '### Game id\n\n0123456789abcdef\n\n### Confirm\n\n- [x] I made this game\n'
    expect(parseTakedownForm(ok)).toEqual({ ok: true, game: '0123456789abcdef' })
    expect(parseTakedownForm(ok.replace('[x]', '[ ]'))).toEqual({ ok: false, code: 'form' })
  })

  it('the mark and take-down templates use the headings the robot reads', () => {
    const mark = readFileSync(join(LIB, 'issue-template/mark.yml'), 'utf8')
    for (const h of ['Game id', 'Result', 'Handheld', 'System']) expect(mark).toContain(`label: ${h}`)
    expect(mark).toContain('- Works\n        - Problem')
    const take = readFileSync(join(LIB, 'issue-template/takedown.yml'), 'utf8')
    expect(take).toContain('label: Game id')
    expect(take).toContain('label: Confirm')
  })
})

describe('the source check over weeks (#302)', () => {
  it('a source missing for less than two weeks is not gone; gone after two weeks; back when it returns', () => {
    const first = sourceStep({ missingSince: null }, 'missing', '2026-12-28')
    expect(first).toEqual({ missingSince: '2026-12-28', gone: false })
    const week = sourceStep(first, 'missing', '2027-01-04')
    expect(week.gone).toBe(false)
    const two = sourceStep(week, 'missing', '2027-01-11')
    expect(two).toEqual({ missingSince: '2026-12-28', gone: true })
    expect(sourceStep(two, 'unknown', '2027-01-18')).toEqual({ missingSince: '2026-12-28', gone: true })
    expect(sourceStep(two, 'present', '2027-01-18')).toEqual({ missingSince: null, gone: false })
  })
})

describe('the private record of a game refusal (#302)', () => {
  let dir: string | undefined
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
    dir = undefined
    delete process.env.LIBRARY_RECORDS_DIR
    vi.restoreAllMocks()
  })

  function walk(root: string): string[] {
    const out: string[] = []
    for (const e of readdirSync(root, { withFileTypes: true })) {
      const p = join(root, e.name)
      if (e.isDirectory()) out.push(...walk(p))
      else out.push(p)
    }
    return out
  }

  it('writes only the kept fields, only into the private folder, and prints nothing', () => {
    dir = mkdtempSync(join(tmpdir(), 'games-record-private-'))
    const priv = join(dir, 'private')
    const pub = join(dir, 'public')
    mkdirSync(priv)
    cpSync(LIB, pub, { recursive: true })
    process.env.LIBRARY_RECORDS_DIR = priv
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const bad = sha(Buffer.from('a licence problem file'))
    const result: Result = { outcome: 'refused', code: 'licence', sha: bad }

    writeBadRecord(pub, 7, result, DAY, { login: 'Secret-Maker', account: 4242 })

    const records = JSON.parse(readFileSync(join(priv, 'records.json'), 'utf8')) as { records: Record<string, unknown>[] }
    expect(records.records).toHaveLength(1)
    expect(Object.keys(records.records[0]!).sort()).toEqual(['account', 'day', 'name', 'reason', 'result', 'sha256'])
    expect(records.records[0]).toMatchObject({ account: 4242, name: 'Secret-Maker', sha256: bad, result: 'refused' })
    // Nothing private in the public folder: not the name, the account number or the checksum of the refused file.
    for (const f of walk(pub)) {
      const text = readFileSync(f, 'utf8')
      expect(text, f).not.toContain('Secret-Maker')
      expect(text, f).not.toContain('4242')
      expect(text, f).not.toContain(bad)
    }
    expect(log).not.toHaveBeenCalled()
    expect(err).not.toHaveBeenCalled()
  })

  it('writes nothing when no private folder is given', () => {
    dir = mkdtempSync(join(tmpdir(), 'games-record-none-'))
    writeBadRecord(dir, 7, { outcome: 'refused', code: 'licence', sha: sha(Buffer.from('x')) }, DAY, { login: 'm', account: 1 })
    expect(existsSync(join(dir, 'records.json'))).toBe(false)
  })

  it('a record keeps only the allowed fields: an extra field is refused', () => {
    expect(() => makeRecord({ account: 1, name: 'a', sha256: sha(Buffer.from('x')), day: DAY, result: 'refused', reason: 'r', email: 'x@y' })).toThrow()
  })

  it('no workflow adds the private record or the robot folder to the public commit', () => {
    for (const f of readdirSync(join(LIB, 'workflows'))) {
      const yml = readFileSync(join(LIB, 'workflows', f), 'utf8')
      for (const line of yml.split("\n").filter((l) => /git add --all/.test(l))) {
        expect(line, f).not.toMatch(/robot-out|records/)
      }
    }
  })
})

describe('the ready folder and the owner steps (#302)', () => {
  const script = fileURLToPath(new URL('../scripts/prepare-library.mjs', import.meta.url))
  const steps = (text: string) => text.split('\n').filter((l) => /^\d+\. /.test(l))

  it('writes OWNER-STEPS.md with at most six steps, and the docs repeat exactly the same steps', () => {
    const dir = mkdtempSync(join(tmpdir(), 'owner-steps-'))
    const target = join(dir, 'ready')
    try {
      execFileSync(process.execPath, [script, target], { encoding: 'utf8' })
      const written = steps(readFileSync(join(target, 'OWNER-STEPS.md'), 'utf8'))
      expect(written.length).toBeGreaterThan(0)
      expect(written.length).toBeLessThanOrEqual(6)
      const docs = steps(readFileSync(join(LIB, '..', 'docs', 'maintainers', 'open-the-library.md'), 'utf8'))
      expect(docs).toEqual(written)
      // The forms and workflows for marks and take-downs are in the ready folder, in their places.
      for (const f of ['.github/ISSUE_TEMPLATE/mark.yml', '.github/ISSUE_TEMPLATE/takedown.yml', '.github/ISSUE_TEMPLATE/game.yml', '.github/workflows/marks.yml', '.github/workflows/weekly.yml', 'docs/testers.md']) {
        expect(existsSync(join(target, f)), f).toBe(true)
      }
      const labels = JSON.parse(readFileSync(join(target, 'labels.json'), 'utf8')) as { name: string }[]
      expect(labels.map((l) => l.name)).toEqual(['library-share', 'library-game', 'library-mark', 'library-takedown', 'check-later'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('the testers rules say what a mark means and that the maker cannot count', () => {
    const text = readFileSync(join(LIB, 'docs', 'testers.md'), 'utf8')
    expect(text).toMatch(/maker of a game cannot mark/)
    expect(text).toMatch(/two different testers/)
  })
})
