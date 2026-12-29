import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  bannerLines,
  changeSentence,
  cleanCrashText,
  KEEP_NOTES,
  makeNote,
  markSeen,
  noteFileName,
  notesText,
  readNotes,
  readSeenThrough,
  saveNote,
  type CrashNote,
  type NoteIo
} from '../src/core/crash-note'

// Every personal value below is made up, and built at run time so no real detail sits in the file.
const USER = ['ana', 'lopez'].join('.')
const HOST = ['ANA', 'LAPTOP'].join('-')
const GAME = ['Moon', 'Garden'].join(' ')
const MAIL = ['ana', 'example.com'].join('@')
const IP = ['192', '168', '1', '20'].join('.')
const WIFI_KEY = ['Super', 'Secret', '123'].join('')

/** The real file operations, as the guard uses them. */
const realIo: NoteIo = {
  mkdir: (dir) => mkdir(dir, { recursive: true }),
  writeNew: (path, text) => writeFile(path, text, { flag: 'wx' }),
  list: (dir) => readdir(dir),
  read: (path) => readFile(path, 'utf8'),
  remove: (path) => rm(path, { force: true })
}

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'rk3326-crash-test-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

function noteAt(second: number, where: CrashNote['where'] = 'main', running = false): CrashNote {
  return makeNote({
    error: new Error(`Boom ${second}`),
    where,
    running,
    app: '1.2.3',
    system: 'linux 6.1',
    names: [],
    now: new Date(Date.UTC(2026, 11, 28, 10, 0, second))
  })
}

describe('cleaning a crash text', () => {
  const hostile = [
    `Cannot read C:\\Users\\${USER}\\Games\\Zelda Link.zip: not found`,
    `Cannot read /home/${USER}/My Games/Moon Garden.zip now`,
    `Could not open \\\\${HOST}\\share\\${USER}\\disc.iso`,
    'Card at /dev/disk4 failed',
    `Mail ${MAIL} and address ${IP} and mac 00:11:22:33:44:55`,
    `psk=${WIFI_KEY}`,
    `Name ${GAME} in the list`,
    `Card name SANDISK 32GB and host ${HOST} seen`,
    'Token eyJhbGciOiJIUzI1.eyJzdWIiOiJ4eXoxMjM.abcdefghijk',
    'at play (/home/ana/app.asar/out/main/index.js:12:3)',
    `Hex 0123456789abcdef0123456789abcdef0123456789abcdef`
  ]

  it('removes paths, names, addresses and keys from hostile examples', () => {
    const known = { names: [USER, HOST, GAME, 'SANDISK 32GB'] }
    const cleaned = cleanCrashText(hostile.join('\n'), known)
    for (const secret of ['Ana', 'ana', 'Lopez', 'lopez', 'ANA-LAPTOP', 'Zelda', 'Moon Garden', 'disc.iso', '/dev/disk4', 'example.com', IP, WIFI_KEY, 'SANDISK', '00:11:22:33:44:55', 'app.asar', 'eyJhbGci', '0123456789abcdef0123']) {
      expect(cleaned.toLowerCase()).not.toContain(secret.toLowerCase())
    }
    expect(cleaned).toContain('[path]')
    expect(cleaned).toContain('[name]')
  })

  it('keeps the words of a plain message and the line position of a stack', () => {
    expect(cleanCrashText('Could not start: boom')).toBe('Could not start: boom')
    expect(cleanCrashText('at play ([path]:12:3)')).toContain(':12:3)')
  })

  it('removes game and card file names even when no path is given', () => {
    const cleaned = cleanCrashText('Loaded Moon Garden.zip and Other.chd')
    expect(cleaned).not.toContain('Moon Garden.zip')
    expect(cleaned).not.toContain('Other.chd')
  })

  it('escapes names that hold characters with a meaning in a pattern', () => {
    const cleaned = cleanCrashText('Name Game (USA) [v1.1] was read', { names: ['Game (USA) [v1.1]'] })
    expect(cleaned).toBe('Name [name] was read')
  })

  it('never throws, even for strange input', () => {
    expect(() => cleanCrashText(undefined as unknown as string, undefined as unknown as { names: string[] })).not.toThrow()
    expect(cleanCrashText('x'.repeat(10_000)).length).toBeLessThanOrEqual(4000)
  })
})

describe('making a note from any error', () => {
  it('never throws for odd values and keeps the note shape', () => {
    const hostileError = {
      get message(): string {
        throw new Error('getter fails')
      }
    }
    const values: unknown[] = [undefined, null, Symbol('odd'), 42, hostileError, { message: 7 }, new Error('plain')]
    for (const value of values) {
      const note = makeNote({ error: value, where: 'window', running: false, app: 'a', system: 's', names: [], now: new Date(0) })
      expect(note.version).toBe(1)
      expect(typeof note.message).toBe('string')
      expect(note.day).toBe('1970-01-01')
    }
  })

  it('records whether a change was running', () => {
    expect(noteAt(1, 'main', true).running).toBe('change')
    expect(noteAt(1, 'main', false).running).toBe('none')
  })
})

describe('keeping the notes on disk', () => {
  it('keeps the newest ten and removes only note files', async () => {
    const dir = join(root, 'notes')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'keep-me.txt'), 'not a note')
    for (let second = 0; second < KEEP_NOTES + 2; second++) {
      const result = await saveNote(dir, noteAt(second), realIo, `u${second}`)
      expect(result.status).toBe('saved')
    }
    const names = (await readdir(dir)).sort()
    expect(names).toContain('keep-me.txt')
    expect(names.filter((n) => n.startsWith('crash-'))).toHaveLength(KEEP_NOTES)
    const read = await readNotes(dir, realIo)
    expect(read.notes[0]!.note.message).toBe(`Boom ${KEEP_NOTES + 1}`)
    expect(read.notes.map((n) => n.note.message)).not.toContain('Boom 0')
  })

  it('counts a damaged note as unreadable instead of hiding it', async () => {
    const dir = join(root, 'notes')
    await mkdir(dir, { recursive: true })
    await saveNote(dir, noteAt(3), realIo, 'good')
    await writeFile(join(dir, 'crash-99999999999999-bad.json'), '{ not json')
    await writeFile(join(dir, 'crash-99999999999998-odd.json'), '{"version":2}')
    const read = await readNotes(dir, realIo)
    expect(read.notes).toHaveLength(1)
    expect(read.unreadable).toBe(2)
    expect(read.listed).toBe(true)
  })

  it('says the folder could not be listed, rather than that there are no notes', async () => {
    const io: NoteIo = { ...realIo, list: () => Promise.reject(new Error('EACCES')) }
    const read = await readNotes(join(root, 'missing'), io)
    expect(read.listed).toBe(false)
    expect(read.notes).toHaveLength(0)
  })

  it('a full disk gives a plain failure and no second crash', async () => {
    const full: NoteIo = {
      ...realIo,
      writeNew: () => Promise.reject(Object.assign(new Error('no space left'), { code: 'ENOSPC' }))
    }
    await expect(saveNote(join(root, 'notes'), noteAt(1), full, 'full')).resolves.toEqual({ status: 'failed' })
  })

  it('a read-only location gives a plain failure and no second crash', async () => {
    // A file where the folder should be: creating the folder fails the same way a read-only disk does.
    const blocker = join(root, 'blocker')
    await writeFile(blocker, 'x')
    await expect(saveNote(join(blocker, 'notes'), noteAt(1), realIo, 'ro')).resolves.toEqual({ status: 'failed' })
  })

  it('a failed pruning keeps the new note', async () => {
    const dir = join(root, 'notes')
    const io: NoteIo = { ...realIo, remove: () => Promise.reject(new Error('EROFS')) }
    for (let second = 0; second < KEEP_NOTES + 1; second++) {
      expect((await saveNote(dir, noteAt(second), io, `p${second}`)).status).toBe('saved')
    }
    expect((await readNotes(dir, realIo)).notes[0]!.note.message).toBe(`Boom ${KEEP_NOTES}`)
  })

  it('never reuses a file name, so an earlier note is not replaced', async () => {
    const dir = join(root, 'notes')
    await saveNote(dir, noteAt(5), realIo, 'same')
    await expect(saveNote(dir, noteAt(5), realIo, 'same')).resolves.toEqual({ status: 'failed' })
    expect((await readNotes(dir, realIo)).notes).toHaveLength(1)
  })

  it('names files with "/" between parts and no card or user text', () => {
    const name = noteFileName('2026-12-28T10:00:05.000Z', 'ab-cd')
    expect(name).toBe('crash-20261228100005000-abcd.json')
    expect(name).not.toMatch(/[\\/]/)
  })
})

describe('the start-up sentence', () => {
  it('says finished, not finished, or that it could not be checked', () => {
    expect(changeSentence(0)).toBe("Your card's last change was finished: see History.")
    expect(changeSentence(2)).toBe("Your card's last change was not finished: see History.")
    expect(changeSentence(null)).toContain('could not be checked')
  })

  it('shows the change sentence only with a note from a running change', () => {
    const change = changeSentence(1)
    const withChange = bannerLines([noteAt(1, 'main', true)], 0, change)
    expect(withChange).toContain('The app closed unexpectedly last time.')
    expect(withChange).toContain(change)
    const without = bannerLines([noteAt(1, 'main', false)], 0, null)
    expect(without.join(' ')).not.toContain('card')
  })

  it('a window-only failure is not called a closed app', () => {
    expect(bannerLines([noteAt(1, 'window')], 0, null)[0]).toBe('A part of the app stopped working last time.')
  })

  it('an unreadable note is said so, not hidden', () => {
    expect(bannerLines([], 1, null)).toEqual(['One note could not be read, so it is left out.'])
  })

  it('dismissing remembers the newest note only', async () => {
    const dir = join(root, 'notes')
    await saveNote(dir, noteAt(1), realIo, 'one')
    const second = await saveNote(dir, noteAt(2), realIo, 'two')
    expect(second.status).toBe('saved')
    const read = await readNotes(dir, realIo)
    expect(await markSeen(dir, read.newestName!, realIo)).toBe(true)
    expect(await readSeenThrough(dir, realIo)).toBe(read.newestName)
  })
})

describe('the help bundle text', () => {
  it('cleans the notes again, with names removed', () => {
    const note = makeNote({
      error: new Error(`Failed in /home/${USER}/Games/Moon Garden.zip`),
      where: 'main',
      running: false,
      app: '1.0',
      system: 'linux 6',
      names: [USER],
      now: new Date(0)
    })
    const text = notesText([note], [USER])
    expect(text).not.toContain(USER)
    expect(text).not.toContain('Moon Garden')
    expect(text).toContain('[path]')
  })

  it('says so when there are no notes', () => {
    expect(notesText([], [])).toBe('No crash notes are kept on this computer.\n')
  })
})

describe('notes that could not be saved', () => {
  it('says they are shown until the app closes, rather than that they were kept', () => {
    const lines = bannerLines([noteAt(1)], 0, null, 1)
    expect(lines.join(' ')).not.toContain('was kept')
    expect(lines.join(' ')).toContain('could not be saved')
  })
})
