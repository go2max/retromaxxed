import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildApp } from '../src/core/handheld'

// The game-end hook as the app installs it (its heredoc in the built app), with the games folder filled in.
function gameEndScript(): string {
  const app = buildApp()
  const head = "PAYLOAD_GAME_END=$(cat <<'RK3326_STUDIO_EOF_PAYLOAD_GAME_END'\n"
  const from = app.indexOf(head) + head.length
  const end = app.indexOf('\nRK3326_STUDIO_EOF_PAYLOAD_GAME_END', from)
  return app.slice(from, end).replace(/@@ROMS_ROOT@@/g, '/roms').replace(/@@HELPER_VERSION@@/g, 'test')
}

// The save copies (boot.sh, copy_saves / save_list / restore_copy), run in bash against a fake root. Linux only: the
// handheld's shell. Each test builds its own card in a temp folder, so no real disk is touched.
const linux = process.platform === 'linux'

// The boot script as the app installs it: the PAYLOAD_BOOT heredoc of the built app, with the games folder filled in.
function bootScript(): string {
  const app = buildApp()
  const start = app.indexOf("PAYLOAD_BOOT=$(cat <<'RK3326_STUDIO_EOF_PAYLOAD_BOOT'\n")
  if (start < 0) throw new Error('no boot payload in the built app')
  const from = start + "PAYLOAD_BOOT=$(cat <<'RK3326_STUDIO_EOF_PAYLOAD_BOOT'\n".length
  const end = app.indexOf('\nRK3326_STUDIO_EOF_PAYLOAD_BOOT', from)
  return app.slice(from, end).replace(/@@ROMS_ROOT@@/g, '/roms')
}

// A mountpoint stand-in: every games folder is "mounted" in the tests.
const FAKE_MOUNTPOINT = '#!/bin/bash\nexit 0\n'

describe.skipIf(!linux)('save copies, on a fake card', () => {
  let root: string
  let bin: string
  let boot: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'rk3326-copies-'))
    bin = join(root, '.bin')
    mkdirSync(bin)
    writeFileSync(join(bin, 'mountpoint'), FAKE_MOUNTPOINT, { mode: 0o755 })
    boot = join(root, 'boot.sh')
    writeFileSync(boot, bootScript(), { mode: 0o755 })
    mkdirSync(join(root, 'roms', 'rk3326-studio'), { recursive: true })
    writeFileSync(join(root, 'roms', 'rk3326-studio', 'settings.conf'), 'format=1\nsaveCopies=1\nrecordGames=0\n')
    mkdirSync(join(root, 'roms', 'gba'), { recursive: true })
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  function run(args: string[], extraPath = ''): { status: number | null; out: string; ms: number } {
    const started = Date.now()
    const r = spawnSync('bash', [boot, ...args], {
      env: {
        PATH: (extraPath ? `${extraPath}:` : '') + `${bin}:${process.env.PATH}`,
        RK3326_STUDIO_TEST_ROOT: root,
        RK3326_STUDIO_TEST_MOUNTPOINT: join(bin, 'mountpoint'),
        LC_ALL: 'C.UTF-8',
        HOME: root
      },
      encoding: 'utf8',
      timeout: 120_000
    })
    return { status: r.status, out: (r.stdout ?? '') + (r.stderr ?? ''), ms: Date.now() - started }
  }

  const save = (name: string, bytes: string | Buffer, folder = 'roms/gba') => {
    mkdirSync(join(root, folder), { recursive: true })
    writeFileSync(join(root, folder, name), bytes)
  }
  const at = (name: string, folder = 'roms/gba') => join(root, folder, name)
  const store = (card = 'roms') => join(root, card, 'rk3326-studio', 'save-copies')
  const versionsOf = (card = 'roms') => {
    const dir = join(store(card), 's')
    return existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.save')).sort() : []
  }
  const list = () => run(['save-list']).out.trim().split('\n').filter(Boolean).map((l) => l.split('\t'))

  // Restores the newest version of the save whose name is given.
  function restoreNewest(name: string): string {
    const lines = list().filter((f) => f[1] === 'roms' && f[2] === hexOf(`gba/${name}`))
    const pick = lines.sort((a, b) => Number(a[4]) - Number(b[4])).at(-1)
    if (!pick) throw new Error(`no copy of ${name}`)
    return run(['save-restore', pick[0]!, pick[3]!, pick[4]!]).out.trim()
  }
  const hexOf = (s: string) => Buffer.from(s, 'utf8').toString('hex')

  it('copies a new save into the store and lists it with its counter', () => {
    save('Zelda.srm', 'hello save')
    expect(run(['copy-saves']).status).toBe(0)
    expect(versionsOf()).toHaveLength(1)
    const [entry] = list()
    expect(entry).toEqual(['roms', 'roms', hexOf('gba/Zelda.srm'), '1', '1', '10', expect.any(String)])
    expect(readFileSync(join(store(), 's', versionsOf()[0]!))).toEqual(Buffer.from('hello save'))
  })

  it('does nothing when the save has not changed', () => {
    save('Zelda.srm', 'hello save')
    run(['copy-saves'])
    run(['copy-saves'])
    expect(versionsOf()).toHaveLength(1)
  })

  it('does nothing unless saveCopies is on', () => {
    writeFileSync(join(root, 'roms', 'rk3326-studio', 'settings.conf'), 'format=1\nsaveCopies=0\n')
    save('Zelda.srm', 'hello save')
    run(['copy-saves'])
    expect(existsSync(store())).toBe(false)
  })

  it('keeps the last five versions, the oldest dropped first', () => {
    for (let i = 1; i <= 7; i++) {
      save('Zelda.srm', `version ${i} `.padEnd(40, '.'))
      run(['copy-saves'])
    }
    const kept = versionsOf()
    expect(kept).toHaveLength(5)
    // Counters 3 to 7 are kept: the file names end in the counter.
    expect(kept.map((f) => Number(f.split('-')[1]!.replace('.save', '')))).toEqual([3, 4, 5, 6, 7])
  })

  it('an empty save never replaces a good copy, and a restore gives the good bytes back', () => {
    const good = 'the good save that matters'.padEnd(2000, 'x')
    save('Zelda.srm', good)
    run(['copy-saves'])
    save('Zelda.srm', '')
    run(['copy-saves'])
    expect(versionsOf()).toHaveLength(1)
    expect(restoreNewest('Zelda.srm')).toBe('restored')
    expect(readFileSync(at('Zelda.srm'))).toEqual(Buffer.from(good))
  })

  it('a much smaller (cut-off) save never replaces a good copy', () => {
    const good = 'x'.repeat(4000)
    save('Mario.sav', good)
    run(['copy-saves'])
    save('Mario.sav', 'x'.repeat(100))
    run(['copy-saves'])
    expect(versionsOf()).toHaveLength(1)
    expect(readFileSync(join(store(), 's', versionsOf()[0]!)).length).toBe(4000)
  })

  it('a deleted save comes back exactly from the copy', () => {
    const bytes = Buffer.from([0, 1, 2, 255, 10, 13, 9, 34, 36])
    save('Metroid.sav', bytes)
    run(['copy-saves'])
    rmSync(at('Metroid.sav'))
    expect(restoreNewest('Metroid.sav')).toBe('restored')
    expect(readFileSync(at('Metroid.sav'))).toEqual(bytes)
  })

  it('bring-back keeps the save that was there as a version of its own', () => {
    save('Zelda.srm', 'first version')
    run(['copy-saves'])
    save('Zelda.srm', 'second version, longer')
    run(['copy-saves'])
    expect(restoreNewest('Zelda.srm')).toBe('restored')
    // The restore picked the newest copy (the second version); to bring back the first, pick it by counter.
    const first = list().find((f) => f[4] === '1')!
    expect(run(['save-restore', first[0]!, first[3]!, first[4]!]).out.trim()).toBe('restored')
    expect(readFileSync(at('Zelda.srm'))).toEqual(Buffer.from('first version'))
    // The second version was there before the restore, so it is still kept.
    expect(versionsOf()).toHaveLength(2)
  })

  it('names with spaces, quotes, dollar signs and a new line come back exactly', () => {
    const tricky = 'Super "Game" $HOME it\'s\nnew.srm'
    save(tricky, 'tricky bytes')
    run(['copy-saves'])
    rmSync(at(tricky))
    expect(restoreNewest(tricky)).toBe('restored')
    expect(readFileSync(at(tricky), 'utf8')).toBe('tricky bytes')
  })

  it('with two cards, a save on one card is copied to the other', () => {
    mkdirSync(join(root, 'roms2', 'gba'), { recursive: true })
    writeFileSync(join(root, 'roms2', 'gba', 'Other.srm'), 'second card save')
    save('Home.srm', 'home card save')
    run(['copy-saves'])
    expect(versionsOf('roms2')).toHaveLength(1)
    expect(versionsOf('roms')).toHaveLength(1)
    expect(list().map((f) => [f[0], f[1]])).toEqual(expect.arrayContaining([['roms2', 'roms'], ['roms', 'roms2']]))
  })

  it('a full card or a failed copy leaves the good copies and the save alone', () => {
    const shim = join(root, 'shim')
    mkdirSync(shim)
    writeFileSync(join(shim, 'cp'), '#!/bin/bash\necho "cp: No space left on device" >&2\nexit 1\n', { mode: 0o755 })
    save('Zelda.srm', 'good copy here')
    run(['copy-saves'])
    save('Zelda.srm', 'a new version that cannot be written')
    expect(run(['copy-saves'], shim).status).toBe(0)
    expect(versionsOf()).toHaveLength(1)
    expect(readFileSync(at('Zelda.srm'), 'utf8')).toBe('a new version that cannot be written')
    expect(readdirSync(join(store(), 's')).filter((f) => f.endsWith('.tmp'))).toEqual([])
  })

  it('a version a stop left without its index line is never written over', () => {
    save('Zelda.srm', 'first')
    run(['copy-saves'])
    // A stop after a version was renamed, before the index was written: the index still names counter 1.
    const stray = join(store(), 's', '000001-000000002.save')
    writeFileSync(stray, 'complete version a stop left behind')
    save('Zelda.srm', 'second, newer')
    run(['copy-saves'])
    expect(readFileSync(stray, 'utf8')).toBe('complete version a stop left behind')
    expect(versionsOf()).toHaveLength(3)
  })

  it('a stop before the rename leaves no version and clears its temporary file next time', () => {
    const shim = join(root, 'shim')
    mkdirSync(shim)
    writeFileSync(join(shim, 'mv'), '#!/bin/bash\nexit 1\n', { mode: 0o755 })
    save('Zelda.srm', 'stopped copy')
    run(['copy-saves'], shim)
    expect(versionsOf()).toHaveLength(0)
    run(['copy-saves'])
    expect(versionsOf()).toHaveLength(1)
    expect(readdirSync(join(store(), 's')).filter((f) => f.endsWith('.tmp'))).toEqual([])
  })

  it('turning it off removes only its own folder, and leaves the saves and games alone', () => {
    save('Zelda.srm', 'keep me')
    writeFileSync(join(root, 'roms', 'gba', 'Game.gba'), 'a game')
    run(['copy-saves'])
    writeFileSync(join(root, 'roms', 'rk3326-studio', 'settings.conf'), 'format=1\nsaveCopies=0\nsaveCopiesRemove=1\n')
    run(['copy-saves'])
    expect(existsSync(store())).toBe(false)
    expect(readFileSync(at('Zelda.srm'), 'utf8')).toBe('keep me')
    expect(readFileSync(at('Game.gba'), 'utf8')).toBe('a game')
  })

  it('2,000 saves that have not changed add under 2 seconds to a run', () => {
    for (let i = 0; i < 2000; i++) save(`Game ${i}.srm`, `save number ${i} `.padEnd(64, '-'))
    // The first runs copy as many as their time limit allows; the rest follow on the next runs, as on the handheld.
    // A run that finishes every save writes the scan stamp, and the next run is then a steady one.
    const stamp = join(store(), 'scan-roms.stamp')
    for (let r = 0; r < 10 && !existsSync(stamp); r++) run(['copy-saves'])
    expect(versionsOf()).toHaveLength(2000)
    expect(existsSync(stamp)).toBe(true)
    const again = run(['copy-saves'])
    expect(again.status).toBe(0)
    expect(versionsOf()).toHaveLength(2000)
    expect(again.ms).toBeLessThan(2000)
  }, 300_000)

  it('a save that is not a save file is never copied', () => {
    save('readme.txt', 'not a save')
    save('Cover.png', 'picture')
    run(['copy-saves'])
    expect(versionsOf()).toHaveLength(0)
    expect(list()).toEqual([])
  })

  it('the restore screen lists versions from both cards and the store is never a save of its own', () => {
    save('Zelda.srm', 'copy me')
    run(['copy-saves'])
    // The copies are in rk3326-studio, which the save scan never reads.
    expect(list()).toHaveLength(1)
    expect(lstatSync(store()).isDirectory()).toBe(true)
    expect(statSync(join(store(), 's')).isDirectory()).toBe(true)
  })

  it('the game-end hook starts the copy in the background when save copies are on', async () => {
    mkdirSync(join(root, 'usr', 'local', 'bin'), { recursive: true })
    writeFileSync(join(root, 'usr', 'local', 'bin', 'rk3326-studio-boot'), bootScript(), { mode: 0o755 })
    const hook = join(root, 'game-end.sh')
    writeFileSync(hook, gameEndScript(), { mode: 0o755 })
    save('Zelda.srm', 'copied by the hook')
    const r = spawnSync('bash', [hook], {
      env: { PATH: `${bin}:${process.env.PATH}`, RK3326_STUDIO_TEST_ROOT: root, RK3326_STUDIO_TEST_MOUNTPOINT: join(bin, 'mountpoint'), HOME: root },
      encoding: 'utf8',
      timeout: 30_000
    })
    expect(r.status).toBe(0)
    // The copy runs in the background: wait for it, up to 20 seconds.
    for (let i = 0; i < 200 && versionsOf().length === 0; i++) await new Promise((resolve) => setTimeout(resolve, 100))
    expect(versionsOf()).toHaveLength(1)
  })
})
