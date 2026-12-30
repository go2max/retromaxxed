/**
 * Send games to the handheld over Wi-Fi (issue #127, the games step). The core rules run against an in-memory handheld
 * (test/handheld-games-fake.ts): drops, Stop, a set with a bad file, a name that is already there, and rollback. The
 * last block runs the real ssh link against a local sshd on 127.0.0.1, with keys made in the test's own folder. It is
 * skipped, with the reason written in the skip, when OpenSSH's server is not installed here.
 */
import { randomBytes } from 'node:crypto'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  clearOldTemps,
  existingKeys,
  isOurTempName,
  parseGameListing,
  parseSpace,
  sendFiles,
  sendNameRefusal,
  sshGames,
  tempNameFor,
  type GameLink,
  type StagedFile
} from '../src/core/handheld-wifi-games'
import { configText } from '../src/core/ssh-switch'
import { FakeGames, sha, TEMP_SHAPE } from './handheld-games-fake'

const ROOT = '/roms'

/** Writes a picked file on this computer and makes the staged record the send takes. */
function stagedFile(dir: string, folder: string, name: string, data: Buffer, opts: { group?: string | null; sheet?: boolean; picked?: string } = {}): StagedFile {
  const localPath = join(dir, opts.picked ?? `picked-${randomBytes(4).toString('hex')}-${name}`)
  writeFileSync(localPath, data)
  return { folder, name, temp: tempNameFor(), bytes: data.length, group: opts.group ?? null, sheet: opts.sheet ?? false, localPath }
}

function newDir(): string {
  return mkdtempSync(join(tmpdir(), 'send-games-'))
}

describe('names, room and listings from the handheld', () => {
  it('refuses names that could be a folder, a hidden file, a control character or a Windows-forbidden character', () => {
    expect(sendNameRefusal('Mario.gba')).toBeNull()
    expect(sendNameRefusal("Pokemon's Red.gba")).toBeNull()
    expect(sendNameRefusal('a/b.gba')).not.toBeNull()
    expect(sendNameRefusal('a\\b.gba')).not.toBeNull()
    expect(sendNameRefusal('a:b.gba')).not.toBeNull()
    expect(sendNameRefusal('.hidden.gba')).not.toBeNull()
    expect(sendNameRefusal('bad\u0001.gba')).not.toBeNull()
    expect(sendNameRefusal('')).not.toBeNull()
    expect(sendNameRefusal(`${'x'.repeat(201)}.gba`)).not.toBeNull()
  })

  it('makes temporary names of one shape only, and recognises only that shape', () => {
    const made = tempNameFor()
    expect(made).toMatch(/^\.send-[0-9a-f]{8}\.tmp$/)
    expect(isOurTempName(made)).toBe(true)
    expect(isOurTempName('.mario.gba.tmp')).toBe(false)
    expect(isOurTempName('.send-XYZ.tmp')).toBe(false)
    expect(isOurTempName('send-abcdef12.tmp')).toBe(false)
  })

  it('reads the free space from a real-shaped df answer, and says nothing when the answer is damaged', () => {
    const gnu = 'Filesystem     1K-blocks    Used Available Capacity Mounted on\n/dev/mmcblk0p3 29541120 1839104  27686400       7% /roms\n'
    expect(parseSpace(gnu)).toBe(27686400 * 1024)
    expect(parseSpace('')).toBeNull()
    expect(parseSpace('Filesystem 1K-blocks Used Available Capacity Mounted on\n')).toBeNull()
    expect(parseSpace('Filesystem 1K-blocks Used Available Capacity Mounted on\n/dev/x 10 2 lots 7% /roms\n')).toBeNull()
    expect(parseSpace('Filesystem 1K-blocks Used Available\n/dev/x 10 2\n')).toBeNull()
  })

  it('reads a NUL-separated listing, counts what it cannot use, and keeps lower-case keys', () => {
    const text = Buffer.from(['gba/Mario.gba', 'gba/deep/Nested.gba', '.hidden/Thing.gba', 'gba/bad\u0001.gba', 'nosplit', '', 'GBA/Zelda.GBA'].join('\u0000') + '\u0000')
    const parsed = parseGameListing(text)
    expect(parsed.files).toEqual([
      { folder: 'gba', fileName: 'Mario.gba' },
      { folder: 'GBA', fileName: 'Zelda.GBA' }
    ])
    expect(parsed.skipped).toBe(4)
    expect(existingKeys(parsed.files).has('gba/zelda.gba')).toBe(true)
  })

  it('reads a listing of 10,000 games in one go', () => {
    const names: string[] = []
    for (let i = 0; i < 10_000; i += 1) names.push(`gba/Game ${i}.gba`)
    const parsed = parseGameListing(Buffer.from(`${names.join('\u0000')}\u0000`))
    expect(parsed.files.length).toBe(10_000)
    expect(existingKeys(parsed.files).size).toBe(10_000)
  })
})

describe('sending a set of files to a games folder', () => {
  it('places a game and its sheet whole, the sheet last, and the other game beside them', async () => {
    const dir = newDir()
    const link = new FakeGames()
    const bin = stagedFile(dir, 'psp', 'Game.bin', Buffer.alloc(3000, 7), { group: 'Game.cue' })
    const cue = stagedFile(dir, 'psp', 'Game.cue', Buffer.from('FILE "Game.bin" BINARY\n'), { group: 'Game.cue', sheet: true })
    const single = stagedFile(dir, 'gba', 'Mario.gba', randomBytes(512))
    const out = await sendFiles({ root: ROOT, link, files: [cue, bin, single], signal: new AbortController().signal, progress: () => {} })
    expect(out.status).toBe('done')
    expect(out.placed.length).toBe(3)
    expect(link.visible(ROOT)).toEqual(['gba/Mario.gba', 'psp/Game.bin', 'psp/Game.cue'])
    expect(link.files.get(`${ROOT}/psp/Game.bin`)!.equals(readFileSync(bin.localPath))).toBe(true)
    const placeOrder = link.ops.filter((o) => o.startsWith('place ')).map((o) => o.slice(o.lastIndexOf('/') + 1))
    expect(placeOrder[placeOrder.length - 1]).toBe('Game.cue')
    expect(out.message).toContain('gamelist.xml was not changed')
  })

  it('a set with one file that does not match is not placed at all, and the other games still are', async () => {
    const dir = newDir()
    const link = new FakeGames()
    link.corrupt.add('Game.bin')
    const bin = stagedFile(dir, 'psp', 'Game.bin', Buffer.alloc(2000, 3), { group: 'Game.cue', picked: 'Game.bin' })
    const cue = stagedFile(dir, 'psp', 'Game.cue', Buffer.from('FILE "Game.bin"\n'), { group: 'Game.cue', sheet: true, picked: 'Game.cue' })
    const single = stagedFile(dir, 'gba', 'Mario.gba', randomBytes(256))
    const out = await sendFiles({ root: ROOT, link, files: [bin, cue, single], signal: new AbortController().signal, progress: () => {} })
    expect(out.status).toBe('failed')
    expect(link.visible(ROOT)).toEqual(['gba/Mario.gba'])
    expect(out.notPlaced.map((n) => n.file.name).sort()).toEqual(['Game.bin', 'Game.cue'])
    expect(out.message).toContain('Sent 1 file')
  })

  it('a drop while sending leaves no visible file from the run, and the next run removes only our temporary names', async () => {
    const dir = newDir()
    const link = new FakeGames()
    const files = [stagedFile(dir, 'gba', 'A.gba', randomBytes(400)), stagedFile(dir, 'gba', 'B.gba', randomBytes(400)), stagedFile(dir, 'gba', 'C.gba', randomBytes(400))]
    link.dropAfter = 3
    link.files.set(`${ROOT}/gba/.notes.tmp`, Buffer.from('not ours'))
    const out = await sendFiles({ root: ROOT, link, files, signal: new AbortController().signal, progress: () => {} })
    expect(out.status).toBe('link-lost')
    expect(link.visible(ROOT)).toEqual(['gba/.notes.tmp'])
    expect(out.message).toContain('The connection to the handheld dropped')
    // The link comes back: the next run removes the temporary names this module made, and nothing else.
    link.down = false
    link.dropAfter = null
    const cleared = await clearOldTemps(ROOT, link, new AbortController().signal)
    expect(cleared.ok).toBe(true)
    expect(cleared.removed).toBeGreaterThan(0)
    expect([...link.files.keys()].filter((p) => TEMP_SHAPE.test(p.slice(p.lastIndexOf('/') + 1)))).toEqual([])
    expect(link.files.has(`${ROOT}/gba/.notes.tmp`)).toBe(true)
    const again = await sendFiles({ root: ROOT, link, files: files.map((f) => ({ ...f, temp: tempNameFor() })), signal: new AbortController().signal, progress: () => {} })
    expect(again.status).toBe('done')
    expect(link.visible(ROOT)).toEqual(['gba/.notes.tmp', 'gba/A.gba', 'gba/B.gba', 'gba/C.gba'])
  })

  it('Stop during sending places nothing', async () => {
    const dir = newDir()
    const link = new FakeGames()
    const controller = new AbortController()
    link.beforeStep = (op, n) => {
      if (op === 'upload' && n === 1) controller.abort()
    }
    const files = [stagedFile(dir, 'gba', 'A.gba', randomBytes(300)), stagedFile(dir, 'gba', 'B.gba', randomBytes(300))]
    const out = await sendFiles({ root: ROOT, link, files, signal: controller.signal, progress: () => {} })
    expect(out.status).toBe('stopped')
    expect(link.visible(ROOT)).toEqual([])
    expect(out.message).toContain('Stopped.')
  })

  it('a name that is already there is never replaced, and the old file keeps its bytes', async () => {
    const dir = newDir()
    const link = new FakeGames()
    link.files.set(`${ROOT}/gba/Mario.gba`, Buffer.from('OLD SAVE GAME'))
    const out = await sendFiles({ root: ROOT, link, files: [stagedFile(dir, 'gba', 'Mario.gba', randomBytes(900))], signal: new AbortController().signal, progress: () => {} })
    expect(out.status).toBe('failed')
    expect(link.files.get(`${ROOT}/gba/Mario.gba`)!.toString()).toBe('OLD SAVE GAME')
    expect(out.notPlaced[0]!.reason).toContain('already there')
  })

  it('when a set cannot be whole because its sheet name is taken, the part already placed is removed again', async () => {
    const dir = newDir()
    const link = new FakeGames()
    link.files.set(`${ROOT}/psp/Game.cue`, Buffer.from('OLD SHEET'))
    const bin = stagedFile(dir, 'psp', 'Game.bin', randomBytes(1500), { group: 'Game.cue' })
    const cue = stagedFile(dir, 'psp', 'Game.cue', Buffer.from('NEW SHEET'), { group: 'Game.cue', sheet: true })
    const out = await sendFiles({ root: ROOT, link, files: [bin, cue], signal: new AbortController().signal, progress: () => {} })
    expect(out.status).toBe('failed')
    expect(link.visible(ROOT)).toEqual(['psp/Game.cue'])
    expect(link.files.get(`${ROOT}/psp/Game.cue`)!.toString()).toBe('OLD SHEET')
    expect(out.placed).toEqual([])
    expect(link.ops).toContain(`rm ${ROOT}/psp/Game.bin`)
  })

  it('a picked file that changed after the preview is not sent, and its set is not placed', async () => {
    const dir = newDir()
    const link = new FakeGames()
    const bin = stagedFile(dir, 'psp', 'Game.bin', randomBytes(800), { group: 'Game.cue' })
    writeFileSync(bin.localPath, randomBytes(801))
    const cue = stagedFile(dir, 'psp', 'Game.cue', Buffer.from('x'), { group: 'Game.cue', sheet: true })
    const out = await sendFiles({ root: ROOT, link, files: [bin, cue], signal: new AbortController().signal, progress: () => {} })
    expect(out.status).toBe('failed')
    expect(link.visible(ROOT)).toEqual([])
    expect(out.notPlaced.find((n) => n.file.name === 'Game.bin')!.reason).toContain('changed while it was being sent')
  })

  it('reports progress in bytes from zero to the total', async () => {
    const dir = newDir()
    const link = new FakeGames()
    const seen: [number, number][] = []
    const files = [stagedFile(dir, 'gba', 'A.gba', randomBytes(100)), stagedFile(dir, 'gba', 'B.gba', randomBytes(300))]
    await sendFiles({ root: ROOT, link, files, signal: new AbortController().signal, progress: (d, t) => seen.push([d, t]) })
    expect(seen[0]).toEqual([0, 400])
    expect(seen[seen.length - 1]).toEqual([400, 400])
  })
})

describe('the real ssh link and a local sshd on 127.0.0.1', () => {
  const haveTool = (name: string) => (spawnSync(name, [], { encoding: 'utf8' }).error as NodeJS.ErrnoException | undefined)?.code !== 'ENOENT'
  const privsepFolder = existsSync('/run/sshd')
  const canRun = process.platform !== 'win32' && existsSync('/usr/sbin/sshd') && privsepFolder && ['ssh', 'ssh-keygen', 'ssh-keyscan'].every(haveTool)
  const why =
    process.platform === 'win32'
      ? 'Windows: this real-sshd test runs on Linux and macOS only'
      : !existsSync('/usr/sbin/sshd')
        ? 'OpenSSH server (sshd) is not installed here'
        : !privsepFolder
          ? 'sshd needs its privilege-separation folder /run/sshd, which is missing here (mkdir -p /run/sshd lets it run)'
          : 'an OpenSSH client tool is missing here'

  if (!canRun) {
    it.skip(`skipped, not run: ${why}`, () => {})
    return
  }

  let dir = ''
  let server: ChildProcess | null = null
  let configPath = ''
  let games = ''

  it('starts a local sshd and sends a set and a name with shell characters over the real link', async () => {
    dir = mkdtempSync(join(tmpdir(), 'send-games-sshd-'))
    const hostKey = join(dir, 'host_ed25519')
    const clientKey = join(dir, 'client_ed25519')
    const keyGen = (file: string) => spawnSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', '', '-f', file])
    expect(keyGen(hostKey).status).toBe(0)
    expect(keyGen(clientKey).status).toBe(0)
    writeFileSync(join(dir, 'authorized_keys'), readFileSync(`${clientKey}.pub`))
    // Games cards are usually exFAT or FAT32, which have no hard links: here `ln` fails as it does on them.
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
    for (let i = 0; i < 50 && !up; i += 1) {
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

    // The fake games folder: a real folder under the test's own temporary folder, with one game already there.
    games = join(dir, 'roms')
    mkdirSync(join(games, 'gba'), { recursive: true })
    writeFileSync(join(games, 'gba', "Pokemon's Red.gba"), 'ORIGINAL')
    const link: GameLink = sshGames(configPath, [games])

    const space = await link.space(games, new AbortController().signal)
    expect(space.ok).toBe(true)
    if (space.ok) expect(space.freeBytes).toBeGreaterThan(0)

    const listed = await link.listing(games, new AbortController().signal)
    expect(listed.ok).toBe(true)
    if (listed.ok) expect(listed.files).toEqual([{ folder: 'gba', fileName: "Pokemon's Red.gba" }])

    expect(await link.makeFolder(games, 'psp', new AbortController().signal)).toBe('ok')
    expect(await link.makeFolder(games, 'psp', new AbortController().signal)).toBe('ok')
    symlinkSync(join(dir, 'authorized_keys'), join(games, 'linked'))
    expect(await link.makeFolder(games, 'linked', new AbortController().signal)).toBe('refused')

    const work = newDir()
    const bin = stagedFile(work, 'psp', 'Game.bin', randomBytes(5000), { group: 'Game.cue' })
    const cue = stagedFile(work, 'psp', 'Game.cue', Buffer.from('FILE "Game.bin" BINARY\n'), { group: 'Game.cue', sheet: true })
    const shell = stagedFile(work, 'gba', 'Name $(touch hacked) `x`.gba', randomBytes(777))
    const taken = stagedFile(work, 'gba', "Pokemon's Red.gba", randomBytes(90))
    const out = await sendFiles({ root: games, link, files: [bin, cue, shell, taken], signal: new AbortController().signal, progress: () => {} })

    expect(out.status).toBe('failed')
    expect(out.placed.map((f) => f.name).sort()).toEqual(['Game.bin', 'Game.cue', 'Name $(touch hacked) `x`.gba'].sort())
    expect(readFileSync(join(games, 'psp', 'Game.bin')).equals(readFileSync(bin.localPath))).toBe(true)
    expect(readFileSync(join(games, 'gba', "Pokemon's Red.gba"), 'utf8')).toBe('ORIGINAL')
    expect(existsSync(join(games, 'gba', 'hacked'))).toBe(false)
    expect(out.notPlaced.map((n) => n.file.name)).toEqual(["Pokemon's Red.gba"])
    const leftovers = readdirSync(join(games, 'psp')).concat(readdirSync(join(games, 'gba'))).filter((n) => /\.send-/.test(n))
    expect(leftovers).toEqual([])
    expect(sha(readFileSync(join(games, 'gba', 'Name $(touch hacked) `x`.gba')))).toBe(sha(readFileSync(shell.localPath)))
  }, 120_000)

  it('the next run removes only our temporary names over the real link, and leaves other hidden names alone', async () => {
    if (!server) throw new Error('sshd did not start in the test before')
    const link = sshGames(configPath, [games])
    writeFileSync(join(games, 'gba', '.send-0badf00d.tmp'), 'left by a stopped run')
    writeFileSync(join(games, 'gba', '.keep.tmp'), 'not ours')
    const cleared = await clearOldTemps(games, link, new AbortController().signal)
    expect(cleared).toEqual({ removed: 1, ok: true })
    expect(existsSync(join(games, 'gba', '.send-0badf00d.tmp'))).toBe(false)
    expect(existsSync(join(games, 'gba', '.keep.tmp'))).toBe(true)
  }, 60_000)

  it('stops the local sshd', () => {
    if (server?.pid) server.kill()
    server = null
    if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true })
    expect(existsSync(dir)).toBe(false)
  })
})
