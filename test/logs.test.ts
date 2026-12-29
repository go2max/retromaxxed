import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import rulesJson from '../data/log-rules.json'
import { logText, readLogFile, readLogs } from '../src/core/logs'
import type { Drive, LogFile, LogLevel, Partition } from '../src/core/types'

// Fake secrets are built at run time so no literal in this file looks like a real one.
const FAKE_KEY = ['not', 'a', 'real', 'value'].join('-')
const FAKE_PSK = 'p' + 'sk=' + FAKE_KEY
const FAKE_PASSWORD = ['pass', 'word='].join('') + FAKE_KEY
const FAKE_TOKEN = 'tok' + 'en=' + FAKE_KEY
const FAKE_API = 'api_' + 'key: ' + FAKE_KEY
const FAKE_SSID = 'ss' + 'id="Living Room Net"'
const FAKE_BEARER = 'Author' + 'ization: Bearer ' + FAKE_KEY
const FAKE_COOKIE = 'Coo' + 'kie: session=' + FAKE_KEY
const FAKE_EMAIL = 'someone@example.com'
const FAKE_JWT = ['eyJhbGciOiJIUzI1', 'eyJzdWIiOiJ4eXoxMjM', 'abcdefghijklmnop'].join('.')


let root: string
let card: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-logs-'))
  card = join(root, 'card')
  await mkdir(card, { recursive: true })
})
afterEach(() => rm(root, { recursive: true, force: true }))

/** Writes files (relative path → text or bytes), creating folders as needed. */
async function write(base: string, files: Record<string, string | Buffer>) {
  for (const [rel, body] of Object.entries(files)) {
    const abs = join(base, ...rel.split('/'))
    await mkdir(join(abs, '..'), { recursive: true })
    await writeFile(abs, body)
  }
}

function drive(partitions: Partition[]): Drive {
  return { id: 'test-card', name: 'Test card', size: 16e9, bus: 'sd', removable: true, system: false, partitions }
}

function part(label: string | null, mountPath: string | null): Partition {
  return { label, filesystem: null, size: null, mountPath }
}

/** A card with a start-up partition, a games partition and optionally a mounted system partition. */
async function standardCard(options: { system?: boolean } = {}): Promise<Drive> {
  const boot = join(card, 'boot')
  const games = join(card, 'games')
  await write(boot, {
    'sd1p3_scan.log': 'Scan started at 2026-12-27 10:00:00\nSD1p3 scan started\nSD1p3 scan result: clean\nScan passed.\n',
    'fsck_out.123': 'Volume is clean.\n',
    'notes.txt': 'not a log\n'
  })
  await write(games, {
    'backup/arkosbackup.log': 'backup ok\n',
    'backup/lastarkosrestore.log': 'restore ok\n',
    'battery_data/average.log': 'battery 80\n',
    'battery_data/notes.txt': 'skip\n',
    'ports/Halo/log.txt': 'Halo started\n',
    'ports/Bully/update_log.txt': 'updated\n',
    'ports/Bully/readme.txt': 'skip me\n',
    'ports/Bully/deep/log.txt': 'too deep\n',
    'ports/loose.log': 'at the ports root, skip\n',
    'ports/Mario/Mario_log.txt': 'mario\n',
    'ports/Mario/game.bin': 'x'
  })
  const partitions = [part('BOOT', boot), part('rootfs', options.system ? join(card, 'sys') : null), part('EASYROMS', games)]
  if (options.system) {
    await write(join(card, 'sys'), {
      'home/ark/.emulationstation/es_log.txt': '2026-12-27 10:00:00\tINFO\tstarted\n',
      'home/ark/.emulationstation/es_log.txt.bak': '2026-12-26 10:00:00\tERROR\tbad theme\n',
      'home/ark/.config/retroarch/logs/retroarch.log': 'RetroArch started\n',
      'home/ark/.config/retroarch32/logs/ra32.log': 'RetroArch 32 started\n',
      'home/ark/.config/savesync.log': 'sync ok\n',
      'home/ark/launcher.log': 'launcher\n'
    })
  }
  return drive(partitions)
}

describe('readLogs: where logs come from', () => {
  it('finds start-up, games and port logs under their known places and names', async () => {
    const d = await standardCard()
    const report = await readLogs(d)
    const names = report.logs.map((l) => `${l.name}|${l.fileName}`).sort()
    expect(names).toEqual(
      [
        'Battery|average.log',
        'Bully|update_log.txt',
        'Card check|fsck_out.123',
        'Card check|sd1p3_scan.log',
        'Halo|log.txt',
        'Mario|Mario_log.txt',
        'Settings backup|arkosbackup.log',
        'Settings restore|lastarkosrestore.log'
      ].sort()
    )
    expect(report.logs.find((l) => l.fileName === 'loose.log')).toBeUndefined()
    expect(report.logs.find((l) => l.fileName === 'log.txt' && l.name === 'Bully')).toBeUndefined()
    expect(report.logs.find((l) => l.fileName === 'readme.txt')).toBeUndefined()
  })

  it('reads the menu, RetroArch and home logs from a readable system partition, and gives no unreadable-partition note', async () => {
    const report = await readLogs(await standardCard({ system: true }))
    const names = report.logs.map((l) => l.name)
    expect(names).toContain('Menu')
    expect(names).toContain('RetroArch')
    expect(names).toContain('Save sync')
    expect(names).toContain('Home log')
    expect(report.logs.filter((l) => l.name === 'RetroArch')).toHaveLength(2)
    expect(report.notes.some((n) => n.includes("can't open"))).toBe(false)
  })

  it('explains that the menu and RetroArch logs are on an unreadable part of the card', async () => {
    const report = await readLogs(await standardCard({ system: false }))
    const note = report.notes.find((n) => n.includes("can't open"))
    expect(note).toBe(
      "The menu's and RetroArch's own logs are on a part of the card this computer can't open, and RetroArch keeps a log only when it is turned on."
    )
  })

  it('says so when there are no logs at all', async () => {
    const empty = join(card, 'empty')
    await mkdir(empty, { recursive: true })
    const report = await readLogs(drive([part('BOOT', empty)]))
    expect(report.logs).toEqual([])
    expect(report.notes).toContain('No logs were found on this card.')
  })

  it('gives stable, unique ids that hold no computer path', async () => {
    const d = await standardCard({ system: true })
    const a = await readLogs(d)
    const b = await readLogs(d)
    const ids = a.logs.map((l) => l.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids).toEqual(b.logs.map((l) => l.id))
    for (const id of ids) expect(id).not.toContain(root)
  })

  it('lists the newest log first', async () => {
    await standardCard()
    await utimes(join(card, 'boot', 'sd1p3_scan.log'), new Date('2020-01-01'), new Date('2020-01-01'))
    await utimes(join(card, 'games', 'ports', 'Halo', 'log.txt'), new Date('2024-06-01'), new Date('2024-06-01'))
    const report = await readLogs(drive([part('BOOT', join(card, 'boot')), part('EASYROMS', join(card, 'games'))]))
    const times = report.logs.map((l) => l.modified ?? 0)
    expect(times).toEqual([...times].sort((a, b) => b - a))
    const halo = report.logs.findIndex((l) => l.fileName === 'log.txt' && l.name === 'Halo')
    const scan = report.logs.findIndex((l) => l.fileName === 'sd1p3_scan.log')
    expect(halo).toBeLessThan(scan)
    expect(report.logs[report.logs.length - 1]!.fileName).toBe('sd1p3_scan.log')
  })

  it('reads at most 200 files, the newest, and says so', async () => {
    const games = join(card, 'games2')
    const files: Record<string, string> = {}
    for (let i = 0; i < 205; i++) files[`ports/Port${String(i).padStart(3, '0')}/log.txt`] = `line ${i}\n`
    await write(games, files)
    const report = await readLogs(drive([part('EASYROMS', games)]))
    expect(report.logs).toHaveLength(200)
    expect(report.notes).toContain('Only the newest 200 log files were read.')
  })

  it('refuses symbolic links and skips binary files quietly', async () => {
    if (process.platform === 'win32') return
    const outside = join(root, 'outside.log')
    await writeFile(outside, 'ERROR secret outside\n')
    const games = join(card, 'games3')
    await write(games, { 'ports/Tricky/bin.log': Buffer.from([0x45, 0x52, 0x00, 0x52]) })
    await mkdir(join(games, 'ports', 'Link'), { recursive: true })
    await symlink(outside, join(games, 'ports', 'Link', 'log.txt'))
    const report = await readLogs(drive([part('EASYROMS', games)]))
    expect(report.logs).toEqual([])
    expect(await readLogFile(join(games, 'ports', 'Link', 'log.txt'))).toBeNull()
  })

  it('leaves the card exactly as it was', async () => {
    const d = await standardCard({ system: true })
    const before = await snapshot(card)
    await readLogs(d)
    await readLogFile(join(card, 'boot', 'sd1p3_scan.log'))
    expect(await snapshot(card)).toEqual(before)
  })
})

async function snapshot(dir: string): Promise<string[]> {
  const out: string[] = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name)
    if (entry.isDirectory()) out.push(`d ${abs}`, ...(await snapshot(abs)))
    else {
      const info = await stat(abs)
      const hash = createHash('sha256').update(await readFile(abs)).digest('hex')
      out.push(`f ${abs} ${info.size} ${info.mtimeMs} ${hash}`)
    }
  }
  return out.sort()
}

describe('reading the text of a log', () => {
  it('handles CRLF, colour codes, control characters and bad UTF-8', async () => {
    const path = join(root, 'mixed.log')
    await writeFile(path, Buffer.concat([
      Buffer.from('first\r\n'),
      Buffer.from('\x1b[31mERROR\x1b[0m boom\r\n'),
      Buffer.from('bell\x07 here\r\n'),
      Buffer.from([0x63, 0x61, 0x66, 0xc3, 0xa9, 0x20, 0xff, 0x0a])
    ]))
    const log = await readLogFile(path)
    expect(log).not.toBeNull()
    expect(log!.lines.map((l) => l.text)).toEqual(['first', 'ERROR boom', 'bell here', 'café \ufffd'])
    expect(log!.lines[1]!.level).toBe('error')
  })

  it('numbers lines from 1 for a small file and cuts lines to 2,000 characters', async () => {
    const path = join(root, 'small.log')
    await writeFile(path, `one\ntwo\n${'a'.repeat(5000)}\n`)
    const log = await readLogFile(path)
    expect(log!.lines.map((l) => l.n)).toEqual([1, 2, 3])
    expect(log!.lines[2]!.text).toHaveLength(2000)
    expect(log!.cut).toBe(false)
  })

  it('shows only the newest 2,000 lines with true line numbers, and says it was cut', async () => {
    const path = join(root, 'long.log')
    const rows = Array.from({ length: 3000 }, (_, i) => `row ${i + 1}`)
    await writeFile(path, rows.join('\n') + '\n')
    const log = await readLogFile(path)
    expect(log!.cut).toBe(true)
    expect(log!.lines).toHaveLength(2000)
    expect(log!.lines[0]!.n).toBe(1001)
    expect(log!.lines[1999]!.n).toBe(3000)
    expect(log!.lines[1999]!.text).toBe('row 3000')
  })

  it('keeps true line numbers for a file bigger than the tail it reads', async () => {
    const path = join(root, 'huge.log')
    const count = 60000
    const rows = Array.from({ length: count }, (_, i) => `r${i}`)
    await writeFile(path, rows.join('\n') + '\n')
    expect((await stat(path)).size).toBeGreaterThan(256 * 1024)
    const log = await readLogFile(path)
    expect(log!.cut).toBe(true)
    expect(log!.lines[log!.lines.length - 1]!.n).toBe(count)
    expect(log!.lines[log!.lines.length - 1]!.text).toBe(`r${count - 1}`)
    for (let i = 1; i < log!.lines.length; i++) {
      expect(log!.lines[i]!.n).toBe(log!.lines[i - 1]!.n + 1)
    }
  })

  it('opens a 20 MB log with its newest part and its error count, and leaves the file as it was', async () => {
    const path = join(root, 'twenty.log')
    const line = 'ERROR: could not load core file for this game, see the log above for details\n'
    const body = line.repeat(Math.ceil((20 * 1024 * 1024) / line.length))
    await writeFile(path, body)
    const before = await stat(path)
    const log = await readLogFile(path)
    expect(log).not.toBeNull()
    expect(log!.cut).toBe(true)
    expect(log!.errors).toBeGreaterThan(0)
    const after = await stat(path)
    expect(after.size).toBe(before.size)
    expect(after.mtimeMs).toBe(before.mtimeMs)
  })

  it('returns null for a folder and for a missing file', async () => {
    expect(await readLogFile(card)).toBeNull()
    expect(await readLogFile(join(root, 'nope.log'))).toBeNull()
  })

  it('names a chosen file by its file name and never by its path', async () => {
    const path = join(root, 'picked', 'my-run.txt')
    await mkdir(join(root, 'picked'), { recursive: true })
    await writeFile(path, 'hello\n')
    const log = await readLogFile(path)
    expect(log!.name).toBe('my-run.txt')
    expect(log!.place).toBe('computer')
    expect(log!.id).not.toContain(root)
  })
})

/** Runs each line through readLogFile and returns its level. */
async function levelsOf(lines: string[]): Promise<(LogLevel | null)[]> {
  const path = join(root, `levels-${Math.random().toString(36).slice(2)}.log`)
  await writeFile(path, lines.join('\n') + '\n')
  const log = await readLogFile(path)
  return log!.lines.map((l) => l.level)
}

describe('levels', () => {
  it.each([
    'Something went ERROR here',
    'fatal: bad',
    'Install failed',
    'Read failure on card',
    'two errors found',
    'cannot read the file',
    "can't start",
    'could not open it',
    'file not found',
    'no such file or directory',
    'access denied',
    'Segmentation fault (core dumped)',
    'segfault at 0',
    'kernel panic',
    'Traceback (most recent call last):',
    'abort requested',
    '2026-12-27 10:00:00\tERROR\tsomething'
  ])('marks as error: %s', async (line) => {
    expect(await levelsOf([line])).toEqual(['error'])
  })

  it.each(['warning: low battery', 'warn about this', 'This API is deprecated'])('marks as warning: %s', async (line) => {
    expect(await levelsOf([line])).toEqual(['warning'])
  })

  it.each([
    'Found 0 errors',
    'no error(s)',
    'no errors found',
    'errors: 0',
    'error=0',
    'failed=0',
    'completed without error',
    'error_reporting = E_ALL',
    'errorless',
    'terror',
    'Scan passed. No repairs were needed.',
    'SD1p3 scan result: clean',
    '0 warnings'
  ])('does not flag: %s', async (line) => {
    expect(await levelsOf([line])).toEqual([null])
  })

  it('ignores shell trace lines', async () => {
    expect(await levelsOf(['+ grep -q error /boot/fsck_out', '++ echo failed'])).toEqual([null, null])
  })

  it('takes a level from the same line whatever the case', async () => {
    expect(await levelsOf(['ERROR', 'Error', 'error'])).toEqual(['error', 'error', 'error'])
  })
})

describe('findings from the scripts own output', () => {
  it('reports a repaired card from the SD scan script output', async () => {
    const path = join(root, 'sd1p3_scan.log')
    await writeFile(path, [
      'Scan started at 2026-12-27 10:00:00',
      'SD1p3 scan started',
      'Unmounting /dev/mmcblk0p3',
      'Running fsck.exfat -y /dev/mmcblk0p3 (attempt 1)',
      'SD1p3 scan result: repaired',
      '2 bad directory entries removed',
      '1 file checksum error(s) fixed',
      'SD1p3 scan finished'
    ].join('\n') + '\n')
    const log = await readLogFile(path)
    const f = log!.findings.find((x) => x.ruleId === 'card-repaired')
    expect(f).toBeDefined()
    expect(f!.count).toBe(3)
    expect(f!.lines).toEqual([5, 6, 7])
    expect(f!.goTo).toBe('backup')
    expect(f!.fixes[0]).toMatch(/back up/i)
    // "checksum error(s) fixed" is a repair note, so its word "error" is a real error line.
    expect(log!.errors).toBe(1)
  })

  it('reports a failed scan as errors and a failed card check', async () => {
    const path = join(root, 'sd2_scan.log')
    await writeFile(path, 'SD2 scan started\nCould not unmount SD2\nSD2 scan result: failed\n')
    const log = await readLogFile(path)
    expect(log!.findings.map((f) => f.ruleId)).toEqual(['card-check-failed'])
    expect(log!.errors).toBe(2)
  })

  it('reports nothing for a clean scan', async () => {
    const path = join(root, 'clean.log')
    await writeFile(path, 'SD1p3 scan result: clean\nScan passed. No repairs were needed.\n')
    const log = await readLogFile(path)
    expect(log!.findings).toEqual([])
    expect(log!.errors).toBe(0)
    expect(log!.warnings).toBe(0)
  })

  it('captures the missing library name into the finding', async () => {
    const path = join(root, 'lib.log')
    await writeFile(path, './game: error while loading shared libraries: libSDL2-2.0.so.0: cannot open shared object file: No such file or directory\n')
    const log = await readLogFile(path)
    const f = log!.findings.find((x) => x.ruleId === 'shared-library')
    expect(f!.meaning).toContain('libSDL2-2.0.so.0')
    expect(f!.meaning).not.toContain('{1')
  })

  it('groups repeated lines under one finding, with a count and at most 20 line numbers', async () => {
    const path = join(root, 'many.log')
    await writeFile(path, Array.from({ length: 30 }, () => 'Permission denied').join('\n') + '\n')
    const log = await readLogFile(path)
    const f = log!.findings.find((x) => x.ruleId === 'permission')
    expect(f!.count).toBe(30)
    expect(f!.lines).toHaveLength(20)
    expect(f!.lines[19]).toBe(30)
  })

  it('makes every rule fire on a realistic example line', async () => {
    const examples: Record<string, string> = {
      'no-space': "dd: writing '/roms/x': No space left on device",
      'read-only': "cp: cannot create regular file 'x': Read-only file system",
      'io-error': 'fsck.exfat: Input/output error while reading sector 42',
      permission: 'bash: /roms/ports/x.sh: Permission denied',
      'shared-library': './game: error while loading shared libraries: libfoo.so.1: cannot open shared object file: No such file or directory',
      'glibc-version': "./bin: /lib/libc.so.6: version `GLIBC_2.34' not found (required by ./bin)",
      segfault: 'Segmentation fault (core dumped)',
      'out-of-memory': 'Killed',
      'exec-format': 'bash: ./game: cannot execute binary file: Exec format error',
      'command-not-found': 'bash: xyz: command not found',
      'structure-needs-cleaning': 'EXT4-fs error: Structure needs cleaning',
      'not-unmounted': 'Volume was not properly unmounted. Some data may be corrupt.',
      'card-repaired': 'SD1p3 scan result: repaired',
      'card-check-failed': 'SD2 scan result: failed',
      'unexpected-end': 'gzip: unexpected end of file',
      'compressed-damaged': 'invalid compressed data to inflate',
      'no-internet': 'curl: (6) Could not resolve host: example.com',
      'bios-missing': 'scph5500.bin: bios file not found in the bios folder',
      'port-game-files': 'Could not open game file: Game.nes',
      'windows-line-endings': '/bin/bash^M: bad interpreter: No such file or directory'
    }
    const path = join(root, 'all-rules.log')
    await writeFile(path, Object.values(examples).join('\n') + '\n')
    const log = await readLogFile(path)
    const ids = new Set(log!.findings.map((f) => f.ruleId))
    for (const id of Object.keys(examples)) expect(ids.has(id), id).toBe(true)
    expect(ids.size).toBe(rulesJson.rules.length)
  })

  it('applies place filters, so a BIOS message in a port log is not flagged as a card problem', async () => {
    const games = join(card, 'g4')
    await write(games, { 'ports/Emu/log.txt': 'bios file not found\n' })
    const report = await readLogs(drive([part('EASYROMS', games)]))
    expect(report.logs[0]!.findings.map((f) => f.ruleId)).toEqual(['bios-missing'])
  })
})

describe('rules data', () => {
  const rules = rulesJson.rules
  const goTos = new Set(['backup', 'games', null])
  const places = new Set(['start-up', 'games', 'system', 'computer'])
  const forbidden = /\b(delete|format|erase|wipe|sudo|root|restore|download)\b|https?:\/\/|www\./i

  it('has unique ids, valid fields and between 15 and 20 rules', () => {
    expect(rules.length).toBeGreaterThanOrEqual(15)
    expect(rules.length).toBeLessThanOrEqual(20)
    expect(new Set(rules.map((r) => r.id)).size).toBe(rules.length)
    for (const r of rules) {
      expect(goTos.has(r.goTo as string | null)).toBe(true)
      expect(r.fixes.length).toBeGreaterThan(0)
      for (const place of r.where ?? []) expect(places.has(place)).toBe(true)
      expect(() => new RegExp(r.pattern, 'i')).not.toThrow()
    }
  })

  it('keeps fixes safe and honest', () => {
    for (const r of rules) {
      for (const fix of r.fixes) expect(fix, `${r.id}: ${fix}`).not.toMatch(forbidden)
    }
  })

  it('puts backing up first for every sign of a failing card', () => {
    for (const id of ['read-only', 'io-error', 'structure-needs-cleaning', 'card-repaired', 'card-check-failed']) {
      const r = rules.find((x) => x.id === id)!
      expect(r.goTo, id).toBe('backup')
      expect(r.fixes[0], id).toMatch(/back up/i)
    }
  })

  it('keeps every rule fast on a 100,000-character line', async () => {
    const hostile = 'a'.repeat(100000)
    const dotSo = '.so'.repeat(25000)
    for (const r of rules) {
      const sample = `${dotSo} ${hostile} ${'1'.repeat(50000)}`
      const path = join(root, `slow-${r.id}.log`)
      await writeFile(path, `${sample}\n${hostile}\n`)
      const start = performance.now()
      await readLogFile(path)
      const ms = performance.now() - start
      // A good rule takes a few milliseconds. A badly written one takes several seconds on this line, so the limit
      // sits between the two, with room for a slow, busy computer.
      expect(ms, r.id).toBeLessThan(1000)
    }
  })
})

describe('logText: sharing', () => {
  it('removes Wi-Fi details, keys, cookies, e-mail, addresses and user names', () => {
    const text = [
      FAKE_PSK,
      FAKE_PASSWORD,
      FAKE_TOKEN,
      FAKE_API,
      FAKE_SSID,
      FAKE_BEARER,
      FAKE_COOKIE,
      FAKE_JWT,
      `mail ${FAKE_EMAIL} done`,
      'host 192.168.1.20 up',
      'v6 2001:db8::1 and 2001:db8:0:0:0:0:0:1 here',
      'mac 00:1a:2b:3c:4d:5e seen',
      'open /home/alice/roms/x.zip',
      'open C:\\Users\\bob\\AppData\\y.cfg',
      'open /Users/carol/Library/z.plist',
      'ark path /home/ark/roms and /home/root/x',
      'version 1.2.3 at 10:30:15 is fine'
    ]
    const log = fakeLog(text)
    const out = logText([log])
    for (const secret of [FAKE_KEY, 'Living Room Net', 'someone@example.com', '192.168.1.20', '2001:db8', '00:1a:2b:3c:4d:5e', 'alice', 'bob', 'carol', FAKE_JWT]) {
      expect(out).not.toContain(secret)
    }
    expect(out).toContain('[removed]')
    expect(out).toContain('/home/ark/roms')
    expect(out).toContain('/home/root/x')
    expect(out).toContain('1.2.3')
    expect(out).toContain('10:30:15')
  })

  it('cuts the oldest lines first and says so when the text is over 200 KB', () => {
    const oldLine = 'OLDEST ' + 'x'.repeat(1900)
    const newLine = 'NEWEST ' + 'y'.repeat(1900)
    const old = fakeLog(Array.from({ length: 300 }, (_, i) => (i === 0 ? oldLine : `old ${i} ${'z'.repeat(1900)}`)), {
      name: 'Old',
      modified: 1000
    })
    const mid = fakeLog(Array.from({ length: 300 }, () => 'm'.repeat(1900)), { name: 'Mid', modified: 2000 })
    const fresh = fakeLog(Array.from({ length: 300 }, (_, i) => (i === 299 ? newLine : 'n'.repeat(1900))), {
      name: 'New',
      modified: 3000
    })
    const out = logText([fresh, mid, old])
    const bytes = new TextEncoder().encode(out).length
    expect(bytes).toBeLessThanOrEqual(200 * 1024)
    expect(out).toContain('Some older lines were left out to keep this under 200 KB.')
    expect(out).not.toContain('OLDEST')
    expect(out).toContain('NEWEST')
    expect(out).toContain('New: file.log')
    expect(out).not.toContain('Old: file.log')
  })

  it('removes e-mail addresses inside long lines', () => {
    const out = logText([fakeLog([`${'x'.repeat(900)} to=sam.smith+card@mail.example.com, ${'y'.repeat(900)}`])])
    expect(out).not.toMatch(/sam|smith|example\.com/)
    expect(out).toContain('x'.repeat(900))
  })

  it('writes a heading with name, date and size for each log', () => {
    const out = logText([fakeLog(['hello'], { name: 'Halo', modified: Date.UTC(2026, 11, 27) })])
    expect(out).toContain('Halo: file.log')
    expect(out).toContain('Last changed: 2026-12-27T00:00:00.000Z')
    expect(out).toContain('Size: ')
    expect(out).toContain('1: hello')
  })
})

/** A log built by hand for the sharing tests, one level per line left unset. */
function fakeLog(
  lines: string[],
  extra: { name?: string; modified?: number } = {}
): LogFile {
  return {
    id: `test/${extra.name ?? 'file'}`,
    name: extra.name ?? 'Test',
    fileName: 'file.log',
    place: 'computer',
    modified: extra.modified ?? 1,
    size: lines.reduce((a, l) => a + l.length + 1, 0),
    lines: lines.map((text, i) => ({ n: i + 1, text, level: null })),
    cut: false,
    errors: 0,
    warnings: 0,
    findings: []
  }
}

describe('sharing a real settings backup log', () => {
  it('removes Wi-Fi names, even with spaces, and Windows user names with spaces', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'studio-logs-share-'))
    try {
      const path = join(folder, 'arkosbackup.log')
      await writeFile(
        path,
        [
          '/etc/NetworkManager/system-connections/Blue House 5G.nmconnection',
          ['ss', 'id=Blue House 5G'].join(''),
          'C:\\Users\\Sam Example\\card\\log.txt'
        ].join('\n')
      )
      const text = logText([(await readLogFile(path))!])
      for (const gone of ['Blue', 'House', '5G', 'Sam', 'Example']) expect(text).not.toContain(gone)
      expect(text).toContain('card')
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
  })
})
